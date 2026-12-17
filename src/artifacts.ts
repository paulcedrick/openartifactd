import type { Db } from "./db.ts";
import { newArtifactId } from "./crypto.ts";
import { docFileKey, fileKey, pagePrefix, versionPrefix, type Storage } from "./storage.ts";
import { asWorkspace, type WorkspaceId } from "./workspaces.ts";
import { Seam } from "./extension.ts";
import { normalizeDeck } from "./decks.ts";
import { isMarkdownPath, markdownArticle, markdownDescription, markdownEntry, markdownTitle } from "./markdown.ts";

export type Actor = { keyId?: number; userId?: number };

export type UploadFile = { path: string; data: Uint8Array };

export type PublishInput = {
  /** Set to add a new version to an existing artifact. */
  id?: string;
  /**
   * For a new artifact: page or deck, or markdown (a .md file shown as a reading page). Left out, it is page, or
   * markdown when the files have a .md and no HTML. A new version keeps the artifact's kind.
   */
  kind?: "page" | "deck" | "markdown";
  title?: string;
  project?: string | null;
  tags?: string[];
  note?: string | null;
  files: UploadFile[];
  /** A person editing a deck in the browser: the new version stays open to their next edits (Artifacts.amend). */
  openBy?: number;
};

export type FileInfo = { path: string; size: number; type: string };

/**
 * page: a set of files, published whole. doc: a live document people and agents edit together (docs.ts).
 * deck: a page whose entry file is a slide show, one <section> per slide (decks.ts).
 * markdown: files whose entry is a .md, kept as published and shown as a reading page (markdown.ts).
 */
export type Kind = "page" | "doc" | "deck" | "markdown";
export const KINDS: readonly Kind[] = ["page", "doc", "deck", "markdown"];

export type Artifact = {
  id: string;
  kind: Kind;
  title: string;
  summary: string;
  project: string | null;
  tags: string[];
  latest_version: number;
  agent: string | null;
  created_at: Date;
  updated_at: Date;
};

export type Version = {
  version: number;
  entry: string;
  files: FileInfo[];
  total_bytes: number;
  note: string | null;
  agent: string | null;
  user_login: string | null;
  created_at: Date;
};

/**
 * A row in page listings: `by` is whoever published the latest version. With a search, `snippet` is a passage of the
 * page's text around the words found, each match between SNIP_START and SNIP_END; it is null when the page's text
 * doesn't contain them (they matched the title, summary or project).
 */
export type ListedArtifact = Artifact & { by: string | null; snippet?: string | null };

/** Marks around matched words in a snippet. Characters that page text almost never has, and that are easy to split on. */
export const SNIP_START = "\u27e6";
export const SNIP_END = "\u27e7";

/** Page text kept for search, in characters. Enough for long reports; past it, the start of the page is searched. */
const BODY_CHARS = 100_000;

export type SearchFilter = {
  q?: string;
  projects?: string[];
  /** Include pages that have no project (alone, or alongside `projects`). */
  noProject?: boolean;
  agents?: string[];
  tags?: string[];
  /** Every one of these tags (a tag page, narrowed by more tags), where `tags` means any of them. */
  allTags?: string[];
  kinds?: Kind[];
  /** relevance: best match first, the default when there is a search (`q`). Without one it means updated. oldest: first made first. */
  sort?: "updated" | "created" | "oldest" | "title" | "relevance";
  limit?: number;
  offset?: number;
  /** Also count the matches, up to COUNT_CAP. */
  count?: boolean;
};

/** Counting stops here: a broad search says "1,000+" rather than scan every match for an exact number. */
export const COUNT_CAP = 1000;

/** How long facets and project summaries are reused. publish() clears them sooner. */
const CACHE_MS = 15_000;

export type SearchResult = {
  items: ListedArtifact[];
  /** Another page follows this one. */
  more: boolean;
  /** Matches, up to COUNT_CAP; null unless the search asked to count. */
  total: number | null;
  /** There are more than COUNT_CAP matches. */
  capped: boolean;
};

export type RecentPage = { id: string; kind: Kind; title: string; latest_version: number; updated_at: Date; by: string | null };

export type ProjectSummary = {
  /** null: pages published without a project. */
  name: string | null;
  pages: number;
  versions: number;
  updated_at: Date;
  agents: string[];
  recent: RecentPage[];
};

export type Change = { id: string; title: string; project: string | null; version: number; note: string | null; by: string | null; created_at: Date };

export type AgentSummary = {
  id: number;
  label: string;
  prefix: string;
  created_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
  created_by: string | null;
  signed_in_from: string | null;
  pages: number;
  versions: number;
  projects: string[];
  last_published: Date | null;
  latest: { id: string; title: string; project: string | null; created_at: Date }[];
};

/** What a workspace holds: people, pages and the bytes they take in storage. */
export type Usage = {
  people: number;
  agents: number;
  pages: number;
  docs: number;
  versions: number;
  /** Every version's files, every doc image and project memory. */
  bytes: number;
  imageBytes: number;
  /** Project memory: notebooks and their changes (src/memory.ts). */
  memoryBytes: number;
  /** The pages that take the most room, biggest first. */
  largest: { id: string; kind: Kind; title: string; versions: number; bytes: number }[];
};

/** Who asks to delete: a person (with whether they manage the workspace), or an agent. */
export type Deleter = { userId: number; manage: boolean } | { keyId: number };

/** A tag across the workspace: how many artifacts carry it, in which projects, and when one of them last changed. */
export type TagSummary = { tag: string; artifacts: number; projects: string[]; updated_at: Date };

/** One tag's page header and filters. `projects` has null for artifacts with no project. */
export type TagDetail = {
  artifacts: number;
  versions: number;
  updated_at: Date;
  agents: string[];
  projects: [string | null, number][];
  /** Other tags on the same artifacts, most shared first. */
  related: [string, number][];
};

/**
 * Tags that look like another spelling of `tag`: the same letters and digits once punctuation and a plural "s" are
 * dropped (deploy, deploys, de-ploy), or one is a whole hyphenated part of the other (cloud, managed-cloud).
 */
