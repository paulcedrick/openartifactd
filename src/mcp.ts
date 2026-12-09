// A small, stateless MCP server over Streamable HTTP (JSON responses only, no SSE).
// Any MCP client connects to POST /mcp with `Authorization: Bearer <api key>`.

import type { Artifacts, Actor, FileInfo } from "./artifacts.ts";
import { PublishError } from "./artifacts.ts";
import { fromJson } from "./publish-input.ts";
import { fileKey, type Storage } from "./storage.ts";
import { UPLOAD_TTL_MINUTES, type UploadMeta, type Uploads } from "./uploads.ts";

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

/** Tool definitions. `site` is the instance name, so agents know where their pages go. */
export const tools = (site: string) => [
  {
    name: "publish_artifact",
    description:
      `Publish an HTML page (a plan, report, design option, etc.) to ${site} and get back a link people with access to ${site} can open. ` +
      "Pass `html` for a single self-contained page, or `files` for a page with separate CSS, JS or images (include an index.html). " +
      "To update an artifact you published before, pass its `id`: that adds a new version at the same link.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short name shown in the index. Defaults to the page's <title>." },
        html: { type: "string", description: "Full HTML of a single-page artifact." },
        files: { type: "array", items: fileSchema, description: "Several files instead of `html`." },
        id: { type: "string", description: "Existing artifact id, to publish a new version of it." },
        project: { type: "string", description: "Project it belongs to, usually the repo or product name." },
        tags: { type: "array", items: { type: "string" } },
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
      `The link works once and expires after ${UPLOAD_TTL_MINUTES} minutes.`,
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short name shown in the index. Defaults to the page's <title>." },
        id: { type: "string", description: "Existing artifact id, to publish a new version of it." },
        project: { type: "string", description: "Project it belongs to, usually the repo or product name." },
        tags: { type: "array", items: { type: "string" } },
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
        limit: { type: "number", description: "Default 20, at most 100." },
      },
    },
  },
  {
    name: "get_artifact",
    description: "Details and version history of one artifact.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
];

const TEXT_TYPE = /^(text\/|application\/json|image\/svg\+xml)/;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);

