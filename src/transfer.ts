// Moving a workspace's pages, docs and decks to another server, or to another workspace on the same one.
//
//   this server                                the browser                              the other server
//   GET /api/export ── one .ndjson.gz file ──> saved, then picked on Import ──> POST /api/import, one request per
//                                              (read, unzipped and split into      version or doc image, so no request
//                                               lines right in the page)           is bigger than one publish
//
// The file is gzipped JSON lines: a header, then each artifact followed by its versions (files inline, base64) and
// its doc images, then an end line that says the file is whole. Every import request carries the artifact's line
// with it, so the server keeps no state between requests: a stopped import is picked up again by importing the same
// file, and what is already there is skipped.
//
// An artifact keeps its id (so /a/<id> links keep working) unless the id is taken on this server; then it gets one
// worked out from the old id and the workspace, the same every time, so importing again finds it. Versions keep their
// numbers, notes and dates; agents keep their names (as revoked keys in the new workspace) and people are matched by
// email among the workspace's members.

import * as Y from "yjs";
import { createHash } from "node:crypto";
import type { Db } from "./db.ts";
import { KINDS, normalizeTags, PATH_RE, typeFor, type Artifacts, type Kind } from "./artifacts.ts";
import { docFileKey, fileKey, type Storage } from "./storage.ts";
import { randomString, sha256 } from "./crypto.ts";
import type { WorkspaceId } from "./workspaces.ts";
import { FRAGMENT } from "./doc-blocks.ts";
import { INDEX, memoryName, NOTEBOOK_LIMIT } from "./memory.ts";
import { frontMatter } from "./markdown.ts";

export const EXPORT_FORMAT = "openartifactd-export";
/** 2 when the file has project memory, which releases before 0.30.0 can't import; else 1, which they can. */
export const EXPORT_VERSION = 2;
export const EXPORT_VERSIONS = [1, 2] as const;

/** Who published something: an agent's name, a person's login and email. */
type Person = { login: string; email: string | null } | null;

export type ExportHeader = {
  type: "header";
  format: typeof EXPORT_FORMAT;
  version: (typeof EXPORT_VERSIONS)[number];
  /** The release that wrote the file. */
  app: string;
  /** The server's address. Doc images point at it, and the import points them at the new server. */
  source: string;
  workspace: { name: string; slug: string };
  exported_at: string;
  artifacts: number;
  versions: number;
  images: number;
  /** Every version's files and every doc image, before base64. */
  bytes: number;
  /** Project memory notebooks, live and forgotten, whose lines follow the artifacts'. */
  notebooks?: number;
};

export type ExportThread = {
  slide: string;
  quote: string | null;
  resolved: boolean;
  resolved_by: string | null;
  created_at: string;
  updated_at: string;
  comments: { author: string; body: string; created_at: string }[];
};

export type ExportArtifact = {
  type: "artifact";
  id: string;
  kind: Kind;
  title: string;
  summary: string;
  /** The text search reads, as the server had it. */
  body: string;
  project: string | null;
  tags: string[];
  latest_version: number;
  created_at: string;
  updated_at: string;
  agent: string | null;
  user: Person;
  /** A doc's live document (a Yjs update, base64), comments included. */
  doc: { state: string; rev: number } | null;
  /** A deck's slide comments. */
  threads: ExportThread[];
  /** The version numbers whose lines follow, oldest first. */
  versions: number[];
  /** The doc image names whose lines follow. */
  images: string[];
};

export type ExportVersion = {
  type: "version";
  artifact: string;
  version: number;
  entry: string;
  note: string | null;
  created_at: string;
  agent: string | null;
  user: Person;
  files: { path: string; data: string }[];
};

export type ExportImage = { type: "image"; artifact: string; name: string; created_at: string; data: string };

/** One project memory notebook (src/memory.ts) with its changes, oldest first. */
export type ExportNotebook = {
  type: "memory";
  project: string;
  name: string;
  text: string;
  version: string;
  created_at: string;
  updated_at: string;
  by: string | null;
  forgotten: { at: string; reason: string | null; by: string | null; index_line: string | null } | null;
  changes: { kind: string; text: string | null; reason: string | null; by: string | null; created_at: string }[];
};

