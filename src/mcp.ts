// A small, stateless MCP server over Streamable HTTP (JSON responses only, no SSE).
// Any MCP client connects to POST /mcp with `Authorization: Bearer <api key>`.

import type { Artifacts, Actor, FileInfo } from "./artifacts.ts";
import { PublishError } from "./artifacts.ts";
import { isLimitError } from "./extension.ts";
import { fromJson } from "./publish-input.ts";
import { fileKey, type Storage } from "./storage.ts";
import { DocEditError, type Docs, type Op } from "./docs.ts";
import { DeckEditError, THEMES, type DeckOp, type Decks, type SlideThread, type SlideView } from "./decks.ts";
import type { ThreadView } from "./doc-comments.ts";
import { UPLOAD_TTL_MINUTES, type UploadMeta, type Uploads } from "./uploads.ts";
import { GUIDE_TOPICS, guideText, type GuideTopic } from "./guide.ts";
import type { WorkspaceId } from "./workspaces.ts";
import { FORGET_DAYS, INDEX, isMemoryError, MEMORY_RULES, memoryName, type Memory } from "./memory.ts";

/**
 * How much start-of-session text (initialize's instructions) to send. Claude Code 2.1 keeps about 4,000 characters
 * and cuts the rest, so the project's index goes in only when the whole text fits; else the session is told to read it.
 */
export const INSTRUCTIONS_LIMIT = 3_800;

/** read_artifact returns text files inline up to this many bytes in total. */
export const INLINE_LIMIT = 400_000;
/** How long read_artifact's download links last (the view token's lifetime). */
const LINK_HOURS = 2;

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> };

const fileSchema = {
  type: "object",
  properties: {
    path: { type: "string", description: "Path inside the artifact, e.g. index.html or assets/app.css" },
    content: { type: "string" },
    encoding: { type: "string", enum: ["utf8", "base64"], description: "base64 for images and fonts. Default utf8." },
  },
  required: ["path", "content"],
};

const KIND_PARAM = {
  type: "string",
  enum: ["page", "deck", "markdown"],
  description:
    'deck: the HTML is a slide show, one <section> per slide (read guide topic "slides"). markdown: a .md file, kept as written and shown as a reading page. ' +
    "Default page, or markdown when the files are .md with no HTML. Only for a new artifact.",
};

const TAGS_PARAM = {
  type: "array",
  items: { type: "string" },
  description: "A few lowercase tags, like managed-cloud. Reuse tags that exist (list_tags): usually one for the feature or ticket and one for the kind of page (plan, design-options, walkthrough, research, deck).",
};

const MEMORY_PROJECT = { type: "string", description: "The project, usually the repository's name. Default: the one in the connection link (…/mcp?project=name)." };
const MEMORY_NAME = { type: "string", description: `${INDEX}, or a notebook: lowercase words joined by dashes, like cloud-deploy.md.` };
const IF_VERSION = { type: "string", description: 'The version memory_read gave you, or "new" to create the notebook. A change made with an old version is refused with the current text.' };