export type McpDeps = {
  artifacts: Artifacts;
  uploads: Uploads;
  storage: Storage;
  appUrl: string;
  siteName: string;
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

  /** Returns the JSON-RPC response body, or null for notifications (HTTP 202). */
  async handle(body: unknown, actor: Actor): Promise<unknown | null> {
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => this.one(m as Rpc, actor)))).filter((r) => r !== null);
      return out.length ? out : null;
    }
    return this.one(body as Rpc, actor);
  }

  private async one(msg: Rpc, actor: Actor): Promise<unknown | null> {
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return { jsonrpc: "2.0", id: msg?.id ?? null, error: { code: -32600, message: "Invalid request" } };
    }
    if (msg.id === undefined) return null; // notification
    const ok = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
    const err = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id, error: { code, message } });

    switch (msg.method) {
      case "initialize": {
        const asked = String(msg.params?.protocolVersion ?? "");
        return ok({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "openartifactd", version: "0.1.0" },
          instructions:
            `Publish HTML pages to ${this.deps.siteName} with publish_artifact and share the returned link. ` +
            "Reuse an artifact's id to publish a new version instead of creating duplicates. " +
            "When the page is already saved as files, use start_upload and curl instead of publish_artifact. " +
            "To change an existing page, read_artifact it to disk, edit, and upload a new version.",
        });
      }
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: tools(this.deps.siteName) });
      case "tools/call":
        return ok(await this.call(String(msg.params?.name ?? ""), (msg.params?.arguments ?? {}) as Record<string, unknown>, actor));
      default:
        return err(-32601, `Method not found: ${msg.method}`);
    }
  }

  private async call(name: string, args: Record<string, unknown>, actor: Actor) {
    const text = (t: string, structured?: unknown, isError = false) => ({
      content: [{ type: "text", text: t }],
      ...(structured ? { structuredContent: structured } : {}),
      ...(isError ? { isError: true } : {}),
    });
    try {
      if (name === "publish_artifact") {
        const r = await this.artifacts.publish(fromJson(args), actor);
        const url = `${this.appUrl}/a/${r.id}`;
        return text(
          `${r.created ? "Published" : `Published version ${r.version} of`} ${url}`,
          { id: r.id, version: r.version, url },
        );
      }
      if (name === "start_upload") return text(...(await this.startUpload(args, actor)));
      if (name === "read_artifact") return await this.read(args, text);
      if (name === "list_artifacts") {
        const rows = await this.artifacts.list({
          q: typeof args.query === "string" ? args.query : undefined,
          sort: args.sort === "relevance" ? "relevance" : undefined,
          project: typeof args.project === "string" ? args.project : undefined,
          tag: typeof args.tag === "string" ? args.tag.toLowerCase() : undefined,
          limit: Math.min(Number(args.limit ?? 20) || 20, 100),
        });
        const items = rows.map((a) => ({
          id: a.id,
          title: a.title,
          project: a.project,
          tags: a.tags,
          version: a.latest_version,
          updated_at: a.updated_at,
          url: `${this.appUrl}/a/${a.id}`,
        }));
        const lines = items.map((a) => `- ${a.title} (id ${a.id}, v${a.version}${a.project ? `, ${a.project}` : ""}): ${a.url}`);
        return text(lines.length ? lines.join("\n") : "No artifacts match.", { artifacts: items });
      }
      if (name === "get_artifact") {
        const a = await this.artifacts.get(String(args.id ?? ""));
        if (!a) return text(`No artifact with id ${args.id}.`, undefined, true);
        const info = {
          id: a.id,
          title: a.title,
          project: a.project,
          tags: a.tags,
          url: `${this.appUrl}/a/${a.id}`,
          versions: a.versions.map((v) => ({ version: v.version, note: v.note, by: v.agent ?? v.user_login, created_at: v.created_at, files: v.files.length })),
        };
        return text(JSON.stringify(info, null, 2), info);
      }
      return text(`Unknown tool: ${name}`, undefined, true);
    } catch (e) {
      if (e instanceof PublishError) return text(e.message, undefined, true);
      throw e;
    }
  }

  private async startUpload(args: Record<string, unknown>, actor: Actor): Promise<[string, unknown]> {
    const id = str(args.id)?.toLowerCase();
    if (id && !(await this.artifacts.get(id))) throw new PublishError(`No artifact with id ${id}. Leave out id to publish a new one.`);
    const meta: UploadMeta = {
      id,
      title: str(args.title),
      project: args.project === undefined ? undefined : (str(args.project) ?? null),
      tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
      note: str(args.note),
    };
    const { token, expiresAt } = await this.deps.uploads.create(actor, meta);
    const url = `${this.appUrl}/u/${token}`;
    const command = `curl -sS --fail-with-body ${url} -F 'file:index.html=@index.html'`;
    const lines = [
      `Upload link, for one upload until ${expiresAt.toISOString().slice(11, 16)} UTC:`,
      url,
      "",
      "Run this from the folder that holds the page. Each `-F 'file:<path in artifact>=@<local file>'` adds one file:",
      command,
      "",
      "Add one -F per extra file, e.g. -F 'file:assets/app.css=@assets/app.css'. The reply is JSON with id, version and url: share the url.",
      id ? `This publishes a new version of ${id}.` : "This creates a new artifact.",
      "If the upload is refused (file type, size), fix it and run the same command again; the link still works.",
    ];
    return [lines.join("\n"), { upload_url: url, expires_at: expiresAt.toISOString(), command, artifact_id: id ?? null }];
  }

  private async read(
    args: Record<string, unknown>,
    text: (t: string, structured?: unknown, isError?: boolean) => unknown,
  ) {
    const a = await this.artifacts.get(String(args.id ?? ""));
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