export type ExportEnd = {
  type: "end";
  artifacts: number;
  versions: number;
  images: number;
  notebooks?: number;
  /** Files the server lists but couldn't read from storage. They are left out. */
  missing: string[];
};

export type ExportLine = ExportHeader | ExportArtifact | ExportVersion | ExportImage | ExportNotebook | ExportEnd;

/** What the import was given for one request: an item, with its artifact's line and the file's source server. */
export type ImportItem = { source: string; artifact: ExportArtifact; item: ExportVersion | ExportImage };
export type ImportResult = { id: string; status: "added" | "already"; renamed: boolean };

export class TransferError extends Error {
  override name = "TransferError";
  constructor(message: string, readonly status: 400 | 404 | 409 | 413 = 400) {
    super(message);
  }
}

const b64 = (data: Uint8Array) => Buffer.from(data).toString("base64");
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const docOf = (d: { state: Uint8Array; rev: number } | null) => (d ? { state: b64(d.state), rev: d.rev } : null);
const iso = (d: Date | string) => new Date(d).toISOString();
const enc = new TextEncoder();

/** The id an artifact gets when its own is taken here: from the old id, the workspace and a counter. */
export function derivedId(id: string, ws: WorkspaceId, n: number): string {
  const h = createHash("sha256").update(`${id}/${ws}/${n}`).digest();
  const A = "abcdefghijklmnopqrstuvwxyz";
  const B = "abcdefghijklmnopqrstuvwxyz0123456789";
  return A[h[0]! % 26]! + Array.from(h.subarray(1, 8), (b) => B[b % 36]).join("");
}

export class Transfer {
  constructor(
    private db: Db,
    private storage: Storage,
    private artifacts: Artifacts,
    private opts: { appUrl: string; version: string; maxBytes: number },
    /** A doc open on this server right now, which may have changes its saved state doesn't have yet. */
    private live: (id: string) => { state: Uint8Array; rev: number } | null = () => null,
  ) {}

  // ----- export -----