/** Tool definitions. `site` is the instance name, so agents know where their pages go. */
export const tools = (site: string) => [
  {
    name: "guide",
    description:
      `How to make a good page on ${site}: when a page beats a chat reply, which visual fits the content, layout, colours, diagrams, ` +
      "and checking the page before publishing, plus this server's house style if it has one. " +
      "Call it before your first publish_artifact or start_upload in a session, and follow it. Pass `topic` to read one part.",
    inputSchema: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          enum: [...GUIDE_TOPICS],
          description: "pages: when and how to make one; design: visual by content type, first screen, layout, type, colours, what to avoid, house style; ui: tools, dashboards and interactive pages; diagrams: drawing them in SVG; check: looking at the page before publishing; slides: decks (create_deck), their layouts and sizes; memory: project memory, what to save and when to forget. Default: all of it except slides and memory.",
        },
      },
    },
  },
  {
    name: "publish_artifact",
    description:
      `Publish an HTML page (a plan, report, design option, etc.) or a Markdown file to ${site} and get back a link people with access to ${site} can open. ` +
      "Pass `html` for a single self-contained page, `markdown` for a .md file (a README, notes, a plan already written in Markdown: it is kept as written and shown as a clean reading page, " +
      "with GitHub-style tables, task lists, callouts and ```mermaid diagrams), or `files` for a page with separate CSS, JS or images (include an index.html). " +
      "To update an artifact you published before, pass its `id`: that adds a new version at the same link. " +
      "Read the guide tool first if you haven't in this session.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short name shown in the index. Defaults to the page's <title>." },
        html: { type: "string", description: "Full HTML of a single-page artifact." },
        markdown: { type: "string", description: "A Markdown file's text, instead of `html`. Its first # heading (or front matter title) is the default title." },
        files: { type: "array", items: fileSchema, description: "Several files instead of `html` or `markdown`." },
        id: { type: "string", description: "Existing artifact id, to publish a new version of it." },
        kind: KIND_PARAM,
        project: { type: "string", description: "Project it belongs to, usually the repo or product name." },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "A few lowercase tags, like managed-cloud. Reuse tags that exist (list_tags): usually one for the feature or ticket and one for the kind of page (plan, design-options, walkthrough, research).",
        },
        note: { type: "string", description: "What changed in this version." },
      },
    },
  },
  {
    name: "start_upload",
    description:
      "Get a one-time link to publish files from disk with curl. Prefer this to publish_artifact whenever the page is already saved as files: " +
      "the files go straight from disk to the site, so the page doesn't have to be written out again in this call. " +
      "Pass `id` to publish a new version of an existing artifact at the same link. The reply has the exact curl command. " +
      "Read the guide tool first if you haven't in this session. " +
      `The link works once and expires after ${UPLOAD_TTL_MINUTES} minutes.`,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short name shown in the index. Defaults to the page's <title>." },
        id: { type: "string", description: "Existing artifact id, to publish a new version of it." },
        kind: KIND_PARAM,
        project: { type: "string", description: "Project it belongs to, usually the repo or product name." },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "A few lowercase tags, like managed-cloud. Reuse tags that exist (list_tags): usually one for the feature or ticket and one for the kind of page (plan, design-options, walkthrough, research).",
        },
        note: { type: "string", description: "What changed in this version." },
      },
    },
  },
  {
    name: "read_artifact",
    description:
      "Read the files of an artifact: text files (HTML, CSS, JS, JSON) are returned inline, along with download links and a curl script that saves every file to disk. " +
      "To edit an artifact, pass inline: false, run the script, edit the files, then publish them as a new version with start_upload and the same id. " +
      "Pass `path` to read a single file.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        version: { type: "number", description: "Defaults to the latest version." },
        path: { type: "string", description: "Only this file, e.g. index.html." },
        inline: { type: "boolean", description: "Include file contents in the reply. Default true. Set false to get only the file list and download script." },
      },
      required: ["id"],
    },
    // Lets Claude Code show a whole page in the conversation instead of saving the reply to a file.
    _meta: { "anthropic/maxResultSizeChars": 500_000 },
  },
  {
    name: "list_artifacts",
    description: "Search published artifacts, newest first. Use it to find an artifact's id before publishing a new version of it.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: 'Words to find in the title, summary, project or page text, in any order. "Quotes" for a phrase, -word to leave out, "or" for either.',
        },
        sort: { type: "string", enum: ["updated", "relevance"], description: "updated (default): newest first. relevance: best match first." },
        project: { type: "string" },
        tag: { type: "string" },
        tags: { type: "array", items: { type: "string" }, description: "Only artifacts that have every one of these tags." },
        kind: { type: "string", enum: ["page", "doc", "deck", "markdown"], description: "Only pages (HTML), only docs (live documents), only decks (slides) or only Markdown files." },
        limit: { type: "number", description: "Default 20, at most 100." },
      },
    },
  },
  {
    name: "list_tags",
    description:
      "The tags in use, most used first, with how many artifacts have each and in which projects. Call it before you tag a new artifact, and reuse a tag that fits rather than spelling a new one.",
    inputSchema: { type: "object", properties: { project: { type: "string", description: "Only count artifacts in this project." } } },
  },
  {
    name: "update_artifact",
    description:
      "Change an artifact's tags, project or title without publishing a new version. `tags` replaces the whole list: pass every tag it should keep. " +
      "Works for pages and docs; a doc's title follows its first heading, so change that with edit_doc.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        project: { type: "string", description: "Empty to leave it in no project." },
        title: { type: "string", description: "Pages only." },
      },
      required: ["id"],
    },
  },
  {
    name: "get_artifact",
    description: "Details and version history of one artifact.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "delete_artifact",
    description:
      "Delete a page or doc you published, for good: every version, its files and its images. With `version`, delete only that old version (not the latest). Only when the person asks you to; it can't be undone.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        version: { type: "number", description: "An old version to delete instead of the whole artifact." },
      },
      required: ["id"],
    },
  },
  {
    name: "create_doc",
    description:
      `Create a doc on ${site}: a live document that people edit in the browser like Notion (blocks, drag and drop, live cursors) and that you edit with edit_doc. ` +
      "Use a doc for writing people will keep working on (plans, specs, notes, reports); use publish_artifact for designed or interactive HTML pages. " +
      "Write the content as Markdown: headings, paragraphs, bullet, numbered and check lists, tables, quotes, code blocks, links, bold and italic. " +
      "Returns the doc's link and id.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Only for a doc that doesn't start with a heading: a doc that does is titled by it." },
        markdown: { type: "string", description: "The doc's content. Start it with a # heading: that is the doc's title, and stays in step as people edit it." },
        project: { type: "string", description: "Project it belongs to, usually the repo or product name." },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "A few lowercase tags, like managed-cloud. Reuse tags that exist (list_tags): usually one for the feature or ticket and one for the kind of page (plan, design-options, walkthrough, research).",
        },
        note: { type: "string", description: "Note for the first version." },
      },
      required: ["markdown"],
    },
  },
  {
    name: "read_doc",
    description:
      "Read a doc as it stands now, including edits people are making right now. Returns every block with its id, its hash and its Markdown, then the whole doc as Markdown. " +
      "Use the ids and hashes with edit_doc.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    _meta: { "anthropic/maxResultSizeChars": 500_000 },
  },
  {
    name: "edit_doc",
    description:
      "Change part of a doc without rewriting it; people with the doc open see the change arrive, and their own typing is kept. Read the doc first with read_doc. " +
      "Ops run in order, all or none: " +
      "insert {markdown, after?|before?} adds blocks after or before a block id, or at the end; " +
      "replace {id, markdown, if_hash} rewrites one block (one block for one keeps its id); " +
      "delete {id, if_hash}; " +
      "find {text, with, in?} replaces words in place, keeping their formatting and anything typed around them (in: a block id); " +
      "move {id, after?|before?}. " +
      "Pass each block's hash from read_doc as if_hash: if a person changed that block since you read it, nothing is changed and the reply shows the block as it is now. " +
      "Each call saves a version with your note.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        ops: {
          type: "array",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["insert", "replace", "delete", "find", "move"] },
              id: { type: "string", description: "The block to replace, delete or move." },
              markdown: { type: "string", description: "New content, for insert and replace." },
              after: { type: "string", description: "Block id to insert or move after." },
              before: { type: "string", description: "Block id to insert or move before." },
              if_hash: { type: "string", description: "The block's hash from read_doc." },
              text: { type: "string", description: "Words to find, for find." },
              with: { type: "string", description: "What replaces them, for find." },
              in: { type: "string", description: "Only look in this block, for find." },
            },
            required: ["op"],
          },
        },
        note: { type: "string", description: "What changed, shown in the doc's history." },
      },
      required: ["id", "ops"],
    },
  },
  {
    name: "list_comments",
    description:
      "The comment threads on a doc or a deck, made by people or by agents: each with its id, where it is (a doc's block and words, or a deck's slide), and its comments as Markdown. " +
      "Open threads only, unless resolved is true. Use it when someone asks you to look at, answer or act on comments.",
    inputSchema: { type: "object", properties: { id: { type: "string" }, resolved: { type: "boolean", description: "Include resolved threads." } }, required: ["id"] },
  },
  {
    name: "add_comment",
    description:
      "Start a comment thread on a doc, on a block (an id from read_doc) or on some words in it, or on a deck's slide (an id from read_deck). People see it beside the text or slide, and can reply or resolve it. " +
      "Use it to raise a question or suggest a change without making it; to make the change, use edit_doc or edit_deck.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        block: { type: "string", description: "For a doc: the block's id from read_doc." },
        slide: { type: "string", description: "For a deck: the slide's id from read_deck." },
        quote: { type: "string", description: "Words in that block or on that slide the comment is about, exactly as written. Default: the whole block or slide." },
        markdown: { type: "string", description: "The comment." },
      },
      required: ["id", "markdown"],
    },
  },
  {
    name: "reply_comment",
    description: "Reply in a comment thread on a doc or a deck (thread ids come from list_comments, read_doc or read_deck).",
    inputSchema: { type: "object", properties: { id: { type: "string" }, thread: { type: "string" }, markdown: { type: "string" } }, required: ["id", "thread", "markdown"] },
  },
  {
    name: "resolve_comment",
    description: "Resolve a comment thread on a doc or a deck once it is dealt with (or reopen it with resolved: false).",
    inputSchema: { type: "object", properties: { id: { type: "string" }, thread: { type: "string" }, resolved: { type: "boolean", description: "Default true." } }, required: ["id", "thread"] },
  },
  {
    name: "create_deck",
    description:
      `Create a deck on ${site}: slides people present full screen, with speaker notes, a presenter window, a slide grid, phone reading and PDF. ` +
      'Read guide topic "slides" first. Write each slide as a <section>, pick a built-in layout with data-layout, and put speaker notes in <aside class="notes"> inside it. ' +
      "Slides are 1920x1080; the theme and the runtime are added when the deck is shown, so write only the slides (and any CSS of your own). " +
      "Returns the deck's link and id. Change it later with read_deck and edit_deck.",
    inputSchema: {
      type: "object",
      properties: {
        html: { type: "string", description: 'The slides: <section data-layout="title"><h1>…</h1><aside class="notes">…</aside></section><section>…</section>. A whole HTML document works too.' },
        title: { type: "string", description: "The deck's title, shown in footers and the index. Defaults to the <title>, else the first slide's heading." },
        theme: { type: "string", enum: [...THEMES], description: "paper (light, the default) or ink (dark)." },
        css: { type: "string", description: "CSS of your own, applied over the theme: --d-accent, --d-font and the other --d- colours, or rules for a slide." },
        project: { type: "string", description: "Project it belongs to, usually the repo or product name." },
        tags: TAGS_PARAM,
        note: { type: "string", description: "Note for the first version." },
      },
      required: ["html"],
    },
  },
  {
    name: "read_deck",
    description:
      "Read a deck: every slide with its id, hash, layout, title, HTML and speaker notes (apart from the HTML), plus the deck's theme and CSS. " +
      "Use the ids and hashes with edit_deck.",
    inputSchema: { type: "object", properties: { id: { type: "string" }, version: { type: "number", description: "Defaults to the latest version." } }, required: ["id"] },
    _meta: { "anthropic/maxResultSizeChars": 500_000 },
  },
  {
    name: "edit_deck",
    description:
      "Change slides without rewriting the deck. Read it first with read_deck. Ops run in order, all or none, and save one new version: " +
      "insert {html, notes?, after?|before?} adds slides after or before a slide id, or at the end; " +
      "replace {id, html, notes?, if_hash} rewrites a slide and keeps its id (notes left out stay as they were); " +
      "delete {id, if_hash}; move {id, after?|before?}; notes {id, notes, if_hash} changes only the speaker notes; " +
      "css {css} replaces the deck's CSS; set {title?, theme?}. " +
      "Pass each slide's hash from read_deck as if_hash: if the slide changed since you read it, nothing is changed and the reply shows the slide as it is now.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        ops: {
          type: "array",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["insert", "replace", "delete", "move", "notes", "css", "set"] },
              id: { type: "string", description: "The slide to replace, delete, move or annotate." },
              html: { type: "string", description: "One or more <section> slides, for insert and replace." },
              notes: { type: "string", description: "Speaker notes as plain text; empty removes them." },
              after: { type: "string", description: "Slide id to insert or move after." },
              before: { type: "string", description: "Slide id to insert or move before." },
              if_hash: { type: "string", description: "The slide's hash from read_deck." },
              css: { type: "string", description: "The deck's whole CSS, for css." },
              title: { type: "string", description: "New deck title, for set." },
              theme: { type: "string", enum: [...THEMES], description: "For set." },
            },
            required: ["op"],
          },
        },
        note: { type: "string", description: "What changed, shown in the deck's history." },
      },
      required: ["id", "ops"],
    },
  },
  {
    name: "memory_list",
    description:
      "The project's memory: MEMORY.md (the index) and each notebook's name, description (when to read it), size, and who changed it last. " +
      "Without a project, and none set in the connection link, it lists the projects that have memory.",
    inputSchema: { type: "object", properties: { project: MEMORY_PROJECT } },
  },
  {
    name: "memory_read",
    description:
      `Read one notebook of the project's memory, or ${INDEX} (the index), with its version. Pass that version as if_version to change it. ` +
      `Read ${INDEX} at the start of a task, then only the notebooks the task touches.`,
    inputSchema: { type: "object", properties: { project: MEMORY_PROJECT, name: MEMORY_NAME }, required: ["name"] },
  },
  {
    name: "memory_write",
    description:
      'Create a notebook (if_version "new") or replace one whole (if_version from memory_read). A notebook starts with front matter: name, and a description saying when to read it. ' +
      `A new notebook also gets one line in ${INDEX}. To change part of one, use memory_edit or memory_append instead.`,
    inputSchema: {
      type: "object",
      properties: {
        project: MEMORY_PROJECT,
        name: MEMORY_NAME,
        text: { type: "string", description: "The whole notebook, Markdown: ---\\nname: …\\ndescription: Read before …\\n---\\n- facts…" },
        if_version: IF_VERSION,
      },
      required: ["name", "text", "if_version"],
    },
  },
  {
    name: "memory_edit",
    description: "Replace text in a notebook: old_text must appear exactly once. For correcting a fact that turned out wrong or changed.",
    inputSchema: {
      type: "object",
      properties: {
        project: MEMORY_PROJECT,
        name: MEMORY_NAME,
        old_text: { type: "string", description: "Words to replace, exactly as they are, with enough around them to be found once." },
        new_text: { type: "string", description: "What replaces them. Empty removes them." },
        if_version: IF_VERSION,
      },
      required: ["name", "old_text", "new_text", "if_version"],
    },
  },
  {
    name: "memory_append",
    description: "Add lines at the end of a notebook: the usual way to add a fact you just learned.",
    inputSchema: {
      type: "object",
      properties: { project: MEMORY_PROJECT, name: MEMORY_NAME, text: { type: "string", description: "Lines to add, like - Dec 16: deploys need the new key." }, if_version: IF_VERSION },
      required: ["name", "text", "if_version"],
    },
  },
  {
    name: "memory_forget",
    description:
      `Forget a notebook that turned out wrong or no longer applies: agents stop seeing it at once and its line leaves ${INDEX}. ` +
      `People can restore it for ${FORGET_DAYS} days. For a notebook that is only partly wrong, use memory_edit.`,
    inputSchema: {
      type: "object",
      properties: { project: MEMORY_PROJECT, name: MEMORY_NAME, reason: { type: "string", description: "What was wrong, or why it no longer applies." }, if_version: IF_VERSION },
      required: ["name", "reason", "if_version"],
    },
  },
];

