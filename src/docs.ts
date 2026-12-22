// Docs: artifacts that people and agents edit together, live.
//
// A doc's source of truth is a Yjs document (doc_states.state). People edit it in the browser over a WebSocket that
// speaks the standard Yjs sync protocol; agents edit it with block edits (doc-blocks.ts). History works as for pages:
// a version is an immutable snapshot, stored as doc.json (the blocks) and index.md, with a note and who made it.
// Agents make a version with every edit. People's typing collects until someone presses Save version, or until the
// doc has been quiet for a while (AUTO_VERSION_MS).

import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import type { ServerWebSocket } from "bun";
import type { Actor, Artifacts } from "./artifacts.ts";
import { normalizeTags, PublishError } from "./artifacts.ts";
import { newArtifactId } from "./crypto.ts";
import { isLimitError } from "./extension.ts";
import type { Db } from "./db.ts";
import { fileKey, type Storage } from "./storage.ts";
import { asWorkspace, type WorkspaceId } from "./workspaces.ts";
import {
  applyOps,
  blockEditor,
  blockHash,
  blocksToMarkdown,
  DocEditError,
  docFromBlocks,
  docSummary,
  docText,
  docTitle,
  leadTitle,
  liveTitle,
  markdownToBlocks,
  readBlocks,
  restoreBlocks,
  walk,
  type Block,
  type Op,
} from "./doc-blocks.ts";
import { addThread, listThreads, reply, resolve, type ThreadView } from "./doc-comments.ts";

/** Saved this long after the last change. */
const SAVE_MS = 1000;
/** People's unsaved edits become a version after the doc has been quiet this long. */
export const AUTO_VERSION_MS = 10 * 60_000;
/** A doc nobody has open is dropped from memory after this long. */
const UNLOAD_MS = 60_000;
/** Most a doc can hold, as a Yjs update. */
const MAX_STATE_BYTES = 8 * 1024 * 1024;

const SYNC = 0;
const AWARENESS = 1;

/** Who is on the other end of a socket. */
export type SocketData = { kind: "doc"; ws: WorkspaceId; id: string; userId: number; login: string; canEdit: boolean };
type Socket = ServerWebSocket<SocketData>;

type Room = {
  ws: WorkspaceId;
  id: string;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  /** Open sockets, and the awareness client ids each one announced. */
  conns: Map<Socket, Set<number>>;
  rev: number;
  /** First change not yet in a version, and who made the changes since. */
  dirtySince: Date | null;
  dirtyUsers: Set<number>;
  lastChange: number;
  saveTimer?: ReturnType<typeof setTimeout>;
  unloadTimer?: ReturnType<typeof setTimeout>;
  /** Resolves when the last save is written. */
  saving: Promise<void>;
  /** The title last written, from the doc's first heading. */
  title?: string;
  /**
   * The doc's row as this copy last read or wrote it (its Postgres row version). A different one means another copy of
   * the server saved the doc since: during a rolling update, or on platforms that run several copies.
   */
  seen: string;
};

/** Marks changes that came from the database, saved there by another copy of the server. */
const STORED = Symbol("stored");

type StoredRow = { seen: string; state: Uint8Array | null; dirty_since: Date | null; dirty_users: (number | string)[] };

export type DocBlockView = { id: string; type: string; hash: string; markdown: string; depth: number };

export type CreateDocInput = { title?: string; markdown?: string; project?: string | null; tags?: string[]; note?: string | null };

export class Docs {
  private rooms = new Map<string, Promise<Room>>();
  private sweeper?: ReturnType<typeof setInterval>;

  constructor(
    private db: Db,
    private storage: Storage,
    private artifacts: Artifacts,
    private opts: { autoVersionMs?: number; now?: () => number } = {},
  ) {
    artifacts.onRemove = (id) => this.forget(id);
  }

  /** A deleted doc: whoever has it open is disconnected, and nothing of it is saved again. */
  private forget(id: string) {
    const r = this.loaded(id);
    this.rooms.delete(id);
    if (!r) return;
    clearTimeout(r.saveTimer);
    clearTimeout(r.unloadTimer);
    for (const ws of [...r.conns.keys()]) ws.close(4410, "Deleted");
    r.conns.clear();
    r.doc.destroy();
  }