  /** The workspace as export lines, artifact by artifact, oldest first. Files are read as each line is asked for. */
  async *lines(ws: WorkspaceId, workspace: { name: string; slug: string }): AsyncGenerator<ExportLine> {
    const [totals] = await this.db.in(ws)`
      select (select count(*)::int from artifacts where workspace_id = ${ws}) as artifacts,
             (select count(*)::int from versions where workspace_id = ${ws}) as versions,
             (select coalesce(sum(total_bytes), 0)::float8 from versions where workspace_id = ${ws}) as version_bytes,
             (select count(*)::int from doc_files where workspace_id = ${ws}) as images,
             (select coalesce(sum(size), 0)::float8 from doc_files where workspace_id = ${ws}) as image_bytes,
             (select count(*)::int from memory_notebooks where workspace_id = ${ws}) as notebooks`;
    yield {
      type: "header",
      format: EXPORT_FORMAT,
      version: totals.notebooks ? EXPORT_VERSION : 1,
      app: this.opts.version,
      source: this.opts.appUrl,
      workspace,
      exported_at: new Date().toISOString(),
      artifacts: totals.artifacts,
      versions: totals.versions,
      images: totals.images,
      bytes: Number(totals.version_bytes) + Number(totals.image_bytes),
      ...(totals.notebooks ? { notebooks: totals.notebooks } : {}),
    };
    const ids: { id: string }[] = await this.db.in(ws)`select id from artifacts where workspace_id = ${ws} order by created_at, id`;
    const end: ExportEnd = { type: "end", artifacts: 0, versions: 0, images: 0, missing: [] };
    for (const { id } of ids) {
      const [a] = await this.db.in(ws)`
        select a.id, a.kind, a.title, a.summary, a.body, a.project, a.tags, a.latest_version, a.created_at, a.updated_at,
               k.label as agent, u.login as user_login, u.email as user_email, d.state as doc_state, d.rev as doc_rev
        from artifacts a
        left join api_keys k on k.id = a.created_by_key
        left join users u on u.id = a.created_by_user
        left join doc_states d on d.artifact_id = a.id and d.workspace_id = a.workspace_id
        where a.id = ${id} and a.workspace_id = ${ws}`;
      // Deleted while the export ran.
      if (!a) continue;
      const versions: { version: number; entry: string; files: { path: string }[]; note: string | null; created_at: Date; agent: string | null; user_login: string | null; user_email: string | null }[] =
        await this.db.in(ws)`
          select v.version, v.entry, v.files, v.note, v.created_at, k.label as agent, u.login as user_login, u.email as user_email
          from versions v left join api_keys k on k.id = v.published_by_key left join users u on u.id = v.published_by_user
          where v.artifact_id = ${id} and v.workspace_id = ${ws} order by v.version`;
      const images: { name: string; created_at: Date }[] = await this.db.in(ws)`
        select name, created_at from doc_files where artifact_id = ${id} and workspace_id = ${ws} order by created_at, name`;
      const threads = await this.threads(ws, id);
      yield {
        type: "artifact",
        id: a.id,
        kind: a.kind,
        title: a.title,
        summary: a.summary,
        body: a.body ?? "",
        project: a.project,
        tags: a.tags,
        latest_version: a.latest_version,
        created_at: iso(a.created_at),
        updated_at: iso(a.updated_at),
        agent: a.agent,
        user: a.user_login ? { login: a.user_login, email: a.user_email } : null,
        doc: docOf(this.live(a.id) ?? (a.doc_state ? { state: new Uint8Array(a.doc_state), rev: Number(a.doc_rev) } : null)),
        threads,
        versions: versions.map((v) => v.version),
        images: images.map((i) => i.name),
      };
      end.artifacts++;
      for (const v of versions) {
        const files: { path: string; data: string }[] = [];
        for (const f of v.files) {
          const data = await this.storage.get(fileKey(id, v.version, f.path));
          if (data) files.push({ path: f.path, data: b64(data) });
          else end.missing.push(`${id} v${v.version} ${f.path}`);
        }
        yield {
          type: "version",
          artifact: id,
          version: v.version,
          entry: v.entry,
          note: v.note,
          created_at: iso(v.created_at),
          agent: v.agent,
          user: v.user_login ? { login: v.user_login, email: v.user_email } : null,
          files,
        };
        end.versions++;
      }
      for (const i of images) {
        const data = await this.storage.get(docFileKey(id, i.name));
        if (!data) {
          end.missing.push(`${id} image ${i.name}`);
          continue;
        }
        yield { type: "image", artifact: id, name: i.name, created_at: iso(i.created_at), data: b64(data) };
        end.images++;
      }
    }
    for await (const n of this.notebooks(ws)) {
      yield n;
      end.notebooks = (end.notebooks ?? 0) + 1;
    }
    yield end;
  }

  /** The workspace's memory notebooks, forgotten ones too (they can still be restored), with their changes. */
  private async *notebooks(ws: WorkspaceId): AsyncGenerator<ExportNotebook> {
    const rows: { id: string; project: string; name: string; text: string; version: string; created_at: Date; updated_at: Date; by: string | null; forgotten_at: Date | null; forgotten_reason: string | null; forgotten_by: string | null; index_line: string | null }[] =
      await this.db.in(ws)`
        select n.id, n.project, n.name, n.text, n.version, n.created_at, n.updated_at, coalesce(k.label, u.login) as by,
               n.forgotten_at, n.forgotten_reason, coalesce(fk.label, fu.login) as forgotten_by, n.index_line
        from memory_notebooks n
        left join api_keys k on k.id = n.updated_by_key left join users u on u.id = n.updated_by_user
        left join api_keys fk on fk.id = n.forgotten_by_key left join users fu on fu.id = n.forgotten_by_user
        where n.workspace_id = ${ws} order by n.created_at, n.id`;
    for (const n of rows) {
      const changes: { kind: string; text: string | null; reason: string | null; by: string | null; created_at: Date }[] = await this.db.in(ws)`
        select c.kind, c.text, c.reason, coalesce(k.label, u.login) as by, c.created_at
        from memory_changes c left join api_keys k on k.id = c.by_key left join users u on u.id = c.by_user
        where c.notebook_id = ${n.id} and c.workspace_id = ${ws} order by c.created_at, c.id`;
      yield {
        type: "memory",
        project: n.project,
        name: n.name,
        text: n.text,
        version: n.version,
        created_at: iso(n.created_at),
        updated_at: iso(n.updated_at),
        by: n.by,
        forgotten: n.forgotten_at ? { at: iso(n.forgotten_at), reason: n.forgotten_reason, by: n.forgotten_by, index_line: n.index_line } : null,
        changes: changes.map((c) => ({ kind: c.kind, text: c.text, reason: c.reason, by: c.by, created_at: iso(c.created_at) })),
      };
    }
  }