/** One slide for agents: where it is, then its HTML and notes. */
function slideText(s: SlideView, i?: number): string[] {
  return [`[${s.id} · ${s.hash} · ${s.layout}]${i === undefined ? "" : ` slide ${i + 1}:`} ${s.title}`, s.html, ...(s.notes ? [`Notes: ${s.notes.replace(/\n/g, "\n  ")}`] : [])];
}

/** Threads as text for agents: where each is, and what was said. */
function threadsText(threads: ThreadView[]): string[] {
  return threads.flatMap((t) => [
    `[thread ${t.id}${t.resolved ? ", resolved" : ""}] on ${t.block ? `block ${t.block}` : "deleted text"}${t.quote ? `: "${t.quote}"` : ""}`,
    ...t.comments.map((c) => `  ${c.by.replace(/^agent:/, "")} (${c.at.slice(0, 16).replace("T", " ")}): ${c.markdown.replace(/\n/g, "\n    ")}`),
  ]);
}

/** A deck's threads as text for agents: the slide each is on, and what was said. */
function slideThreadsText(threads: SlideThread[], slides: SlideView[]): string[] {
  return threads.flatMap((t) => {
    const i = slides.findIndex((s) => s.id === t.slide);
    const where = i < 0 ? `slide ${t.slide} (deleted)` : `slide ${t.slide} (${i + 1}: ${slides[i]!.title})`;
    return [
      `[thread ${t.id}${t.resolved ? ", resolved" : ""}] on ${where}${t.quote ? `: "${t.quote}"` : ""}`,
      ...t.comments.map((c) => `  ${c.by.replace(/^agent:/, "")} (${c.at.slice(0, 16).replace("T", " ")}): ${c.markdown.replace(/\n/g, "\n    ")}`),
    ];
  });
}