  private now = () => (this.opts.now ?? Date.now)();
  private get autoVersionMs() {
    return this.opts.autoVersionMs ?? AUTO_VERSION_MS;
  }

  /** Starts the background check that turns quiet, unsaved edits into versions. */
  start(everyMs = 60_000) {
    this.sweeper ??= setInterval(() => void this.sweep().catch((e) => console.error("Docs: auto-version failed:", e)), everyMs);
  }

  /** Writes every open doc and stops the timers (on shutdown). */
  async close() {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = undefined;
    for (const p of this.rooms.values()) {
      const r = await p.catch(() => null);
      if (!r) continue;
      clearTimeout(r.saveTimer);
      clearTimeout(r.unloadTimer);
      await r.saving;
      await this.save(r);
      r.doc.destroy();
    }
    this.rooms.clear();
  }

  // ----- creating, reading, editing -----

  async create(ws: WorkspaceId, input: CreateDocInput, actor: Actor): Promise<{ id: string; version: number }> {
    const blocks = await markdownToBlocks(input.markdown ?? "");
    const title = input.title?.trim() || docTitle(blocks) || "Untitled doc";
    const doc = await docFromBlocks(blocks);
    const state = Y.encodeStateAsUpdate(doc);
    doc.destroy();
    const id = newArtifactId();
    const tags = normalizeTags(input.tags);
    await this.db.in(ws).begin(async (tx) => {
      // latest_version 0 until the first snapshot below makes v1.
      // files_counted: its images get rows as they are added (Artifacts.addDocFile).
      await tx`insert into artifacts (workspace_id, id, kind, title, summary, project, tags, latest_version, created_by_key, created_by_user, files_counted)
               values (${ws}, ${id}, 'doc', ${title.slice(0, 200)}, '', ${input.project?.trim() || null}, ${tx.array(tags, "text")}, 0,
                       ${actor.keyId ?? null}, ${actor.userId ?? null}, true)`;
      await tx`insert into doc_states (workspace_id, artifact_id, state) values (${ws}, ${id}, ${state})`;
    });
    let v: { version: number };
    try {
      v = (await this.snapshot(ws, id, actor, input.note?.trim() || null))!;
    } catch (e) {
      // Refused by a storage limit: no doc without a first version.
      if (isLimitError(e)) await this.db.in(ws)`delete from artifacts where id = ${id} and workspace_id = ${ws}`;
      throw e;
    }
    return { id, version: v.version };
  }

  /** The live doc as blocks, each with its id, a hash to guard edits with, and its Markdown. */
  async read(ws: WorkspaceId, id: string): Promise<{ id: string; rev: number; blocks: DocBlockView[]; markdown: string }> {
    const r = await this.open(ws, id);
    const blocks = await readBlocks(r.doc);
    const views: DocBlockView[] = [];
    const visit = async (list: Block[], depth: number) => {
      for (const b of list) {
        views.push({ id: b.id, type: b.type, hash: blockHash(b), markdown: await blocksToMarkdown([{ ...b, children: [] }]), depth });
        await visit(b.children ?? [], depth + 1);
      }
    };
    await visit(blocks, 0);
    this.idle(r);
    return { id: r.id, rev: r.rev, blocks: views, markdown: await blocksToMarkdown(blocks) };
  }

  /** An agent's edits: applied to the live doc (people with it open see them arrive), then saved as a version. */
  async edit(ws: WorkspaceId, id: string, ops: Op[], actor: Actor, note?: string | null): Promise<{ version: number; rev: number }> {
    const r = await this.open(ws, id);
    try {
      await applyOps(r.doc, ops, "agent");
    } finally {
      this.idle(r);
    }
    await this.save(r);
    const v = (await this.snapshot(ws, id, actor, note?.trim() || null))!;
    return { version: v.version, rev: r.rev };
  }