  /**
   * Adds one memory notebook from an export, with its changes. A notebook already here (same project, name and
   * creation time) is skipped, so importing the file again adds nothing twice. Agents and people are matched as for
   * versions.
   */
  async importNotebook(ws: WorkspaceId, input: unknown, importer: { userId: number }): Promise<{ name: string; project: string; status: "added" | "already" }> {
    const n = checkNotebook((input as { memory?: unknown } | null)?.memory);
    const [had] = await this.db.in(ws)`
      select 1 from memory_notebooks where workspace_id = ${ws} and lower(project) = lower(${n.project}) and name = ${n.name} and created_at = ${n.created_at}`;
    if (had) return { name: n.name, project: n.project, status: "already" };
    const size = n.changes.reduce((s, c) => s + (c.text ? enc.encode(c.text).byteLength : 0), enc.encode(n.text).byteLength);
    await this.artifacts.seam.check(ws, { kind: "storage.add", bytes: size });
    // Who: an agent by name (a revoked key that carries it) or a member by login; the importer when neither matches.
    const who = async (label: string | null): Promise<{ key: number | null; user: number | null }> => {
      if (!label) return { key: null, user: null };
      const user = await this.person(ws, { login: label, email: null });
      return user ? { key: null, user } : { key: await this.agent(ws, label, importer.userId), user: null };
    };
    const by = await who(n.by);
    const forgottenBy = n.forgotten ? await who(n.forgotten.by) : { key: null, user: null };
    const changeBy = await Promise.all(n.changes.map((c) => who(c.by)));
    const status = await this.db.in(ws).begin(async (tx) => {
      // A live notebook of that name is already here (written since): keep it, and bring this one in forgotten.
      const [live] = n.forgotten ? [] : await tx`select 1 from memory_notebooks where workspace_id = ${ws} and lower(project) = lower(${n.project}) and name = ${n.name} and forgotten_at is null`;
      const forgotten = n.forgotten ?? (live ? { at: new Date().toISOString(), reason: "Imported beside a notebook of the same name", by: null, index_line: null } : null);
      const [row] = await tx`
        insert into memory_notebooks (workspace_id, project, name, title, description, text, version, created_at, updated_at, updated_by_key, updated_by_user,
                                      forgotten_at, forgotten_reason, forgotten_by_key, forgotten_by_user, index_line)
        values (${ws}, ${n.project}, ${n.name}, ${n.title}, ${n.description}, ${n.text}, ${n.version}, ${n.created_at}, ${n.updated_at}, ${by.key}, ${by.user},
                ${forgotten?.at ?? null}, ${forgotten?.reason ?? null}, ${forgottenBy.key}, ${forgottenBy.user}, ${forgotten?.index_line ?? null})
        returning id`;
      for (const [i, c] of n.changes.entries()) {
        await tx`insert into memory_changes (workspace_id, notebook_id, kind, text, reason, by_key, by_user, created_at)
                 values (${ws}, ${row.id}, ${c.kind}, ${c.text}, ${c.reason}, ${changeBy[i]!.key}, ${changeBy[i]!.user}, ${c.created_at})`;
      }
      return "added" as const;
    });
    this.artifacts.seam.emit({ type: "usage.changed", ws });
    return { name: n.name, project: n.project, status };
  }

  private async threads(ws: WorkspaceId, id: string): Promise<ExportThread[]> {
    const rows: { id: string; slide: string; quote: string | null; resolved: boolean; resolved_by: string | null; created_at: Date; updated_at: Date }[] = await this.db.in(ws)`
      select id, slide, quote, resolved, resolved_by, created_at, updated_at from deck_threads where artifact_id = ${id} and workspace_id = ${ws} order by created_at, id`;
    if (!rows.length) return [];
    const comments: { thread_id: string; author: string; body: string; created_at: Date }[] = await this.db.in(ws)`
      select c.thread_id, c.author, c.body, c.created_at from deck_comments c join deck_threads t on t.id = c.thread_id
      where t.artifact_id = ${id} and t.workspace_id = ${ws} and c.workspace_id = ${ws} order by c.created_at, c.id`;
    return rows.map((t) => ({
      slide: t.slide,
      quote: t.quote,
      resolved: t.resolved,
      resolved_by: t.resolved_by,
      created_at: iso(t.created_at),
      updated_at: iso(t.updated_at),
      comments: comments.filter((c) => c.thread_id === t.id).map((c) => ({ author: c.author, body: c.body, created_at: iso(c.created_at) })),
    }));
  }