export function similarTags(tag: string, all: string[]): string[] {
  const stem = (t: string) => t.replace(/[^\p{L}\p{N}]/gu, "").replace(/s$/, "");
  const parts = (t: string) => t.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const mine = parts(tag);
  return all.filter((t) => t !== tag && (stem(t) === stem(tag) || (mine.length > 1 && mine.includes(t)) || (parts(t).length > 1 && parts(t).includes(tag))));
}

export type Facets = {
  total: number;
  noProject: number;
  projects: [string, number][];
  agents: [string, number][];
  tags: [string, number][];
  kinds: [Kind, number][];
};

export class PublishError extends Error {
  override name = "PublishError";
  constructor(message: string, readonly status: 400 | 404 | 413 = 400) {
    super(message);
  }
}
/** By name: the UI bundle has its own copy of the class. */
export const isPublishError = (e: unknown): e is PublishError => e instanceof Error && e.name === "PublishError";

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  map: "application/json",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
};

export const typeFor = (path: string) => TYPES[path.split(".").pop()!.toLowerCase()];

const MAX_FILES = 200;
/** A file path inside a page: no leading slash, no "..", plain characters. */
export const PATH_RE = /^(?!.*\.\.)(?!\/)[A-Za-z0-9._\-/ ]{1,200}$/;

/** One spelling per tag: lowercase, with spaces and underscores as hyphens ("Managed Cloud", "managed_cloud": managed-cloud). */
export const normalizeTag = (t: string) =>
  t
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");

export function normalizeTags(tags: string[] | undefined): string[] {
  return [...new Set((tags ?? []).map(normalizeTag).filter(Boolean))].slice(0, 12);
}

function pickEntry(files: UploadFile[]): string {
  const html = files.filter((f) => /\.html?$/i.test(f.path));
  const index = html.find((f) => /^index\.html?$/i.test(f.path));
  const entry = index ?? (html.length ? html.sort((a, b) => a.path.length - b.path.length)[0] : undefined);
  if (!entry) throw new PublishError("Include at least one .html file.");
  return entry.path;
}

/** A plain-text teaser for index cards: meta description, else the first words of the page. */
export function summarize(html: string): string {
  // The closing quote must match the opening one, so an apostrophe inside "…" doesn't end the text.
  const meta = html.match(/<meta[^>]+name=["']description["'][^>]*content=(["'])([\s\S]*?)\1/i)?.[2];
  const body = (meta ?? html.replace(/<(script|style|title|head)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " "))
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
  return body.length > 220 ? body.slice(0, 217).trimEnd() + "…" : body;
}

/** The readable text of a page, for search: no tags, scripts, styles or head, entities decoded, spaces collapsed. */
export function pageText(html: string): string {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|head|title|noscript|template|svg)\b[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, BODY_CHARS);
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (m, n) => safeChar(Number(n)) ?? m)
    .replace(/&#x([0-9a-f]+);/gi, (m, n) => safeChar(parseInt(n, 16)) ?? m)
    .replace(/&amp;/g, "&");
}
const safeChar = (n: number) => (n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : undefined);

/** "notes/launch-plan.md": "launch plan". */
const fileTitle = (path: string) => path.split("/").pop()!.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim() || undefined;

export function titleFromHtml(html: string): string | undefined {
  return html.match(/<title[^>]*>([^<]{1,200})<\/title>/i)?.[1]?.trim() || undefined;
}

export class Artifacts {
  constructor(
    private db: Db,
    private storage: Storage,
    private maxBytes: number,
    /** The deployment's extension: limits on storage, hidden history, usage events. */
    readonly seam: Seam = new Seam(),
  ) {}