  /** Puts an old version back as the live doc, and saves that as a new version. */
  async restore(ws: WorkspaceId, id: string, version: number, actor: Actor): Promise<{ version: number }> {
    // The doc first: a doc in another workspace doesn't exist here, whatever versions it has.
    const r = await this.open(ws, id);
    // A version hidden by the history limit can't be restored either.
    if (!(await this.artifacts.get(ws, r.id))?.versions.some((v) => v.version === version)) {
      this.idle(r);
      throw new PublishError(`No version ${version} of ${id}.`, 404);
    }
    const raw = await this.storage.get(fileKey(r.id, version, "doc.json"));
    if (!raw) {
      this.idle(r);
      throw new PublishError(`No version ${version} of ${id}.`, 404);
    }
    try {
      await restoreBlocks(r.doc, JSON.parse(new TextDecoder().decode(raw)) as Block[], "restore");
    } finally {
      this.idle(r);
    }
    await this.save(r);
    return (await this.snapshot(ws, r.id, actor, `Restored v${version}`))!;
  }

  // ----- comments -----

  /** Who a comment is from: a person's login, or an agent's key name after "agent:". */
  private async author(actor: Actor): Promise<string> {
    if (actor.keyId) {
      // any-workspace: the key is the one the request was authenticated with, so it is in the doc's workspace.
      const [k] = await this.db.any`select label from api_keys where id = ${actor.keyId}`;
      return `agent:${k?.label ?? "agent"}`;
    }
    const [u] = await this.db`select login from users where id = ${actor.userId ?? 0}`;
    return u?.login ?? "someone";
  }

  async comments(ws: WorkspaceId, id: string, opts: { resolved?: boolean } = {}): Promise<ThreadView[]> {
    const r = await this.open(ws, id);
    this.idle(r);
    return listThreads(r.doc, opts);
  }

  async comment(ws: WorkspaceId, id: string, input: { block: string; quote?: string; markdown: string }, actor: Actor): Promise<{ thread: string }> {
    const body = await this.commentBody(input.markdown);
    const r = await this.open(ws, id);
    try {
      return { thread: addThread(r.doc, String(input.block ?? ""), input.quote || undefined, body, await this.author(actor), "agent") };
    } finally {
      this.idle(r);
    }
  }

  async reply(ws: WorkspaceId, id: string, thread: string, markdown: string, actor: Actor): Promise<void> {
    const body = await this.commentBody(markdown);
    const r = await this.open(ws, id);
    try {
      reply(r.doc, thread, body, await this.author(actor), "agent");
    } finally {
      this.idle(r);
    }
  }

  async resolve(ws: WorkspaceId, id: string, thread: string, resolved: boolean, actor: Actor): Promise<void> {
    const r = await this.open(ws, id);
    try {
      resolve(r.doc, thread, resolved, await this.author(actor), "agent");
    } finally {
      this.idle(r);
    }
  }

  private async commentBody(markdown: unknown): Promise<Block[]> {
    if (typeof markdown !== "string" || !markdown.trim()) throw new DocEditError("Write the comment in `markdown`.");
    return markdownToBlocks(markdown.trim());
  }

  /** Save version: whatever the doc holds now becomes a version. Refused when nothing changed since the last one. */
  async saveVersion(ws: WorkspaceId, id: string, actor: Actor, note?: string | null): Promise<{ version: number } | null> {
    const r = await this.open(ws, id);
    this.idle(r);
    if (!r.dirtySince) return null;
    await this.save(r);
    return this.snapshot(ws, r.id, actor, note?.trim() || null, { unlessSame: true });
  }