  /** The export as a gzipped download. */
  stream(ws: WorkspaceId, workspace: { name: string; slug: string }): ReadableStream<Uint8Array> {
    const it = this.lines(ws, workspace);
    return new ReadableStream<Uint8Array>({
      async pull(c) {
        try {
          const n = await it.next();
          if (n.done) c.close();
          else c.enqueue(enc.encode(JSON.stringify(n.value) + "\n"));
        } catch (e) {
          // The file then has no end line, and the import says it is cut short.
          console.error("Export failed:", e);
          c.error(e);
        }
      },
      async cancel() {
        await it.return(undefined);
      },
    }).pipeThrough(new CompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  }

  // ----- import -----

  /** Adds one version or doc image from an export to the workspace, with its artifact when it isn't here yet. */
  async import(ws: WorkspaceId, input: unknown, importer: { userId: number }): Promise<ImportResult> {
    const { source, artifact: a, item } = checkItem(input);
    const found = await this.place(ws, a);
    const id = found.id;
    const renamed = id !== a.id;

    if (item.type === "image") {
      if (!found.here) throw new TransferError(`Import ${a.id}'s versions before its images.`, 409);
      const [had] = await this.db.in(ws)`select 1 from doc_files where artifact_id = ${id} and workspace_id = ${ws} and name = ${item.name}`;
      if (had) return { id, status: "already", renamed };
      const data = unb64(item.data);
      await this.artifacts.seam.check(ws, { kind: "storage.add", bytes: data.byteLength });
      await this.storage.put(docFileKey(id, item.name), data, typeFor(item.name)!);
      await this.db.in(ws)`insert into doc_files (workspace_id, artifact_id, name, size, created_at)
                           values (${ws}, ${id}, ${item.name}, ${data.byteLength}, ${item.created_at}) on conflict do nothing`;
      this.artifacts.seam.emit({ type: "usage.changed", ws });
      return { id, status: "added", renamed };
    }

    if (found.here) {
      const [had] = await this.db.in(ws)`select 1 from versions where artifact_id = ${id} and workspace_id = ${ws} and version = ${item.version}`;
      if (had) return { id, status: "already", renamed };
    }
    // Doc images are addressed by the server and the doc's id: point them at this server and this id.
    const from = `${source}/docs/${a.id}/files/`;
    const to = `${this.opts.appUrl}/docs/${id}/files/`;
    const files = item.files.map((f) => {
      let data = unb64(f.data);
      if (a.kind === "doc" && from !== to && /\.(md|json)$/.test(f.path)) data = enc.encode(new TextDecoder().decode(data).replaceAll(from, to));
      return { path: f.path, data, type: typeFor(f.path)! };
    });
    const total = files.reduce((n, f) => n + f.data.byteLength, 0);
    if (total > this.opts.maxBytes) {
      throw new TransferError(`${a.title} v${item.version} is ${(total / 1048576).toFixed(1)} MB, over this server's ${this.opts.maxBytes / 1048576} MB limit for one version.`, 413);
    }
    await this.artifacts.seam.check(ws, { kind: "storage.add", bytes: total });
    for (const f of files) await this.storage.put(fileKey(id, item.version, f.path), f.data, f.type);

    const [publishedByKey, publishedByUser, createdByKey, createdByUser] = [
      await this.agent(ws, item.agent, importer.userId),
      await this.person(ws, item.user),
      found.here ? null : await this.agent(ws, a.agent, importer.userId),
      found.here ? null : await this.person(ws, a.user),
    ];
    await this.db.in(ws).begin(async (tx) => {
      if (!found.here) {
        await tx`insert into artifacts (workspace_id, id, kind, title, summary, body, body_version, project, tags, latest_version,
                                         created_by_key, created_by_user, created_at, updated_at, files_counted)
                 values (${ws}, ${id}, ${a.kind}, ${a.title}, ${a.summary}, ${a.body}, ${a.latest_version}, ${a.project}, ${tx.array(a.tags, "text")},
                         ${item.version}, ${createdByKey}, ${createdByUser}, ${a.created_at}, ${a.updated_at}, true)`;
        if (a.kind === "doc" && a.doc) {
          const state = from === to ? unb64(a.doc.state) : pointImages(unb64(a.doc.state), from, to);
          await tx`insert into doc_states (workspace_id, artifact_id, state, rev) values (${ws}, ${id}, ${state}, ${a.doc.rev})`;
        }
        for (const t of a.threads) {
          const thread = randomString(16);
          await tx`insert into deck_threads (id, workspace_id, artifact_id, slide, quote, resolved, resolved_by, created_at, updated_at)
                   values (${thread}, ${ws}, ${id}, ${t.slide}, ${t.quote}, ${t.resolved}, ${t.resolved_by}, ${t.created_at}, ${t.updated_at})`;
          for (const c of t.comments) {
            await tx`insert into deck_comments (id, workspace_id, thread_id, author, body, created_at)
                     values (${randomString(16)}, ${ws}, ${thread}, ${c.author}, ${c.body}, ${c.created_at})`;
          }
        }
      }
      await tx`insert into versions (workspace_id, artifact_id, version, entry, files, total_bytes, note, published_by_key, published_by_user, created_at)
               values (${ws}, ${id}, ${item.version}, ${item.entry}, ${files.map((f) => ({ path: f.path, size: f.data.byteLength, type: f.type }))}, ${total},
                       ${item.note}, ${publishedByKey}, ${publishedByUser}, ${item.created_at})`;
      await tx`update artifacts set latest_version = greatest(latest_version, ${item.version}) where id = ${id} and workspace_id = ${ws}`;
    });
    this.artifacts.clearCache(ws);
    this.artifacts.seam.emit({ type: "usage.changed", ws });
    return { id, status: "added", renamed };
  }

  /**
   * Where the artifact goes: its own id when that is free, or already holds this artifact in this workspace (the
   * same kind, made at the same moment); else the first derived id that is.
   */
  private async place(ws: WorkspaceId, a: ExportArtifact): Promise<{ id: string; here: boolean }> {
    const made = Date.parse(a.created_at);
    for (let n = 0; n < 20; n++) {
      const id = n === 0 ? a.id : derivedId(a.id, ws, n);
      // any-workspace: whether the id is taken anywhere on the server, since ids are server-wide. Only says yes or no.
      const [row] = await this.db.any`select workspace_id, kind, created_at from artifacts where id = ${id}`;
      if (!row) return { id, here: false };
      if (Number(row.workspace_id) === ws && row.kind === a.kind && new Date(row.created_at).getTime() === made) return { id, here: true };
    }
    throw new TransferError(`No free id for ${a.id}.`, 409);
  }

  /** The agent's key in this workspace, by name: its own if it has one, else a revoked one that only carries the name. */
  private async agent(ws: WorkspaceId, label: string | null, importer: number): Promise<number | null> {
    if (!label) return null;
    const [k] = await this.db.in(ws)`select id from api_keys where workspace_id = ${ws} and label = ${label}`;
    if (k) return Number(k.id);
    const [made] = await this.db.in(ws)`
      insert into api_keys (workspace_id, label, key_hash, prefix, created_by, revoked_at)
      values (${ws}, ${label}, ${sha256(`imported-${randomString(40)}`)}, 'imported', ${importer}, now())
      on conflict (workspace_id, label) do update set label = excluded.label
      returning id`;
    return Number(made.id);
  }

  /** A member of this workspace with the same email, or else the same login. */
  private async person(ws: WorkspaceId, p: Person): Promise<number | null> {
    if (!p) return null;
    const [u] = await this.db.in(ws)`
      select u.id from memberships m join users u on u.id = m.user_id
      where m.workspace_id = ${ws} and m.removed_at is null
        and ((${p.email}::text is not null and lower(u.email) = lower(${p.email})) or u.login = ${p.login})
      order by (lower(u.email) = lower(${p.email ?? ""})) desc limit 1`;
    return u ? Number(u.id) : null;
  }
}

/** Points a doc's images at the new server: every attribute in the document that starts with the old address. */
export function pointImages(state: Uint8Array, from: string, to: string): Uint8Array {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const visit = (node: Y.XmlFragment | Y.XmlElement) => {
    if (node instanceof Y.XmlElement) {
      for (const [k, v] of Object.entries(node.getAttributes())) if (typeof v === "string" && v.includes(from)) node.setAttribute(k, v.replaceAll(from, to));
    }
    for (const child of node.toArray()) if (child instanceof Y.XmlElement) visit(child);
  };
  doc.transact(() => visit(doc.getXmlFragment(FRAGMENT)));
  const out = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return out;
}

// ----- checking what the browser sends -----

const str = (v: unknown, name: string, max: number, opts: { nullable?: boolean } = {}): string => {
  if (v === null && opts.nullable) return null as unknown as string;
  if (typeof v !== "string" || v.length > max) throw new TransferError(`Bad ${name} in the export.`);
  return v;
};
const date = (v: unknown, name: string): string => {
  if (typeof v !== "string" || Number.isNaN(Date.parse(v))) throw new TransferError(`Bad ${name} in the export.`);
  return new Date(v).toISOString();
};
const num = (v: unknown, name: string): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 1_000_000) throw new TransferError(`Bad ${name} in the export.`);
  return v;
};
const person = (v: unknown): Person => {
  if (v === null || v === undefined) return null;
  const p = v as { login?: unknown; email?: unknown };
  return { login: str(p.login, "person", 200), email: str(p.email ?? null, "email", 320, { nullable: true }) };
};
const ID_RE = /^[a-z][a-z0-9]{0,62}$/;
const IMAGE_RE = /^[A-Za-z0-9]{20}\.(png|jpg|gif|webp)$/;

