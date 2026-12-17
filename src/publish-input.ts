import { PublishError, type PublishInput, type UploadFile } from "./artifacts.ts";

const enc = new TextEncoder();

type JsonFile = { path?: unknown; content?: unknown; encoding?: unknown };

function tagsFrom(v: unknown): string[] | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (Array.isArray(v)) return v.map(String);
  return String(v).split(",");
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** `kind`: page, deck or markdown; anything else is refused rather than quietly published as a page. */
function kindOf(v: unknown): PublishInput["kind"] {
  if (v === undefined || v === null || v === "") return undefined;
  if (v === "page" || v === "deck" || v === "markdown") return v;
  throw new PublishError("kind is page, deck or markdown. Make a doc with create_doc.");
}

/**
 * Shared by the JSON API and the MCP tool: `html` for a single page, `markdown` for a single .md file (stored as
 * index.md, a markdown artifact), or `files` for several.
 */
export function fromJson(body: Record<string, unknown>): PublishInput {
  const files: UploadFile[] = [];
  if (typeof body.html === "string" && typeof body.markdown === "string") throw new PublishError("Send `html` or `markdown`, not both.");
  if (typeof body.html === "string") files.push({ path: "index.html", data: enc.encode(body.html) });
  if (typeof body.markdown === "string") files.push({ path: "index.md", data: enc.encode(body.markdown) });
  if (body.files !== undefined) {
    if (!Array.isArray(body.files)) throw new PublishError("`files` must be a list of {path, content}.");
    for (const f of body.files as JsonFile[]) {
      if (typeof f?.path !== "string" || typeof f?.content !== "string") {
        throw new PublishError("Each file needs a `path` and a string `content`.");
      }
      const data = f.encoding === "base64" ? new Uint8Array(Buffer.from(f.content, "base64")) : enc.encode(f.content);
      files.push({ path: f.path, data });
    }
  }
  return {
    id: str(body.id),
    kind: kindOf(body.kind),
    title: str(body.title),
    project: body.project === undefined ? undefined : (str(body.project) ?? null),
    tags: tagsFrom(body.tags),
    note: str(body.note) ?? null,
    files,
  };
}

/**
 * Multipart: text fields `title`, `project`, `tags` (comma-separated), `note`, and files.
 * A file sent as `file` keeps its filename; one sent as `file:assets/app.css` is stored at that path.
 */
export async function fromForm(form: FormData): Promise<PublishInput> {
  const files: UploadFile[] = [];
  for (const [name, value] of form.entries() as Iterable<[string, string | File]>) {
    if (typeof value === "string") continue;
    const path = name.startsWith("file:") ? name.slice(5) : value.name;
    files.push({ path, data: new Uint8Array(await value.arrayBuffer()) });
  }
  const field = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : undefined;
  };
  return {
    kind: kindOf(field("kind")),
    title: field("title"),
    project: form.has("project") ? (field("project") ?? null) : undefined,
    tags: tagsFrom(field("tags")),
    note: field("note") ?? null,
    files,
  };
}