  /**
   * Turns quiet, unsaved edits by people into versions, noted "Edits by …". Docs open here are checked in memory; docs
   * nobody has open (edited before a restart) are found in the database.
   */
  async sweep(): Promise<number> {
    let made = 0;
    const cutoff = this.now() - this.autoVersionMs;
    for (const p of [...this.rooms.values()]) {
      const r = await p.catch(() => null);
      if (r?.dirtySince && r.lastChange <= cutoff) {
        await this.save(r);
        if (await this.autoVersion(r.ws, r.id, [...r.dirtyUsers])) made++;
      }
    }
    // The database's clock, which also wrote updated_at: Postgres keeps microseconds, so a state saved in the same
    // millisecond as a JS cutoff would look newer than it, and a clock difference between the two hosts would skew it.
    // any-workspace: the sweep makes versions of every workspace's docs, on purpose.
    const rows = await this.db.any`
      select workspace_id, artifact_id as id, dirty_users from doc_states
      where dirty_since is not null and updated_at <= now() - ${this.autoVersionMs} * interval '1 millisecond'`;
    for (const row of rows as { workspace_id: number; id: string; dirty_users: (number | string)[] }[]) {
      if (this.rooms.has(row.id)) continue;
      if (await this.autoVersion(asWorkspace(row.workspace_id), row.id, row.dirty_users.map(Number))) made++;
    }
    return made;
  }

  private async autoVersion(ws: WorkspaceId, id: string, users: number[]): Promise<boolean> {
    const logins: string[] = users.length
      ? (await this.db`select login from users where id = any(${this.db.array(users, "int8")}::bigint[]) order by login`).map((u: { login: string }) => u.login)
      : [];
    try {
      return !!(await this.snapshot(ws, id, { userId: users[0] }, logins.length ? `Edits by ${logins.join(", ")}` : "Edits", { unlessSame: true }));
    } catch (e) {
      // Over a storage limit: the edits stay in the live doc, unsaved as a version, and are tried again later.
      if (isLimitError(e)) return false;
      throw e;
    }
  }

  /**
   * Writes the doc as it stands as the next version: doc.json and index.md in storage, a versions row, and the
   * artifact's summary and search text.
   */
  private async snapshot(ws: WorkspaceId, id: string, actor: Actor, note: string | null, opts: { unlessSame?: boolean } = {}): Promise<{ version: number } | null> {
    // The live doc when it is open here; else the saved state.
    const live = this.loaded(id);
    let blocks: Block[];
    let rev: number | null = null;
    let seen: string;
    if (live) {
      await blockEditor();
      rev = live.rev;
      seen = live.seen;
      blocks = await readBlocks(live.doc);
    } else {
      const [row] = await this.db.in(ws)`select state, xmin::text as seen from doc_states where artifact_id = ${id} and workspace_id = ${ws}`;
      if (!row) throw new PublishError(`No doc with id ${id}.`, 404);
      seen = row.seen;
      const doc = new Y.Doc();
      Y.applyUpdate(doc, new Uint8Array(row.state));
      blocks = await readBlocks(doc);
      doc.destroy();
    }
    const json = JSON.stringify(blocks);
    // Only comments changed (they aren't part of a version): nothing to keep, and nothing left unsaved.
    if (opts.unlessSame) {
      const [a] = await this.db.in(ws)`select latest_version from artifacts where id = ${id} and workspace_id = ${ws}`;
      const prev = a ? await this.storage.get(fileKey(id, a.latest_version, "doc.json")) : null;
      if (prev && new TextDecoder().decode(prev) === json) {
        await this.clearDirty(ws, id, rev, seen);
        return null;
      }
    }
    const markdown = await blocksToMarkdown(blocks);
    const enc = new TextEncoder();
    const files = [
      { path: "index.md", data: enc.encode(markdown + "\n"), type: "text/markdown; charset=utf-8" },
      { path: "doc.json", data: enc.encode(json), type: "application/json" },
    ];
    const total = files.reduce((n, f) => n + f.data.byteLength, 0);
    const infos = files.map((f) => ({ path: f.path, size: f.data.byteLength, type: f.type }));
    await this.artifacts.seam.check(ws, { kind: "storage.add", bytes: total });

    const out = await this.db.in(ws).begin(async (tx) => {
      const [a] = await tx`select latest_version from artifacts where id = ${id} and workspace_id = ${ws} and kind = 'doc' for update`;
      if (!a) throw new PublishError(`No doc with id ${id}.`, 404);
      const version = a.latest_version + 1;
      // Inside the lock, so two snapshots can't take the same number. Files first: no row points at missing files.
      for (const f of files) await this.storage.put(fileKey(id, version, f.path), f.data, f.type);
      await tx`insert into versions (workspace_id, artifact_id, version, entry, files, total_bytes, note, published_by_key, published_by_user)
               values (${ws}, ${id}, ${version}, 'index.md', ${infos}, ${total}, ${note}, ${actor.keyId ?? null}, ${actor.userId ?? null})`;
      // A doc that starts with a heading is titled by it, so renaming it is editing that line.
      const title = leadTitle(blocks) ?? null;
      await tx`update artifacts set latest_version = ${version}, title = coalesce(${title}, title), summary = ${docSummary(blocks)}, body = ${docText(blocks).slice(0, 100_000)},
                 body_version = ${version}, updated_at = now() where id = ${id} and workspace_id = ${ws}`;
      await this.clearDirty(ws, id, rev, seen, tx);
      this.artifacts.clearCache(ws);
      return { version };
    });
    // Open pages learn of the new version through the server's own presence state, outside the doc's history.
    this.loaded(id)?.awareness.setLocalState({ version: out.version });
    this.artifacts.seam.emit({ type: "usage.changed", ws });
    return out;
  }