/** The request's item, checked field by field: only what the server would have written itself gets through. */
export function checkItem(input: unknown): ImportItem {
  const i = (input ?? {}) as { source?: unknown; artifact?: Record<string, unknown>; item?: Record<string, unknown> };
  const source = str(i.source, "source", 300).replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+$/.test(source)) throw new TransferError("Bad source in the export.");
  const r = i.artifact ?? {};
  if (r.type !== "artifact") throw new TransferError("Not an export file's artifact line.");
  const id = str(r.id, "id", 63);
  if (!ID_RE.test(id)) throw new TransferError("Bad id in the export.");
  if (!KINDS.includes(r.kind as Kind)) throw new TransferError("Bad kind in the export.");
  const title = str(r.title, "title", 200).trim();
  if (!title) throw new TransferError("Bad title in the export.");
  const doc = r.doc as { state?: unknown; rev?: unknown } | null | undefined;
  const artifact: ExportArtifact = {
    type: "artifact",
    id,
    kind: r.kind as Kind,
    title,
    summary: str(r.summary ?? "", "summary", 1000),
    body: str(r.body ?? "", "body", 100_000),
    project: (str(r.project ?? null, "project", 200, { nullable: true }) as string | null)?.trim() || null,
    tags: normalizeTags(Array.isArray(r.tags) ? r.tags.map((t) => str(t, "tag", 100)) : []),
    latest_version: num(r.latest_version, "latest version"),
    created_at: date(r.created_at, "date"),
    updated_at: date(r.updated_at, "date"),
    agent: str(r.agent ?? null, "agent", 100, { nullable: true }),
    user: person(r.user),
    doc: doc ? { state: str(doc.state, "doc", 20_000_000), rev: typeof doc.rev === "number" && doc.rev >= 0 ? Math.floor(doc.rev) : 0 } : null,
    threads: (Array.isArray(r.threads) ? r.threads : []).slice(0, 1000).map((t: Record<string, unknown>) => ({
      slide: str(t.slide, "slide", 100),
      quote: str(t.quote ?? null, "quote", 2000, { nullable: true }),
      resolved: t.resolved === true,
      resolved_by: str(t.resolved_by ?? null, "resolved by", 200, { nullable: true }),
      created_at: date(t.created_at, "date"),
      updated_at: date(t.updated_at, "date"),
      comments: (Array.isArray(t.comments) ? t.comments : []).slice(0, 1000).map((c: Record<string, unknown>) => ({
        author: str(c.author, "author", 200),
        body: str(c.body, "comment", 20_000),
        created_at: date(c.created_at, "date"),
      })),
    })),
    versions: [],
    images: [],
  };
  if (artifact.kind === "doc" && !artifact.doc) throw new TransferError(`The doc ${id} has no document in the export.`);
  const it = i.item ?? {};
  if (it.artifact !== id) throw new TransferError("The item belongs to another artifact.");
  if (it.type === "image") {
    const name = str(it.name, "image name", 40);
    if (artifact.kind !== "doc" || !IMAGE_RE.test(name)) throw new TransferError("Bad image in the export.");
    return { source, artifact, item: { type: "image", artifact: id, name, created_at: date(it.created_at, "date"), data: str(it.data, "image", 100_000_000) } };
  }
  if (it.type !== "version") throw new TransferError("Not an export file's version or image line.");
  const files = Array.isArray(it.files) ? (it.files as Record<string, unknown>[]) : [];
  if (!files.length || files.length > 200) throw new TransferError("A version in the export has no files, or too many.");
  const seen = new Set<string>();
  const checked = files.map((f) => {
    const path = str(f.path, "file path", 200);
    if (!PATH_RE.test(path) || !typeFor(path) || seen.has(path)) throw new TransferError(`Bad file path in the export: ${path}`);
    seen.add(path);
    return { path, data: str(f.data, "file", 100_000_000) };
  });
  const entry = str(it.entry, "entry", 200);
  if (!seen.has(entry)) throw new TransferError(`${id} v${String(it.version)} has no ${entry} in the export.`);
  return {
    source,
    artifact,
    item: {
      type: "version",
      artifact: id,
      version: num(it.version, "version"),
      entry,
      note: str(it.note ?? null, "note", 2000, { nullable: true }),
      created_at: date(it.created_at, "date"),
      agent: str(it.agent ?? null, "agent", 100, { nullable: true }),
      user: person(it.user),
      files: checked,
    },
  };
}