const TEXT_TYPE = /^(text\/|application\/json|image\/svg\+xml)/;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);

export type McpDeps = {
  artifacts: Artifacts;
  docs: Docs;
  decks: Decks;
  uploads: Uploads;
  storage: Storage;
  memory: Memory;
  appUrl: string;
  siteName: string;
  /** This server's house style for the guide tool, or null for the brand-neutral defaults. */
  houseStyle?: string | null;
  /** Base URL (ending in /) that serves one version's files without cookies, valid for a couple of hours. */
  filesBase: (id: string, version: number) => string;
};

export class McpServer {
  private artifacts: Artifacts;
  private appUrl: string;
  constructor(private deps: McpDeps) {
    this.artifacts = deps.artifacts;
    this.appUrl = deps.appUrl;
  }

  /**
   * Returns the JSON-RPC response body, or null for notifications (HTTP 202). Everything happens inside `ws`, the
   * agent's workspace. `project` comes from the connection link (/mcp?project=name): the project whose memory the
   * session starts with, and the memory tools' default.
   */
  async handle(body: unknown, ws: WorkspaceId, actor: Actor, opts: { project?: string | null } = {}): Promise<unknown | null> {
    const project = opts.project?.trim() || null;
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => this.one(m as Rpc, ws, actor, project)))).filter((r) => r !== null);
      return out.length ? out : null;
    }
    return this.one(body as Rpc, ws, actor, project);
  }

  /** What the session starts with about memory: the project's rules and index, or the projects that have memory. */
  private async memoryStart(ws: WorkspaceId, project: string | null, room: number): Promise<string> {
    if (project) {
      try {
        return await this.deps.memory.sessionText(ws, project, this.deps.siteName, room);
      } catch (e) {
        if (!isMemoryError(e)) throw e;
      }
    }
    const projects = await this.deps.memory.projects(ws);
    return (
      "Projects keep memory here: a MEMORY.md index and small notebooks that agents read at the start and keep up to date (memory_* tools, guide topic memory). " +
      (projects.length
        ? `Projects with memory: ${projects.slice(0, 30).map((p) => p.project).join(", ")}. When your work is in one of them, memory_read MEMORY.md with that project before you start.`
        : "No project has memory yet.")
    );
  }

  private async one(msg: Rpc, ws: WorkspaceId, actor: Actor, project: string | null): Promise<unknown | null> {
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return { jsonrpc: "2.0", id: msg?.id ?? null, error: { code: -32600, message: "Invalid request" } };
    }
    if (msg.id === undefined) return null; // notification
    const ok = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
    const err = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id, error: { code, message } });

    switch (msg.method) {
      case "initialize": {
        const asked = String(msg.params?.protocolVersion ?? "");
        const base =
          `Publish HTML pages to ${this.deps.siteName} with publish_artifact and share the returned link. ` +
          "Before your first page in a session, call guide and follow it: it says which visual fits the content, how to lay out the page, " +
          "the colours to use, and how to check the page before publishing. " +
          "For writing people will keep editing (plans, specs, notes), make a doc with create_doc and change it with read_doc and edit_doc. " +
          'For slides to present, make a deck with create_deck (read guide topic "slides" first) and change it with read_deck and edit_deck. ' +
          "Reuse an artifact's id to publish a new version instead of creating duplicates. " +
          "Tag what you publish with tags that already exist (list_tags), and fix an artifact's tags with update_artifact. " +
          "When the page is already saved as files, use start_upload and curl instead of publish_artifact. " +
          "To change an existing page, read_artifact it to disk, edit, and upload a new version.";
        return ok({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "openartifactd", version: "0.1.0" },
          instructions: `${base}\n\n${await this.memoryStart(ws, project, INSTRUCTIONS_LIMIT - base.length - 2)}`,
        });
      }
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: tools(this.deps.siteName) });
      case "tools/call":
        return ok(await this.call(String(msg.params?.name ?? ""), (msg.params?.arguments ?? {}) as Record<string, unknown>, ws, actor, project));
      default:
        return err(-32601, `Method not found: ${msg.method}`);
    }
  }

  private async call(name: string, args: Record<string, unknown>, ws: WorkspaceId, actor: Actor, project: string | null = null) {
    const text = (t: string, structured?: unknown, isError = false) => ({
      content: [{ type: "text", text: t }],
      ...(structured ? { structuredContent: structured } : {}),
      ...(isError ? { isError: true } : {}),
    });
    try {
      if (name === "guide") {
        const topic = str(args.topic);
        if (topic && !(GUIDE_TOPICS as readonly string[]).includes(topic)) {
          return text(`No guide topic "${topic}". Topics: ${GUIDE_TOPICS.join(", ")}, or leave out topic for all of it.`, undefined, true);
        }
        return text(guideText(this.deps.siteName, this.deps.houseStyle ?? null, topic as GuideTopic | undefined));
      }
      if (name.startsWith("memory_")) return await this.memory(name, args, ws, actor, project, text);
      if (name === "publish_artifact") {
        const r = await this.artifacts.publish(ws, fromJson(args), actor);
        const url = `${this.appUrl}/a/${r.id}`;
        return text(
          `${r.created ? "Published" : `Published version ${r.version} of`} ${url}${r.notice ? `\n${r.notice}` : ""}`,
          { id: r.id, version: r.version, url, ...(r.notice ? { notice: r.notice } : {}) },
        );
      }
      if (name === "start_upload") return text(...(await this.startUpload(args, ws, actor)));
      if (name === "read_artifact") return await this.read(ws, args, text);
      if (name === "list_artifacts") {
        const rows = await this.artifacts.list(ws, {
          q: typeof args.query === "string" ? args.query : undefined,
          sort: args.sort === "relevance" ? "relevance" : undefined,
          project: typeof args.project === "string" ? args.project : undefined,
          tag: typeof args.tag === "string" ? args.tag : undefined,
          tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
          kind: args.kind === "doc" || args.kind === "page" || args.kind === "deck" || args.kind === "markdown" ? args.kind : undefined,
          limit: Math.min(Number(args.limit ?? 20) || 20, 100),
        });
        const items = rows.map((a) => ({
          id: a.id,
          kind: a.kind,
          title: a.title,
          project: a.project,
          tags: a.tags,
          version: a.latest_version,
          updated_at: a.updated_at,
          url: `${this.appUrl}/a/${a.id}`,
        }));
        const lines = items.map((a) => `- ${a.title} (${a.kind === "page" ? "" : `${a.kind}, `}id ${a.id}, v${a.version}${a.project ? `, ${a.project}` : ""}): ${a.url}`);
        return text(lines.length ? lines.join("\n") : "No artifacts match.", { artifacts: items });
      }
      if (name === "list_tags") {
        const tags = await this.artifacts.tags(ws, str(args.project));
        const lines = tags.map((t) => `- ${t.tag}: ${t.artifacts}${t.projects.length ? ` (${t.projects.join(", ")})` : ""}`);
        return text(lines.length ? lines.join("\n") : "No tags yet.", { tags: tags.map((t) => ({ tag: t.tag, artifacts: t.artifacts, projects: t.projects })) });
      }
      if (name === "update_artifact") {
        const a = await this.artifacts.describe(ws, String(args.id ?? ""), {
          title: typeof args.title === "string" ? args.title : undefined,
          project: typeof args.project === "string" ? args.project : undefined,
          tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
        });
        if (!a) return text(`No artifact with id ${args.id}.`, undefined, true);
        const info = { id: a.id, title: a.title, project: a.project, tags: a.tags, url: `${this.appUrl}/a/${a.id}` };
        return text(`Updated ${info.url}: ${a.tags.length ? a.tags.map((t) => `#${t}`).join(" ") : "no tags"}${a.project ? `, in ${a.project}` : ""}.`, info);
      }
      if (name === "get_artifact") {
        const a = await this.artifacts.get(ws, String(args.id ?? ""));
        if (!a) return text(`No artifact with id ${args.id}.`, undefined, true);
        const info = {
          id: a.id,
          kind: a.kind,
          title: a.title,
          project: a.project,
          tags: a.tags,
          url: `${this.appUrl}/a/${a.id}`,
          versions: a.versions.map((v) => ({ version: v.version, note: v.note, by: v.agent ?? v.user_login, created_at: v.created_at, files: v.files.length })),
        };
        return text(JSON.stringify(info, null, 2), info);
      }
      if (name === "delete_artifact") {
        const id = String(args.id ?? "").toLowerCase();
        const may = await this.artifacts.mayDelete(ws, id, { keyId: actor.keyId ?? 0 });
        if (may === null) return text(`No artifact with id ${id}.`, undefined, true);
        if (!may) return text(`You didn't publish ${id}, so you can't delete it. People can delete it in ${this.appUrl}: the workspace's owners and admins, and whoever published it.`, undefined, true);
        if (args.version !== undefined) {
          const version = Number(args.version);
          await this.artifacts.removeVersion(ws, id, version);
          return text(`Deleted version ${version} of ${id}.`, { id, version });
        }
        await this.artifacts.remove(ws, id);
        return text(`Deleted ${id}.`, { id });
      }
      if (name === "create_doc") {
        const r = await this.deps.docs.create(
          ws,
          {
            title: str(args.title),
            markdown: typeof args.markdown === "string" ? args.markdown : "",
            project: args.project === undefined ? undefined : (str(args.project) ?? null),
            tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
            note: str(args.note) ?? null,
          },
          actor,
        );
        const url = `${this.appUrl}/a/${r.id}`;
        return text(`Created ${url} (id ${r.id}). Read it with read_doc before editing it with edit_doc.`, { id: r.id, version: r.version, url });
      }
      if (name === "create_deck") {
        const r = await this.deps.decks.create(
          ws,
          {
            html: typeof args.html === "string" ? args.html : "",
            title: str(args.title),
            theme: str(args.theme),
            css: typeof args.css === "string" ? args.css : undefined,
            project: args.project === undefined ? undefined : (str(args.project) ?? null),
            tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
            note: str(args.note) ?? null,
          },
          actor,
        );
        const url = `${this.appUrl}/a/${r.id}`;
        const d = (await this.deps.decks.read(ws, r.id))!;
        return text(
          [`Created ${url} (deck ${r.id}, ${d.slides.length} slides). Present it from that link; read_deck gives the slide ids for edit_deck.`, ...(r.notice ? [r.notice] : []), "", ...d.slides.map((s, i) => `${i + 1}. [${s.id} · ${s.hash} · ${s.layout}] ${s.title}`)].join("\n"),
          { id: r.id, version: r.version, url, slides: d.slides.map((s) => ({ id: s.id, hash: s.hash, layout: s.layout, title: s.title })) },
        );
      }
      if (name === "read_deck" || name === "edit_deck") {
        const a = await this.artifacts.get(ws, String(args.id ?? ""));
        if (!a) return text(`No artifact with id ${args.id}.`, undefined, true);
        if (a.kind !== "deck") return text(`${a.id} is a ${a.kind}, not a deck. ${a.kind === "doc" ? "Use read_doc and edit_doc." : "Use read_artifact, and publish a new version with start_upload."}`, undefined, true);
        const url = `${this.appUrl}/a/${a.id}`;
        if (name === "read_deck") {
          const d = (await this.deps.decks.read(ws, a.id, args.version === undefined ? undefined : Number(args.version)))!;
          const out = [
            `${a.title} (deck ${a.id}), ${url}, version ${d.version} of ${a.latest_version}, theme ${d.theme}, ${d.slides.length} slides`,
            "",
            "Slides (id · hash · layout, then the slide's HTML and its speaker notes):",
            ...d.slides.flatMap((s, i) => ["", ...slideText(s, i)]),
            "",
            d.css ? `===== Deck CSS (edit_deck css) =====\n${d.css}` : "Deck CSS: none (edit_deck css adds some).",
            ...(d.head ? ["", `===== Also in <head> =====\n${d.head}`] : []),
          ];
          const open = await this.deps.decks.comments(ws, a.id);
          if (open.length) out.push("", `===== Open comments (${open.length}): reply_comment, resolve_comment =====`, ...slideThreadsText(open, d.slides));
          return text(out.join("\n"), { id: d.id, title: d.title, version: d.version, theme: d.theme, css: d.css, slides: d.slides, threads: open });
        }
        const r = await this.deps.decks.edit(ws, a.id, (Array.isArray(args.ops) ? args.ops : []) as DeckOp[], actor, str(args.note) ?? null);
        return text(`Saved version ${r.version} of ${url}: ${r.slides} slides${r.changed.length ? `, changed ${r.changed.join(", ")}` : ""}. Read it again with read_deck before the next edit.`, {
          id: a.id,
          version: r.version,
          changed: r.changed,
          url,
        });
      }
      if (name.endsWith("_comment") || name === "list_comments") {
        const a = await this.artifacts.get(ws, String(args.id ?? ""));
        if (a?.kind === "deck") {
          const url = `${this.appUrl}/a/${a.id}`;
          if (name === "list_comments") {
            const threads = await this.deps.decks.comments(ws, a.id, { resolved: args.resolved === true });
            const d = (await this.deps.decks.read(ws, a.id))!;
            return text(threads.length ? slideThreadsText(threads, d.slides).join("\n") : "No open comments.", { threads });
          }
          if (name === "add_comment") {
            const r = await this.deps.decks.comment(ws, a.id, { slide: String(args.slide ?? args.block ?? ""), quote: str(args.quote), markdown: String(args.markdown ?? "") }, actor);
            return text(`Comment added (thread ${r.thread}) on ${url}.`, r);
          }
          if (name === "reply_comment") {
            await this.deps.decks.reply(ws, a.id, String(args.thread ?? ""), String(args.markdown ?? ""), actor);
            return text(`Replied in thread ${args.thread}.`);
          }
          if (name === "resolve_comment") {
            await this.deps.decks.resolve(ws, a.id, String(args.thread ?? ""), args.resolved !== false, actor);
            return text(`Thread ${args.thread} ${args.resolved === false ? "reopened" : "resolved"}.`);
          }
        }
      }
      if (name === "read_doc" || name === "edit_doc" || name.endsWith("_comment") || name === "list_comments") {
        const a = await this.artifacts.get(ws, String(args.id ?? ""));
        if (!a) return text(`No artifact with id ${args.id}.`, undefined, true);
        if (a.kind !== "doc") return text(`${a.id} is a ${a.kind}, not a doc. ${a.kind === "deck" ? "Use read_deck and edit_deck." : "Comments are on docs and decks. Use read_artifact, and publish a new version with start_upload."}`, undefined, true);
        const url = `${this.appUrl}/a/${a.id}`;
        if (name === "add_comment" && !str(args.block)) return text("add_comment on a doc needs block: the block's id from read_doc.", undefined, true);
        if (name === "read_doc") {
          const d = await this.deps.docs.read(ws, a.id);
          const out = [
            `${a.title} (doc ${a.id}), ${url}, latest saved version ${a.latest_version}, live revision ${d.rev}`,
            "",
            "Blocks (id · hash · type, then its Markdown; nested blocks are indented):",
            ...d.blocks.map((b) => `${"  ".repeat(b.depth)}[${b.id} · ${b.hash} · ${b.type}] ${b.markdown.replace(/\n/g, "\n" + "  ".repeat(b.depth) + "  ")}`),
            "",
            "===== Whole doc as Markdown =====",
            d.markdown,
          ];
          const open = await this.deps.docs.comments(ws, a.id);
          if (open.length) out.push("", `===== Open comments (${open.length}): reply_comment, resolve_comment =====`, ...threadsText(open));
          return text(out.join("\n"), d);
        }
        if (name === "list_comments") {
          const threads = await this.deps.docs.comments(ws, a.id, { resolved: args.resolved === true });
          return text(threads.length ? threadsText(threads).join("\n") : "No open comments.", { threads });
        }
        if (name === "add_comment") {
          const r = await this.deps.docs.comment(ws, a.id, { block: String(args.block ?? ""), quote: str(args.quote), markdown: String(args.markdown ?? "") }, actor);
          return text(`Comment added (thread ${r.thread}) on ${url}.`, r);
        }
        if (name === "reply_comment") {
          await this.deps.docs.reply(ws, a.id, String(args.thread ?? ""), String(args.markdown ?? ""), actor);
          return text(`Replied in thread ${args.thread}.`);
        }
        if (name === "resolve_comment") {
          await this.deps.docs.resolve(ws, a.id, String(args.thread ?? ""), args.resolved !== false, actor);
          return text(`Thread ${args.thread} ${args.resolved === false ? "reopened" : "resolved"}.`);
        }
        const r = await this.deps.docs.edit(ws, a.id, (Array.isArray(args.ops) ? args.ops : []) as Op[], actor, str(args.note) ?? null);
        return text(`Saved version ${r.version} of ${url}.`, { id: a.id, version: r.version, rev: r.rev, url });
      }
      return text(`Unknown tool: ${name}`, undefined, true);
    } catch (e) {
      if (e instanceof DeckEditError) return text(e.slide ? [e.message, "", ...slideText(e.slide)].join("\n") : e.message, e.slide ? { slide: e.slide } : undefined, true);
      if (e instanceof DocEditError) {
        return text(e.block ? `${e.message}\n\n[${e.block.id} · ${e.block.hash}] ${e.block.markdown}` : e.message, e.block ? { block: e.block } : undefined, true);
      }
      if (e instanceof PublishError) return text(e.message, undefined, true);
      if (isMemoryError(e)) return text(e.current ? `${e.message}\n\n${e.current.text}` : e.message, e.current ? { error: e.message, current: e.current } : undefined, true);
      // Over a limit the server's extension sets: say so, and where to raise it.
      if (isLimitError(e)) return text(e.upgrade ? `${e.message} The workspace's admins can raise the limit at ${e.upgrade}` : e.message, e.upgrade ? { upgrade_url: e.upgrade } : undefined, true);
      throw e;
    }
  }

  private async memory(
    name: string,
    args: Record<string, unknown>,
    ws: WorkspaceId,
    actor: Actor,
    connected: string | null,
    text: (t: string, structured?: unknown, isError?: boolean) => unknown,
  ) {
    const mem = this.deps.memory;
    const asked = str(args.project) ?? connected;
    if (!asked) {
      const projects = await mem.projects(ws);
      const list = projects.map((p) => `- ${p.project} (${p.notebooks} file${p.notebooks === 1 ? "" : "s"})`);
      if (name === "memory_list") {
        return text(
          list.length ? `Projects with memory:\n${list.join("\n")}\n\nPass project to see one.` : "No project has memory yet. Pass project (usually the repository's name) to start one.",
          { projects },
        );
      }
      return text(`Say which project: pass project, usually the repository's name.${list.length ? ` Projects with memory: ${projects.map((p) => p.project).join(", ")}.` : ""}`, undefined, true);
    }
    const project = await mem.resolve(ws, asked);
    const saved = (r: { project: string; name: string; version: string; size: number; created: boolean; notices: string[] }) =>
      text([`Saved ${r.name} in ${r.project}, version ${r.version}.`, ...r.notices].join("\n"), r);

    if (name === "memory_list") {
      const notebooks = await mem.list(ws, project);
      if (!notebooks.length) {
        const start = `${project} has no memory yet. Start it with memory_write ${INDEX} and if_version "new".`;
        return text(`${start}\n\n${MEMORY_RULES}`, { project, notebooks, next: start, rules: MEMORY_RULES });
      }
      const lines = notebooks.map((n) => `- ${n.name}${n.description ? `: ${n.description}` : ""} (${kb(n.size)}, ${n.by ?? "someone"} ${new Date(n.updated_at).toISOString().slice(0, 10)})`);
      return text(`Memory of ${project}:\n${lines.join("\n")}`, { project, notebooks });
    }
    if (name === "memory_read") {
      const n = await mem.read(ws, project, memoryName(args.name));
      const head = `${n.name} in ${n.project}, version ${n.version}, ${kb(n.size)}, changed by ${n.by ?? "someone"} on ${new Date(n.updated_at).toISOString().slice(0, 10)}`;
      const rules = n.name === INDEX ? `\n\n---\n${MEMORY_RULES}` : "";
      // Claude Code shows the structured result in place of the text, so the rules ride in both.
      return text(`${head}\n\n${n.text}${rules}`, { project: n.project, name: n.name, version: n.version, text: n.text, ...(rules ? { rules: MEMORY_RULES } : {}) });
    }
    if (name === "memory_write") return saved(await mem.write(ws, project, args.name, args.text, args.if_version, actor));
    if (name === "memory_edit") return saved(await mem.edit(ws, project, args.name, args.old_text, args.new_text, args.if_version, actor));
    if (name === "memory_append") return saved(await mem.append(ws, project, args.name, args.text, args.if_version, actor));
    if (name === "memory_forget") {
      const r = await mem.forget(ws, project, args.name, args.reason, args.if_version, actor);
      return text(
        `Forgot ${r.name} in ${r.project}: agents no longer see it${r.index_version ? `, and its line left ${INDEX} (now version ${r.index_version})` : ""}. People can restore it until ${r.restorable_until.toISOString().slice(0, 10)}.`,
        r,
      );
    }
    return text(`No tool ${name}.`, undefined, true);
  }

  private async startUpload(args: Record<string, unknown>, ws: WorkspaceId, actor: Actor): Promise<[string, unknown]> {
    const id = str(args.id)?.toLowerCase();
    if (id && !(await this.artifacts.get(ws, id))) throw new PublishError(`No artifact with id ${id}. Leave out id to publish a new one.`);
    const kind = args.kind === undefined ? undefined : args.kind === "deck" || args.kind === "page" || args.kind === "markdown" ? args.kind : null;
    if (kind === null) throw new PublishError("kind is page, deck or markdown.");
    const meta: UploadMeta = {
      id,
      kind,
      title: str(args.title),
      project: args.project === undefined ? undefined : (str(args.project) ?? null),
      tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
      note: str(args.note),
    };
    const { token, expiresAt } = await this.deps.uploads.create(ws, actor, meta);
    const url = `${this.appUrl}/u/${token}`;
    const markdown = kind === "markdown";
    const command = markdown ? `curl -sS --fail-with-body ${url} -F 'file:README.md=@README.md'` : `curl -sS --fail-with-body ${url} -F 'file:index.html=@index.html'`;
    const lines = [
      `Upload link, for one upload until ${expiresAt.toISOString().slice(11, 16)} UTC:`,
      url,
      "",
      "Run this from the folder that holds the page. Each `-F 'file:<path in artifact>=@<local file>'` adds one file:",
      command,
      "",
      ...(markdown ? ["Put your .md file's name after the @. A .md file uploaded with no HTML is published as Markdown even without kind.", ""] : []),
      "Add one -F per extra file, e.g. -F 'file:assets/app.css=@assets/app.css'. The reply is JSON with id, version and url: share the url.",
      id ? `This publishes a new version of ${id}.` : "This creates a new artifact.",
      "If the upload is refused (file type, size), fix it and run the same command again; the link still works.",
    ];
    return [lines.join("\n"), { upload_url: url, expires_at: expiresAt.toISOString(), command, artifact_id: id ?? null }];
  }

  private async read(
    ws: WorkspaceId,
    args: Record<string, unknown>,
    text: (t: string, structured?: unknown, isError?: boolean) => unknown,
  ) {
    const a = await this.artifacts.get(ws, String(args.id ?? ""));
    if (!a) return text(`No artifact with id ${args.id}.`, undefined, true);
    const want = args.version === undefined ? a.latest_version : Number(args.version);
    const v = a.versions.find((x) => x.version === want);
    if (!v) return text(`${a.id} has no version ${args.version}. The latest is ${a.latest_version}.`, undefined, true);

    let files: FileInfo[] = v.files;
    const path = str(args.path);
    if (path) {
      files = files.filter((f) => f.path === path);
      if (!files.length) return text(`No file ${path} in version ${v.version}. Files: ${v.files.map((f) => f.path).join(", ")}`, undefined, true);
    }

    const base = this.deps.filesBase(a.id, v.version);
    const link = (p: string) => base + p.split("/").map(encodeURIComponent).join("/");
    const dir = `artifact-${a.id}`;
    const script = [`mkdir -p ${dir} && cd ${dir}`, ...files.map((f) => `curl -fsS --create-dirs -o '${f.path}' '${link(f.path)}'`)].join("\n");

    const textFiles = files.filter((f) => TEXT_TYPE.test(f.type));
    const textBytes = textFiles.reduce((n, f) => n + f.size, 0);
    const inline = args.inline !== false;
    const fits = textBytes <= INLINE_LIMIT;

    const out = [
      `${a.title} (id ${a.id}), version ${v.version} of ${a.latest_version}, by ${v.agent ?? v.user_login ?? "unknown"} on ${new Date(v.created_at).toISOString().slice(0, 10)}`,
      `Viewer: ${this.appUrl}/a/${a.id}${v.version === a.latest_version ? "" : `?v=${v.version}`}`,
      `Entry page: ${v.entry}`,
      "",
      "Files:",
      ...files.map((f) => `- ${f.path} (${f.type.split(";")[0]}, ${kb(f.size)})`),
      "",
      `Save to disk (links work for ${LINK_HOURS} hours):`,
      "```bash",
      script,
      "```",
    ];
    if (inline && !fits) {
      out.push("", `The text files are ${kb(textBytes)} in total, too large to show here. Read one with \`path\`, or save them with the script.`);
    }
    if (inline && fits) {
      for (const f of textFiles) {
        const data = await this.deps.storage.get(fileKey(a.id, v.version, f.path));
        out.push("", `===== ${f.path} =====`, data ? new TextDecoder().decode(data) : "(missing from storage)");
      }
    }
    return text(out.join("\n"), {
      id: a.id,
      title: a.title,
      version: v.version,
      latest_version: a.latest_version,
      entry: v.entry,
      files: files.map((f) => ({ ...f, url: link(f.path) })),
      download_script: script,
    });
  }
}