  /**
   * Nothing left to put in a version. Changes made while a version was being written stay unsaved, for the next one:
   * those made here (`rev`), and those another copy of the server saved (`seen`, the row the version was made from).
   * `tx`: the transaction of the version being written; without one, a query of its own in the workspace.
   */
  private async clearDirty(ws: WorkspaceId, id: string, rev: number | null, seen: string, tx: (s: TemplateStringsArray, ...v: unknown[]) => PromiseLike<unknown> = this.db.in(ws)) {
    const r = this.loaded(id);
    if (r && r.rev !== rev) return;
    const [row] = (await tx`update doc_states set dirty_since = null, dirty_users = '{}'
                    where artifact_id = ${id} and workspace_id = ${ws} and xmin::text = ${seen} returning xmin::text as seen`) as { seen: string }[];
    if (r && row) {
      r.seen = row.seen;
      r.dirtySince = null;
      r.dirtyUsers.clear();
    }
  }

  // ----- live documents in memory -----

  /** The doc as it is open here right now, changes not yet saved included; null when it isn't open. */
  liveState(id: string): { state: Uint8Array; rev: number } | null {
    const r = this.loaded(id);
    return r ? { state: Y.encodeStateAsUpdate(r.doc), rev: r.rev } : null;
  }

  private loaded(id: string): Room | null {
    const p = this.rooms.get(id) as (Promise<Room> & { value?: Room }) | undefined;
    return p?.value ?? null;
  }

  /** The live doc, with whatever another copy of the server saved since it was loaded. */
  async open(ws: WorkspaceId, id: string): Promise<Room> {
    const r = await this.room(ws, id);
    await this.catchUp(r);
    return r;
  }

  /** The live doc, loaded from the database on first use. A doc in another workspace doesn't exist here. */
  private async room(ws: WorkspaceId, id: string): Promise<Room> {
    id = id.toLowerCase();
    let p = this.rooms.get(id);
    if (!p) {
      p = this.load(id);
      this.rooms.set(id, p);
      p.then((r) => ((p as Promise<Room> & { value?: Room }).value = r)).catch(() => this.rooms.delete(id));
    }
    const r = await p;
    if (r.ws !== ws) {
      this.idle(r);
      throw new PublishError(`No doc with id ${id}.`, 404);
    }
    clearTimeout(r.unloadTimer);
    r.unloadTimer = undefined;
    return r;
  }