const CHANGE_KINDS = ["create", "write", "edit", "append", "forget", "restore"];

/** A memory line from an export, checked field by field like the artifacts'. */
export function checkNotebook(input: unknown): ExportNotebook & { title: string | null; description: string | null } {
  const r = (input ?? {}) as Record<string, unknown>;
  if (r.type !== "memory") throw new TransferError("Not an export file's memory line.");
  const project = str(r.project, "memory project", 200).trim();
  if (!project) throw new TransferError("Bad memory project in the export.");
  let name: string;
  try {
    name = memoryName(r.name);
  } catch {
    throw new TransferError("Bad memory notebook name in the export.");
  }
  const text = str(r.text, "memory text", NOTEBOOK_LIMIT * 2);
  const fm = frontMatter(text).data;
  const field = (k: string) => fm.find(([key]) => key.toLowerCase() === k)?.[1]?.trim().slice(0, k === "name" ? 200 : 500) || null;
  const f = r.forgotten as Record<string, unknown> | null | undefined;
  return {
    type: "memory",
    project,
    name,
    title: name === INDEX ? null : field("name"),
    description: name === INDEX ? null : field("description"),
    text,
    version: str(r.version, "memory version", 40),
    created_at: date(r.created_at, "date"),
    updated_at: date(r.updated_at, "date"),
    by: str(r.by ?? null, "memory author", 200, { nullable: true }),
    forgotten: f
      ? { at: date(f.at, "date"), reason: str(f.reason ?? null, "reason", 1000, { nullable: true }), by: str(f.by ?? null, "author", 200, { nullable: true }), index_line: str(f.index_line ?? null, "index line", 4000, { nullable: true }) }
      : null,
    changes: (Array.isArray(r.changes) ? r.changes : []).slice(0, 5000).map((c: Record<string, unknown>) => {
      if (!CHANGE_KINDS.includes(c.kind as string)) throw new TransferError("Bad memory change in the export.");
      return {
        kind: c.kind as string,
        text: str(c.text ?? null, "memory change", NOTEBOOK_LIMIT * 2, { nullable: true }),
        reason: str(c.reason ?? null, "reason", 1000, { nullable: true }),
        by: str(c.by ?? null, "author", 200, { nullable: true }),
        created_at: date(c.created_at, "date"),
      };
    }),
  };
}

/** By name, like PublishError: the UI bundle has its own copy of the class. */
export const isTransferError = (e: unknown): e is TransferError => e instanceof Error && e.name === "TransferError";