  validate(files: UploadFile[], kind: Kind = "page"): { entry: string; infos: FileInfo[]; total: number } {
    if (!files.length) throw new PublishError("No files. Send the HTML in `html` or as files.");
    if (files.length > MAX_FILES) throw new PublishError(`Too many files (limit ${MAX_FILES}).`);
    const seen = new Set<string>();
    let total = 0;
    const infos = files.map((f) => {
      const path = f.path.replace(/^\.\//, "");
      if (!PATH_RE.test(path)) throw new PublishError(`Bad file path: ${f.path}`);
      if (seen.has(path)) throw new PublishError(`Duplicate file path: ${path}`);
      seen.add(path);
      const type = typeFor(path);
      if (!type) throw new PublishError(`File type not allowed: ${path}. Use HTML, CSS, JS, JSON, images or fonts.`);
      total += f.data.byteLength;
      f.path = path;
      return { path, size: f.data.byteLength, type };
    });
    if (total > this.maxBytes) {
      throw new PublishError(`Too large: ${(total / 1048576).toFixed(1)} MB (limit ${this.maxBytes / 1048576} MB).`, 413);
    }
    if (kind === "markdown") {
      const entry = markdownEntry(files.map((f) => f.path));
      if (!entry) throw new PublishError("Include a .md file: a markdown artifact opens on one (README.md or index.md first).");
      return { entry, infos, total };
    }
    return { entry: pickEntry(files), infos, total };
  }

  async publish(ws: WorkspaceId, input: PublishInput, actor: Actor): Promise<{ id: string; version: number; created: boolean; notice?: string }> {
    let id = input.id?.toLowerCase();
    let version = 1;
    let created = false;
    // Markdown files with no HTML beside them are a markdown artifact, unless the caller said otherwise.
    const onlyMarkdown = input.files.some((f) => isMarkdownPath(f.path)) && !input.files.some((f) => /\.html?$/i.test(f.path));
    let kind: Kind = input.kind ?? (onlyMarkdown ? "markdown" : "page");
    if (!["page", "deck", "markdown"].includes(kind)) throw new PublishError("kind is page, deck or markdown. Make a doc with create_doc.");

    if (id) {
      const [row] = await this.db.in(ws)`select latest_version, kind from artifacts where id = ${id} and workspace_id = ${ws}`;
      if (!row) throw new PublishError(`No artifact with id ${id}.`, 404);
      if (row.kind === "doc") throw new PublishError(`${id} is a doc, not a page. Change it with edit_doc (or POST /api/docs/${id}/edits).`);
      if (input.kind && input.kind !== row.kind) throw new PublishError(`${id} is a ${row.kind}; a new version can't make it a ${input.kind}. Publish a new ${input.kind} instead.`);
      kind = row.kind;
      version = row.latest_version + 1;
    }
    const { entry, infos, total } = this.validate(input.files, kind);

    // A deck is stored in one form: its slides parsed, each with an id, and joined back.
    const entryFile = input.files.find((f) => f.path === entry)!;
    let notice: string | undefined;
    if (kind === "deck") {
      const d = normalizeDeck(new TextDecoder().decode(entryFile.data), input.title);
      entryFile.data = new TextEncoder().encode(d.html);
      const info = infos.find((f) => f.path === entry)!;
      const grew = entryFile.data.byteLength - info.size;
      info.size = entryFile.data.byteLength;
      if (total + grew > this.maxBytes) throw new PublishError(`Too large (limit ${this.maxBytes / 1048576} MB).`, 413);
      if (!id) input.title ||= d.title;
      notice = d.notice ?? undefined;
    }
    const totalBytes = infos.reduce((n, f) => n + f.size, 0);
    const entryText = new TextDecoder().decode(entryFile.data);
    // A markdown file is read through its rendered text: what a reader sees is what search finds.
    const entryHtml = kind === "markdown" ? markdownArticle(entryText).html : entryText;
    const summary = (kind === "markdown" && markdownDescription(entryText)) || summarize(entryHtml);
    const body = pageText(entryHtml);
    const tags = input.tags === undefined ? undefined : normalizeTags(input.tags);

    if (!id) {
      const title =
        input.title?.trim() ||
        (kind === "markdown" ? markdownTitle(entryText) || fileTitle(entry) : titleFromHtml(entryHtml));
      if (!title) throw new PublishError("A title is required.");
      id = newArtifactId();
      created = true;
      input.title = title;
    }

    await this.seam.check(ws, { kind: "storage.add", bytes: totalBytes });
    // Upload first: a failed upload leaves no row pointing at missing files.
    for (const f of input.files) await this.storage.put(fileKey(id, version, f.path), f.data, typeFor(f.path)!);

    await this.db.in(ws).begin(async (tx) => {
      if (created) {
        await tx`insert into artifacts (workspace_id, id, kind, title, summary, body, body_version, project, tags, created_by_key, created_by_user)
                 values (${ws}, ${id}, ${kind}, ${input.title!}, ${summary}, ${body}, ${version}, ${input.project?.trim() || null}, ${tx.array(tags ?? [], "text")},
                         ${actor.keyId ?? null}, ${actor.userId ?? null})`;
      } else {
        const [row] = await tx`select latest_version from artifacts where id = ${id} and workspace_id = ${ws} for update`;
        if (row.latest_version + 1 !== version) throw new PublishError("Someone published a version at the same time. Try again.");
        await tx`update artifacts set
                   latest_version = ${version},
                   summary = ${summary},
                   body = ${body},
                   body_version = ${version},
                   title = coalesce(${input.title?.trim() || null}, title),
                   project = case when ${input.project !== undefined} then ${input.project?.trim() || null} else project end,
                   tags = coalesce(${tags ? tx.array(tags, "text") : null}::text[], tags),
                   updated_at = now()
                 where id = ${id} and workspace_id = ${ws}`;
      }
      await tx`insert into versions (workspace_id, artifact_id, version, entry, files, total_bytes, note, published_by_key, published_by_user, open_by, edited_at)
               values (${ws}, ${id}, ${version}, ${entry}, ${infos}, ${totalBytes}, ${input.note?.trim() || null},
                       ${actor.keyId ?? null}, ${actor.userId ?? null}, ${input.openBy ?? null}, ${input.openBy ? new Date() : null})`;
    });
    this.clearCache(ws);
    this.seam.emit({ type: "usage.changed", ws });

    return { id: id!, version, created, ...(notice ? { notice } : {}) };
  }

  /**
   * A person's next edit to the version they have open (PublishInput.openBy): the entry file is written again in
   * place of the latest version's, instead of making a new version. False when that version isn't theirs to add
   * to any more (someone published since, they saved it, or `quiet` ms passed since their last edit).
   */
  async amend(ws: WorkspaceId, id: string, file: UploadFile, by: number, opts: { quiet: number; title?: string }): Promise<{ version: number } | false> {
    const html = new TextDecoder().decode(file.data);
    const type = typeFor(file.path)!;
    let version = 0;
    let grew = 0;
    const done = await this.db.in(ws).begin(async (tx) => {
      const [v] = await tx`
        select v.version, v.entry, v.files, v.total_bytes from artifacts a join versions v on v.artifact_id = a.id and v.version = a.latest_version
        where a.id = ${id} and a.workspace_id = ${ws} and v.open_by = ${by} and v.edited_at > now() - ${opts.quiet / 1000}::float8 * interval '1 second'
        for update of a`;
      if (!v || v.entry !== file.path) return false;
      version = v.version;
      const infos = (v.files as FileInfo[]).map((f) => (f.path === file.path ? { ...f, size: file.data.byteLength } : f));
      const total = infos.reduce((n, f) => n + f.size, 0);
      grew = total - Number(v.total_bytes);
      if (grew > 0) await this.seam.check(ws, { kind: "storage.add", bytes: grew });
      await this.storage.put(fileKey(id, version, file.path), file.data, type);
      await tx`update versions set files = ${infos}, total_bytes = ${total}, edited_at = now() where artifact_id = ${id} and workspace_id = ${ws} and version = ${version}`;
      await tx`update artifacts set summary = ${summarize(html)}, body = ${pageText(html)}, body_version = ${version},
                 title = coalesce(${opts.title?.trim() || null}, title), updated_at = now()
               where id = ${id} and workspace_id = ${ws}`;
      return true;
    });
    if (!done) return false;
    this.clearCache(ws);
    if (grew) this.seam.emit({ type: "usage.changed", ws });
    return { version };
  }

  /** Closes the version a person has open, with their note: their next edit makes a new version. */
  async closeOpen(ws: WorkspaceId, id: string, by: number, note: string | null): Promise<number | null> {
    const [v] = await this.db.in(ws)`
      update versions v set open_by = null, note = coalesce(${note}, v.note)
      from artifacts a where a.id = ${id} and a.workspace_id = ${ws} and v.artifact_id = a.id and v.version = a.latest_version and v.open_by = ${by}
      returning v.version`;
    if (v) this.clearCache(ws);
    return v ? Number(v.version) : null;
  }

  /** Simple listing for the API and MCP: one value per filter. */
  async list(
    ws: WorkspaceId,
    f: { q?: string; project?: string; agent?: string; tag?: string; tags?: string[]; kind?: Kind; limit?: number; sort?: "updated" | "relevance" } = {},
  ): Promise<ListedArtifact[]> {
    // `tag` and `tags` together: every one of them.
    const all = normalizeTags([...(f.tag ? [f.tag] : []), ...(f.tags ?? [])]);
    const { items } = await this.search(ws, {
      q: f.q,
      // Newest first, as the API and MCP tool have always listed, unless the caller asks for best match.
      sort: f.sort ?? "updated",
      projects: f.project ? [f.project] : undefined,
      agents: f.agent ? [f.agent] : undefined,
      allTags: all.length ? all : undefined,
      kinds: f.kind ? [f.kind] : undefined,
      limit: f.limit,
    });
    return items;
  }

  /**
   * Listing for the web UI. Values within one filter are alternatives (any of these projects);
   * different filters must all match. `by` is whoever published the latest version.
   *
   * The page is picked from `artifacts` alone (filter, sort, limit), and only those rows are joined to their
   * author and latest version, so the cost follows the page size rather than the library size. `more` says whether
   * another page follows. With `count`, `total` counts the matches up to COUNT_CAP; past it, `capped` is true.
   */
  async search(ws: WorkspaceId, f: SearchFilter = {}): Promise<SearchResult> {
    // Pieces of the two queries below, which run them in the workspace.
    const piece = this.db;
    const limit = Math.min(Math.max(f.limit ?? 200, 1), 500);
    const offset = Math.max(f.offset ?? 0, 0);
    const tsq = this.tsquery(f.q);
    const where = this.where(ws, f, tsq);
    const sort = f.sort === "relevance" || (!f.sort && tsq) ? (tsq ? "relevance" : "updated") : (f.sort ?? "updated");
    // Inside the CTE `rank` is its own output column; outside, a column of `a`.
    const order = (inner: boolean) =>
      sort === "relevance"
        ? inner
          ? piece`rank desc, a.updated_at desc, a.id`
          : piece`a.rank desc, a.updated_at desc, a.id`
        : sort === "title"
          ? piece`lower(a.title) asc, a.updated_at desc, a.id`
          : sort === "created"
            ? piece`a.created_at desc, a.updated_at desc, a.id`
            : sort === "oldest"
              ? piece`a.created_at asc, a.id`
              : piece`a.updated_at desc, a.id`;
    const page = this.db.in(ws)`
      with a as (
        select a.id, a.kind, a.title, a.summary, a.project, a.tags, a.latest_version, a.created_by_key, a.created_by_user,
               a.created_at, a.updated_at, ${tsq ? piece`ts_rank(a.search_head, ${tsq})` : piece`0`} as rank
        from artifacts a where a.workspace_id = ${ws} and ${where} order by ${order(true)} limit ${limit + 1} offset ${offset})
      select a.id, a.kind, a.title, a.summary, a.project, a.tags, a.latest_version, k.label as agent,
             coalesce(vk.label, vu.login, k.label, u.login) as by, a.created_at, a.updated_at,
             ${
               tsq
                 ? piece`(select ts_headline('english', left(x.body, 20000), ${tsq},
                        ${`MaxFragments=1, MaxWords=20, MinWords=8, StartSel=${SNIP_START}, StopSel=${SNIP_END}`})
                       from artifacts x where x.id = a.id and x.workspace_id = ${ws})`
                 : piece`null`
             } as snippet
      from a
        left join api_keys k on k.id = a.created_by_key
        left join users u on u.id = a.created_by_user
        left join versions v on v.artifact_id = a.id and v.workspace_id = ${ws} and v.version = a.latest_version
        left join api_keys vk on vk.id = v.published_by_key
        left join users vu on vu.id = v.published_by_user
      order by ${order(false)}`;
    const [rows, counted] = await Promise.all([
      page,
      f.count ? this.db.in(ws)`select count(*)::int as n from (select 1 from artifacts a where a.workspace_id = ${ws} and ${where} limit ${COUNT_CAP + 1}) x` : null,
    ]);
    const items = (rows as ListedArtifact[]).slice(0, limit).map((r) => {
      // Without a match in the page text, ts_headline returns its first words, unmarked: no snippet then.
      const snippet = typeof r.snippet === "string" && r.snippet.includes(SNIP_START) ? r.snippet : null;
      return tsq ? { ...r, snippet } : (({ snippet: _, ...rest }) => rest)(r);
    });
    const n: number | null = counted ? counted[0].n : null;
    return { items, more: rows.length > limit, total: n === null ? null : Math.min(n, COUNT_CAP), capped: n !== null && n > COUNT_CAP };
  }

  /**
   * The words of a search as a text-search query. Plain words all have to match, each as a prefix, so results follow
   * typing ("pri" finds "pricing"). With quotes, "or" or a leading "-", it is read as a web search: "exact phrase",
   * a or b, -without. Null when there is no search; `false` when it has no words to look for.
   */
  private tsquery(q: string | undefined) {
    const text = q?.trim();
    if (!text) return null;
    if (/["\u201c\u201d]|(^|\s)-[\p{L}\p{N}]|\sor\s/iu.test(text)) return this.db`websearch_to_tsquery('english', ${text})`;
    const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!words.length) return this.db`''::tsquery`;
    return this.db`to_tsquery('english', ${words.map((w) => `${w}:*`).join(" & ")})`;
  }

  /**
   * The filters shared by a page of results and its count. Only the filters in use go into the SQL: a
   * `$1 is null or …` condition would keep a reused (generic) query plan from using the indexes.
   */
  private where(ws: WorkspaceId, f: SearchFilter, tsq: ReturnType<Artifacts["tsquery"]>) {
    // Pieces of a query, which runs them in the workspace (search above).
    const piece = this.db;
    // The workspace filter is in the queries themselves, beside this clause.
    const conds = [piece`true`];
    if (tsq) conds.push(piece`a.search @@ ${tsq}`);
    const projects = f.projects?.length ? piece.array(f.projects, "text") : null;
    if (projects && f.noProject) conds.push(piece`(a.project = any(${projects}::text[]) or a.project is null)`);
    else if (projects) conds.push(piece`a.project = any(${projects}::text[])`);
    else if (f.noProject) conds.push(piece`a.project is null`);
    if (f.agents?.length) {
      const agents = piece.array(f.agents, "text");
      conds.push(piece`(a.created_by_key in (select id from api_keys where workspace_id = ${ws} and label = any(${agents}::text[]))
               or (a.created_by_key is null and a.created_by_user in (select id from users where login = any(${agents}::text[]))))`);
    }
    if (f.tags?.length) conds.push(piece`a.tags && ${piece.array(f.tags, "text")}::text[]`);
    if (f.allTags?.length) conds.push(piece`a.tags @> ${piece.array(f.allTags, "text")}::text[]`);
    if (f.kinds?.length) conds.push(piece`a.kind = any(${piece.array(f.kinds, "text")}::text[])`);
    return conds.reduce((all, c) => piece`${all} and ${c}`);
  }

  /**
   * Reads the entry page of every page whose stored text isn't from its latest version: pages from before full-text
   * search, and pages an older release published during an update. Runs in the background at start; returns how many
   * it filled. A page whose file can't be read gets empty text, so it isn't tried again until its next version.
   */
  async fillPageText(batch = 50): Promise<number> {
    let filled = 0;
    for (;;) {
      // any-workspace: the search text of every workspace's pages is filled at start, on purpose.
      const rows = await this.db.any`
        select a.id, a.kind, a.latest_version as version, v.entry
        from artifacts a join versions v on v.artifact_id = a.id and v.version = a.latest_version
        where a.kind in ('page', 'deck', 'markdown') and a.body_version is distinct from a.latest_version
        order by a.id limit ${batch}`;
      if (!rows.length) return filled;
      for (const r of rows as { id: string; kind: Kind; version: number; entry: string }[]) {
        const data = await this.storage.get(fileKey(r.id, r.version, r.entry)).catch(() => null);
        const text = data ? new TextDecoder().decode(data) : "";
        const body = data ? pageText(r.kind === "markdown" ? markdownArticle(text).html : text) : "";
        // Only if no one published a newer version meanwhile; that publish wrote its own text.
        // any-workspace: one page by its server-wide id, part of the fill above.
        await this.db.any`update artifacts set body = ${body}, body_version = ${r.version} where id = ${r.id} and latest_version = ${r.version}`;
        filled++;
      }
      if (filled) this.clearCache();
    }
  }

  // ----- deleting -----

  /** Called with a page's id once it is deleted: Docs closes the live doc. */
  onRemove?: (id: string) => void;

  /**
   * Whether `who` may delete the page: the workspace's owners and admins, and whoever published it, in person or
   * through an agent they connected. An agent may delete what it published itself. Null: no such page here.
   */
  async mayDelete(ws: WorkspaceId, id: string, who: Deleter): Promise<boolean | null> {
    const [a] = await this.db.in(ws)`
      select a.created_by_user, a.created_by_key, k.created_by as key_owner
      from artifacts a left join api_keys k on k.id = a.created_by_key
      where a.id = ${id.toLowerCase()} and a.workspace_id = ${ws}`;
    if (!a) return null;
    if ("keyId" in who) return a.created_by_key !== null && Number(a.created_by_key) === who.keyId;
    if (who.manage) return true;
    const mine = (x: unknown) => x !== null && Number(x) === who.userId;
    return mine(a.created_by_user) || mine(a.key_owner);
  }

  /** Deletes a page or doc: its rows, every version's files and its images. False if there is no such page here. */
  async remove(ws: WorkspaceId, id: string): Promise<boolean> {
    id = id.toLowerCase();
    const gone = await this.db.in(ws)`delete from artifacts where id = ${id} and workspace_id = ${ws} returning id`;
    if (!gone.length) return false;
    this.clearCache(ws);
    this.onRemove?.(id);
    this.seam.emit({ type: "usage.changed", ws });
    // Rows first: a file left behind by a failed delete is wasted space, while a row without its files is a broken page.
    await this.storage.deleteAll(pagePrefix(id)).catch((e) => console.error(`Storage: couldn't delete the files of ${id}:`, e));
    return true;
  }

  /** Deletes one old version and its files. The latest version stays: delete the page instead. */
  async removeVersion(ws: WorkspaceId, id: string, version: number): Promise<void> {
    id = id.toLowerCase();
    await this.db.in(ws).begin(async (tx) => {
      const [a] = await tx`select latest_version from artifacts where id = ${id} and workspace_id = ${ws} for update`;
      if (!a) throw new PublishError(`No artifact with id ${id}.`, 404);
      if (version === a.latest_version) throw new PublishError(`v${version} is the latest version. Delete the whole page instead, or publish a newer version first.`);
      const gone = await tx`delete from versions where artifact_id = ${id} and workspace_id = ${ws} and version = ${version} returning version`;
      if (!gone.length) throw new PublishError(`${id} has no version ${version}.`, 404);
    });
    this.clearCache(ws);
    this.seam.emit({ type: "usage.changed", ws });
    await this.storage.deleteAll(versionPrefix(id, version)).catch((e) => console.error(`Storage: couldn't delete the files of ${id} v${version}:`, e));
  }

  /** Deletes a workspace and everything in it: pages, files, agents, invites and memberships. */
  async removeWorkspace(ws: WorkspaceId): Promise<void> {
    const ids = (await this.db.in(ws)`select id from artifacts where workspace_id = ${ws}`).map((r: { id: string }) => r.id);
    // The workspace's rows go with it (foreign keys on delete cascade); sessions in it fall back to another workspace.
    await this.db.in(ws)`delete from workspaces where id = ${ws}`;
    this.clearCache(ws);
    this.seam.emit({ type: "workspace.deleted", ws });
    for (const id of ids) {
      this.onRemove?.(id);
      await this.storage.deleteAll(pagePrefix(id)).catch((e) => console.error(`Storage: couldn't delete the files of ${id}:`, e));
    }
  }

  // ----- doc images and usage -----

  /** Records an image added to a doc, so it counts toward the workspace's storage. */
  async addDocFile(ws: WorkspaceId, id: string, name: string, data: Uint8Array, type: string): Promise<void> {
    await this.seam.check(ws, { kind: "storage.add", bytes: data.byteLength });
    await this.storage.put(docFileKey(id, name), data, type);
    await this.db.in(ws)`insert into doc_files (workspace_id, artifact_id, name, size) values (${ws}, ${id}, ${name}, ${data.byteLength}) on conflict do nothing`;
    this.seam.emit({ type: "usage.changed", ws });
  }

  /**
   * Adds rows for the images of docs whose images were never counted: docs from before doc_files, and docs an older
   * release made during an update. Runs in the background at start; returns how many docs it looked at.
   */
  async countDocFiles(batch = 50): Promise<number> {
    let done = 0;
    for (;;) {
      // any-workspace: the images of every workspace's docs are counted at start, on purpose.
      const rows = await this.db.any`select id, workspace_id from artifacts where kind = 'doc' and not files_counted order by id limit ${batch}`;
      if (!rows.length) return done;
      for (const r of rows as { id: string; workspace_id: number }[]) {
        const files = await this.storage.list(`${pagePrefix(r.id)}files/`);
        await this.db.in(asWorkspace(r.workspace_id)).begin(async (tx) => {
          for (const f of files)
            await tx`insert into doc_files (workspace_id, artifact_id, name, size) values (${r.workspace_id}, ${r.id}, ${f.key.split("/").pop()!}, ${f.size})
                     on conflict do nothing`;
          await tx`update artifacts set files_counted = true where id = ${r.id} and workspace_id = ${r.workspace_id}`;
        });
        done++;
      }
    }
  }

  /** People, agents, pages and storage in one workspace, counted now. */
  async usage(ws: WorkspaceId): Promise<Usage> {
    const [[r], largest] = await Promise.all([
      this.db.in(ws)`
        select
          (select count(*) from memberships where workspace_id = ${ws} and removed_at is null)::int as people,
          (select count(*) from api_keys where workspace_id = ${ws} and revoked_at is null)::int as agents,
          (select count(*) from artifacts where workspace_id = ${ws} and kind <> 'doc')::int as pages,
          (select count(*) from artifacts where workspace_id = ${ws} and kind = 'doc')::int as docs,
          (select count(*) from versions where workspace_id = ${ws})::int as versions,
          (select coalesce(sum(total_bytes), 0) from versions where workspace_id = ${ws})::float8 as version_bytes,
          (select coalesce(sum(size), 0) from doc_files where workspace_id = ${ws})::float8 as image_bytes,
          ((select coalesce(sum(octet_length(text)), 0) from memory_notebooks where workspace_id = ${ws})
            + (select coalesce(sum(octet_length(text)), 0) from memory_changes where workspace_id = ${ws}))::float8 as memory_bytes`,
      this.db.in(ws)`
        select a.id, a.kind, a.title, v.n::int as versions,
               (v.bytes + coalesce((select sum(size) from doc_files f where f.artifact_id = a.id and f.workspace_id = ${ws}), 0))::float8 as bytes
        from artifacts a
        join (select artifact_id, count(*) as n, sum(total_bytes) as bytes from versions where workspace_id = ${ws} group by 1) v on v.artifact_id = a.id
        where a.workspace_id = ${ws}
        order by bytes desc, a.id limit 10`,
    ]);
    return {
      people: r.people,
      agents: r.agents,
      pages: r.pages,
      docs: r.docs,
      versions: r.versions,
      bytes: r.version_bytes + r.image_bytes + r.memory_bytes,
      imageBytes: r.image_bytes,
      memoryBytes: r.memory_bytes,
      largest: (largest as Usage["largest"]).map((x) => ({ ...x, bytes: Number(x.bytes) })),
    };
  }

  /** Forgets one workspace's cached lists (all of them without one), after a change made elsewhere (a doc's new version). */
  clearCache(ws?: WorkspaceId) {
    if (ws === undefined) return this.cache.clear();
    for (const k of this.cache.keys()) if (k.startsWith(`${ws}:`)) this.cache.delete(k);
  }

  /** Lists that only change when someone publishes are kept briefly, per workspace; publish() clears them. */
  private cache = new Map<string, { at: number; value: Promise<unknown> }>();
  private cached<T>(ws: WorkspaceId, name: string, load: () => Promise<T>): Promise<T> {
    const key = `${ws}:${name}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value as Promise<T>;
    const value = load();
    this.cache.set(key, { at: Date.now(), value });
    value.catch(() => this.cache.get(key)?.value === value && this.cache.delete(key));
    return value;
  }

  /** One summary per project, most recently active first, with its three latest pages. The project-less pages come as name null. */
  projects(ws: WorkspaceId): Promise<ProjectSummary[]> {
    return this.cached(ws, "projects", async () => {
      const [rows, recent] = await Promise.all([
        this.projectSummaries(ws),
        this.db.in(ws)`
          select * from (
            select a.id, a.kind, a.title, a.project, a.latest_version, a.updated_at,
                   row_number() over (partition by a.project order by a.updated_at desc) as n
            from artifacts a where a.workspace_id = ${ws}
          ) x where n <= 3 order by updated_at desc`,
      ]);
      // Who published each of these few pages' latest version, looked up for them alone.
      const ids = recent.map((r: { id: string }) => r.id);
      const by = new Map<string, string | null>(
        ids.length
          ? (
              await this.db.in(ws)`
                select v.artifact_id as id, coalesce(vk.label, vu.login) as by
                from versions v join artifacts a on a.id = v.artifact_id and v.version = a.latest_version
                  left join api_keys vk on vk.id = v.published_by_key left join users vu on vu.id = v.published_by_user
                where v.workspace_id = ${ws} and v.artifact_id = any(${this.db.array(ids, "text")}::text[])`
            ).map((r: { id: string; by: string | null }) => [r.id, r.by])
          : [],
      );
      return rows.map((p) => ({
        ...p,
        recent: recent
          .filter((r: { project: string | null }) => r.project === p.name)
          .map((r: RecentPage & { project: string | null }) => ({ id: r.id, kind: r.kind, title: r.title, latest_version: r.latest_version, updated_at: r.updated_at, by: by.get(r.id) ?? null })),
      }));
    });
  }

  /** Per project: pages, versions, last change and agents, without the recent pages. */
  projectSummaries(ws: WorkspaceId): Promise<Omit<ProjectSummary, "recent">[]> {
    return this.cached(ws, "project-summaries", () => this.summaries(ws, null));
  }

  /** One project's summary (null: the pages with no project), or null if it has no pages. */
  async projectSummary(ws: WorkspaceId, name: string | null): Promise<Omit<ProjectSummary, "recent"> | null> {
    return (await this.summaries(ws, { name }))[0] ?? null;
  }

  private async summaries(ws: WorkspaceId, only: { name: string | null } | null): Promise<Omit<ProjectSummary, "recent">[]> {
    return await this.db.in(ws)`
      select a.project as name, count(*)::int as pages, sum(a.latest_version)::int as versions,
             max(a.updated_at) as updated_at,
             coalesce(array_agg(distinct coalesce(k.label, u.login)) filter (where coalesce(k.label, u.login) is not null), '{}') as agents
      from artifacts a left join api_keys k on k.id = a.created_by_key left join users u on u.id = a.created_by_user
      where a.workspace_id = ${ws} and (${only === null} or a.project is not distinct from ${only?.name ?? null}::text)
      group by a.project order by max(a.updated_at) desc`;
  }

  /** Newest versions first, across everything, within one project (null: pages with no project) or with one tag. */
  async changes(ws: WorkspaceId, f: { project?: string | null; tag?: string; limit?: number } = {}): Promise<Change[]> {
    const scoped = f.project !== undefined;
    return this.db.in(ws)`
      select v.artifact_id as id, a.title, a.project, v.version, v.note, coalesce(k.label, u.login) as by, v.created_at
      from versions v join artifacts a on a.id = v.artifact_id
        left join api_keys k on k.id = v.published_by_key left join users u on u.id = v.published_by_user
      where v.workspace_id = ${ws} and (${!scoped} or a.project is not distinct from ${f.project ?? null}::text)
        and ${f.tag ? this.db`a.tags @> ${this.db.array([f.tag], "text")}::text[]` : this.db`true`}
      order by v.created_at desc, v.version desc
      limit ${Math.min(Math.max(f.limit ?? 20, 1), 200)}`;
  }

  /** Every tag in the workspace, most used first; with a project, counted inside it. */
  tags(ws: WorkspaceId, project?: string): Promise<TagSummary[]> {
    const load = () =>
      this.db.in(ws)`
        select t as tag, count(*)::int as artifacts,
               coalesce(array_agg(distinct a.project) filter (where a.project is not null), '{}') as projects,
               max(a.updated_at) as updated_at
        from artifacts a, unnest(a.tags) t
        where a.workspace_id = ${ws} and ${project === undefined ? this.db`true` : this.db`a.project = ${project}`}
        group by t order by count(*) desc, t` as Promise<TagSummary[]>;
    return project === undefined ? this.cached(ws, "tags", load) : load();
  }

  /**
   * Changes an artifact's title, project or tags without a new version. `tags` replaces the list. A doc's title
   * follows its first heading, so it can't be set here. Returns the artifact as it is now, or null if there is none.
   */
  async describe(ws: WorkspaceId, id: string, f: { title?: string; project?: string | null; tags?: string[] }): Promise<Artifact | null> {
    const [row] = await this.db.in(ws)`select kind from artifacts where id = ${id.toLowerCase()} and workspace_id = ${ws}`;
    if (!row) return null;
    const title = f.title?.trim();
    if (f.title !== undefined && !title) throw new PublishError("A title can't be empty.");
    if (title && row.kind === "doc") throw new PublishError("A doc's title is its first heading: change the heading with edit_doc.");
    const tags = f.tags === undefined ? null : normalizeTags(f.tags);
    await this.db.in(ws)`
      update artifacts set
        title = coalesce(${title?.slice(0, 200) ?? null}, title),
        project = case when ${f.project !== undefined} then ${f.project?.trim() || null} else project end,
        tags = coalesce(${tags ? this.db.array(tags, "text") : null}::text[], tags)
      where id = ${id.toLowerCase()} and workspace_id = ${ws}`;
    this.clearCache(ws);
    return this.get(ws, id);
  }

  /** One tag's counts, projects, agents and related tags; null when no artifact carries it. */
  async tag(ws: WorkspaceId, tag: string): Promise<TagDetail | null> {
    const has = this.db`a.tags @> ${this.db.array([tag], "text")}::text[]`;
    const [[head], projects, related] = await Promise.all([
      this.db.in(ws)`
        select count(*)::int as artifacts, coalesce(sum(a.latest_version), 0)::int as versions, max(a.updated_at) as updated_at,
               coalesce(array_agg(distinct coalesce(k.label, u.login)) filter (where coalesce(k.label, u.login) is not null), '{}') as agents
        from artifacts a left join api_keys k on k.id = a.created_by_key left join users u on u.id = a.created_by_user
        where a.workspace_id = ${ws} and ${has}`,
      this.db.in(ws)`select a.project as k, count(*)::int as n from artifacts a where a.workspace_id = ${ws} and ${has} group by 1 order by 2 desc, 1 nulls last`,
      this.db.in(ws)`
        select t as k, count(*)::int as n from artifacts a, unnest(a.tags) t
        where a.workspace_id = ${ws} and ${has} and t <> ${tag}
        group by 1 order by 2 desc, 1 limit 30`,
    ]);
    if (!head?.artifacts) return null;
    const pairs = <T,>(rows: { k: T; n: number }[]) => rows.map((r) => [r.k, r.n] as [T, number]);
    return { ...(head as Omit<TagDetail, "projects" | "related">), projects: pairs<string | null>(projects), related: pairs<string>(related) };
  }

  /**
   * Renames a tag on every artifact in the workspace that has it. Renaming to a tag that exists merges the two: an
   * artifact with both keeps one. No new versions; returns how many artifacts changed.
   */
  async renameTag(ws: WorkspaceId, from: string, to: string): Promise<{ tag: string; artifacts: number }> {
    const [name] = normalizeTags([to]);
    if (!name) throw new PublishError("A tag needs a name.");
    if (name === from) return { tag: name, artifacts: 0 };
    const rows = await this.db.in(ws)`
      update artifacts set tags = array(
        select x from unnest(array_replace(tags, ${from}::text, ${name}::text)) with ordinality u(x, i) group by x order by min(i))
      where workspace_id = ${ws} and tags @> ${this.db.array([from], "text")}::text[]
      returning id`;
    this.clearCache(ws);
    return { tag: name, artifacts: rows.length };
  }

  /** Per API key: what it published. Revoked keys come last. */
  async agents(ws: WorkspaceId): Promise<AgentSummary[]> {
    const keys = await this.db.in(ws)`
      select k.id, k.label, k.prefix, k.created_at, k.last_used_at, k.revoked_at, u.login as created_by, k.signed_in_from,
             (select count(*) from artifacts a where a.created_by_key = k.id)::int as pages,
             (select count(*) from versions v where v.published_by_key = k.id)::int as versions,
             coalesce((select array_agg(distinct a.project) from versions v join artifacts a on a.id = v.artifact_id
                       where v.published_by_key = k.id and a.project is not null), '{}') as projects,
             (select max(v.created_at) from versions v where v.published_by_key = k.id) as last_published
      from api_keys k left join users u on u.id = k.created_by
      where k.workspace_id = ${ws}
      order by (k.revoked_at is not null), coalesce((select max(v.created_at) from versions v where v.published_by_key = k.id), k.created_at) desc`;
    const latest = await this.db.in(ws)`
      select * from (
        select x.*, row_number() over (partition by key_id order by created_at desc) as n from (
          select distinct on (v.published_by_key, a.id) v.published_by_key as key_id, a.id, a.title, a.project, v.created_at
          from versions v join artifacts a on a.id = v.artifact_id
          where v.workspace_id = ${ws} and v.published_by_key is not null
          order by v.published_by_key, a.id, v.created_at desc
        ) x
      ) y where n <= 3 order by created_at desc`;
    return keys.map((k: Omit<AgentSummary, "latest">) => ({
      ...k,
      latest: latest
        .filter((l: { key_id: number }) => Number(l.key_id) === Number(k.id))
        .map((l: { id: string; title: string; project: string | null; created_at: Date }) => ({ id: l.id, title: l.title, project: l.project, created_at: l.created_at })),
    }));
  }

  /**
   * A page with its versions, newest first. Versions older than the extension's history limit are left out (the
   * latest always stays); `hidden` counts them.
   */
  async get(ws: WorkspaceId, id: string): Promise<(Artifact & { versions: Version[]; hidden: number }) | null> {
    const [a] = await this.db.in(ws)`
      select a.id, a.kind, a.title, a.summary, a.project, a.tags, a.latest_version, k.label as agent, a.created_at, a.updated_at
      from artifacts a left join api_keys k on k.id = a.created_by_key where a.id = ${id.toLowerCase()} and a.workspace_id = ${ws}`;
    if (!a) return null;
    const all: Version[] = await this.db.in(ws)`
      select v.version, v.entry, v.files, v.total_bytes, v.note, k.label as agent, u.login as user_login, v.created_at
      from versions v left join api_keys k on k.id = v.published_by_key left join users u on u.id = v.published_by_user
      where v.artifact_id = ${a.id} and v.workspace_id = ${ws} order by v.version desc`;
    const cutoff = await this.seam.historyCutoff(ws);
    const versions = cutoff ? all.filter((v, i) => i === 0 || new Date(v.created_at) >= cutoff) : all;
    return { ...a, versions, hidden: all.length - versions.length };
  }

  /** Counts for filter lists. With a project (null: no project), agents and tags are counted inside it. */
  facets(ws: WorkspaceId, scope: { project?: string | null } = {}): Promise<Facets> {
    const scoped = scope.project !== undefined;
    const p = scope.project ?? null;
    return this.cached(ws, `facets:${scoped ? JSON.stringify(p) : "*"}`, async () => {
      const [[{ n }], projects, [{ none }], agents, tags, kinds] = await Promise.all([
        this.db.in(ws)`select count(*)::int as n from artifacts a where a.workspace_id = ${ws} and (${!scoped} or a.project is not distinct from ${p}::text)`,
        this.db.in(ws)`select project as k, count(*)::int as n from artifacts where workspace_id = ${ws} and project is not null group by 1 order by 1`,
        this.db.in(ws)`select count(*)::int as none from artifacts where workspace_id = ${ws} and project is null`,
        this.db.in(ws)`
          select coalesce(k.label, u.login) as k, count(*)::int as n
          from artifacts a left join api_keys k on k.id = a.created_by_key left join users u on u.id = a.created_by_user
          where a.workspace_id = ${ws} and coalesce(k.label, u.login) is not null and (${!scoped} or a.project is not distinct from ${p}::text)
          group by 1 order by 2 desc, 1`,
        this.db.in(ws)`
          select t as k, count(*)::int as n from artifacts a, unnest(a.tags) t
          where a.workspace_id = ${ws} and (${!scoped} or a.project is not distinct from ${p}::text)
          group by 1 order by 2 desc, 1 limit 30`,
        this.db.in(ws)`select kind as k, count(*)::int as n from artifacts a where a.workspace_id = ${ws} and (${!scoped} or a.project is not distinct from ${p}::text) group by 1 order by 1 desc`,
      ]);
      const pairs = (rows: { k: string; n: number }[]) => rows.map((r) => [r.k, r.n] as [string, number]);
      return { total: n, noProject: none, projects: pairs(projects), agents: pairs(agents), tags: pairs(tags), kinds: pairs(kinds) as [Kind, number][] };
    });
  }
}