  private async load(id: string): Promise<Room> {
    // any-workspace: loads the doc by its server-wide id; open() then checks the workspace it belongs to.
    const [row] = await this.db.any`select workspace_id, state, rev, dirty_since, dirty_users, xmin::text as seen from doc_states where artifact_id = ${id}`;
    if (!row) throw new PublishError(`No doc with id ${id}.`, 404);
    const doc = new Y.Doc({ gc: true });
    Y.applyUpdate(doc, new Uint8Array(row.state));
    const awareness = new awarenessProtocol.Awareness(doc);
    awareness.setLocalState(null);
    const r: Room = {
      ws: asWorkspace(row.workspace_id),
      id,
      doc,
      awareness,
      conns: new Map(),
      rev: Number(row.rev),
      dirtySince: row.dirty_since,
      dirtyUsers: new Set((row.dirty_users as (number | string)[]).map(Number)),
      lastChange: this.now(),
      saving: Promise.resolve(),
      seen: row.seen,
    };
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      r.rev++;
      // From another copy of the server: saved already, with who made it (merge below). People here only need to see it.
      if (origin !== STORED) {
        r.lastChange = this.now();
        r.dirtySince ??= new Date();
      }
      const from = origin as Socket | undefined;
      if (from && typeof from === "object" && "data" in from && from.data?.kind === "doc") r.dirtyUsers.add(from.data.userId);
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, SYNC);
      syncProtocol.writeUpdate(e, update);
      const msg = encoding.toUint8Array(e);
      for (const ws of r.conns.keys()) if (ws !== origin) ws.send(msg);
      if (origin === STORED) return;
      clearTimeout(r.saveTimer);
      r.saveTimer = setTimeout(() => void this.save(r), SAVE_MS);
    });
    awareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      const ids = r.conns.get(origin as Socket);
      if (ids) {
        added.forEach((c) => ids.add(c));
        removed.forEach((c) => ids.delete(c));
      }
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, AWARENESS);
      encoding.writeVarUint8Array(e, awarenessProtocol.encodeAwarenessUpdate(awareness, [...added, ...updated, ...removed]));
      const msg = encoding.toUint8Array(e);
      for (const ws of r.conns.keys()) ws.send(msg);
    });
    return r;
  }

  /** Adds what another copy of the server saved to the doc open here. Yjs merges the two, so neither side is lost. */
  private merge(r: Room, row: StoredRow) {
    if (row.state) Y.applyUpdate(r.doc, new Uint8Array(row.state), STORED);
    // Its edits that aren't in a version yet, and who made them.
    if (row.dirty_since && (!r.dirtySince || row.dirty_since < r.dirtySince)) r.dirtySince = row.dirty_since;
    for (const u of row.dirty_users) r.dirtyUsers.add(Number(u));
  }

  /** Brings an open doc up to date with the database, for when another copy of the server saved it. */
  private catchUp(r: Room): Promise<void> {
    r.saving = r.saving.then(async () => {
      const [row] = (await this.db.in(r.ws)`select xmin::text as seen, state, dirty_since, dirty_users from doc_states
                    where artifact_id = ${r.id} and workspace_id = ${r.ws} and xmin::text <> ${r.seen}`) as StoredRow[];
      if (!row) return;
      this.merge(r, row);
      r.seen = row.seen;
    }).catch((e) => console.error(`Docs: couldn't refresh ${r.id}:`, e));
    return r.saving;
  }

  /**
   * Writes the doc's state, merged with what another copy of the server saved meanwhile. Saves run one after another, so
   * an older state never lands after a newer one; the row lock does the same between copies.
   */
  private save(r: Room): Promise<void> {
    clearTimeout(r.saveTimer);
    r.saving = r.saving.then(async () => {
      r.seen = await this.db.in(r.ws).begin(async (tx) => {
        const [row] = (await tx`select xmin::text as seen, case when xmin::text <> ${r.seen} then state end as state, dirty_since, dirty_users
                      from doc_states where artifact_id = ${r.id} and workspace_id = ${r.ws} for update`) as StoredRow[];
        // Deleted meanwhile: nothing to write to.
        if (!row) return r.seen;
        if (row.seen !== r.seen) this.merge(r, row);
        const [now] = await tx`update doc_states set state = ${Y.encodeStateAsUpdate(r.doc)}, rev = ${r.rev}, dirty_since = ${r.dirtySince},
                        dirty_users = ${this.db.array([...r.dirtyUsers], "int8")}::bigint[], updated_at = now()
                      where artifact_id = ${r.id} and workspace_id = ${r.ws} returning xmin::text as seen`;
        return now.seen as string;
      });
      // Lists show the title people are typing, before it is in a version.
      const title = liveTitle(r.doc);
      if (title && title !== r.title) {
        r.title = title;
        await this.db.in(r.ws)`update artifacts set title = ${title} where id = ${r.id} and workspace_id = ${r.ws} and title <> ${title}`;
        this.artifacts.clearCache(r.ws);
      }
    }).catch((e) => console.error(`Docs: couldn't save ${r.id}:`, e));
    return r.saving;
  }

  /** Drops a doc nobody has open from memory after a while. */
  private idle(r: Room) {
    if (r.conns.size) return;
    clearTimeout(r.unloadTimer);
    const timer = setTimeout(async () => {
      if (r.conns.size) return;
      await this.save(r);
      // Opened again while it was being saved: someone is about to use it.
      if (r.conns.size || r.unloadTimer !== timer) return;
      this.rooms.delete(r.id);
      r.doc.destroy();
    }, UNLOAD_MS);
    r.unloadTimer = timer;
    (timer as { unref?: () => void }).unref?.();
  }

  // ----- the WebSocket: Yjs sync and presence -----

  readonly websocket = {
    open: async (ws: Socket) => {
      // Not open(), which waits for the database: the browser's first message must find its socket in `conns`.
      const r = await this.room(ws.data.ws, ws.data.id).catch(() => null);
      if (!r) return ws.close(4404, "No such doc");
      r.conns.set(ws, new Set());
      // Sync step 1: our state vector. The browser answers with what we lack and asks for what it lacks.
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, SYNC);
      syncProtocol.writeSyncStep1(e, r.doc);
      ws.send(encoding.toUint8Array(e));
      const states = r.awareness.getStates();
      if (states.size) {
        const a = encoding.createEncoder();
        encoding.writeVarUint(a, AWARENESS);
        encoding.writeVarUint8Array(a, awarenessProtocol.encodeAwarenessUpdate(r.awareness, [...states.keys()]));
        ws.send(encoding.toUint8Array(a));
      }
      await this.catchUp(r);
    },
    message: async (ws: Socket, message: string | Buffer) => {
      const r = this.loaded(ws.data.id) ?? (await this.room(ws.data.ws, ws.data.id).catch(() => null));
      if (!r || r.ws !== ws.data.ws || !r.conns.has(ws)) return;
      const data = typeof message === "string" ? new TextEncoder().encode(message) : new Uint8Array(message);
      try {
        const d = decoding.createDecoder(data);
        const type = decoding.readVarUint(d);
        if (type === SYNC) {
          const e = encoding.createEncoder();
          encoding.writeVarUint(e, SYNC);
          const sub = decoding.peekVarUint(d);
          // Step 1 (asking for our state) is fine for anyone; steps 2 and updates change the doc.
          if (sub !== syncProtocol.messageYjsSyncStep1 && !ws.data.canEdit) return;
          syncProtocol.readSyncMessage(d, e, r.doc, ws);
          if (encoding.length(e) > 1) ws.send(encoding.toUint8Array(e));
          if (r.dirtySince && Y.encodeStateAsUpdate(r.doc).byteLength > MAX_STATE_BYTES) {
            ws.close(4413, "This doc is too large");
          }
        } else if (type === AWARENESS) {
          awarenessProtocol.applyAwarenessUpdate(r.awareness, decoding.readVarUint8Array(d), ws);
        }
      } catch (e) {
        console.error(`Docs: bad message on ${r.id}:`, e);
        ws.close(4400, "Bad message");
      }
    },
    close: async (ws: Socket) => {
      const r = this.loaded(ws.data.id);
      if (!r) return;
      const ids = r.conns.get(ws);
      r.conns.delete(ws);
      if (ids?.size) awarenessProtocol.removeAwarenessStates(r.awareness, [...ids], null);
      this.idle(r);
    },
  };
}

export { DocEditError, type Op, walk };
