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
import type { Db } from "./db.ts";
import { fileKey, type Storage } from "./storage.ts";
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
export type SocketData = { kind: "doc"; id: string; userId: number; login: string; canEdit: boolean };
type Socket = ServerWebSocket<SocketData>;

type Room = {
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
};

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
  ) {}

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

  async create(input: CreateDocInput, actor: Actor): Promise<{ id: string; version: number }> {
    const blocks = await markdownToBlocks(input.markdown ?? "");
    const title = input.title?.trim() || docTitle(blocks) || "Untitled doc";
    const doc = await docFromBlocks(blocks);
    const state = Y.encodeStateAsUpdate(doc);
    doc.destroy();
    const id = newArtifactId();
    const tags = normalizeTags(input.tags);
    await this.db.begin(async (tx) => {
      // latest_version 0 until the first snapshot below makes v1.
      await tx`insert into artifacts (id, kind, title, summary, project, tags, latest_version, created_by_key, created_by_user)
               values (${id}, 'doc', ${title.slice(0, 200)}, '', ${input.project?.trim() || null}, ${tx.array(tags, "text")}, 0,
                       ${actor.keyId ?? null}, ${actor.userId ?? null})`;
      await tx`insert into doc_states (artifact_id, state) values (${id}, ${state})`;
    });
    const v = (await this.snapshot(id, actor, input.note?.trim() || null))!;
    return { id, version: v.version };
  }

  /** The live doc as blocks, each with its id, a hash to guard edits with, and its Markdown. */
  async read(id: string): Promise<{ id: string; rev: number; blocks: DocBlockView[]; markdown: string }> {
    const r = await this.open(id);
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
  async edit(id: string, ops: Op[], actor: Actor, note?: string | null): Promise<{ version: number; rev: number }> {
    const r = await this.open(id);
    try {
      await applyOps(r.doc, ops, "agent");
    } finally {
      this.idle(r);
    }
    await this.save(r);
    const v = (await this.snapshot(id, actor, note?.trim() || null))!;
    return { version: v.version, rev: r.rev };
  }

  /** Puts an old version back as the live doc, and saves that as a new version. */
  async restore(id: string, version: number, actor: Actor): Promise<{ version: number }> {
    const raw = await this.storage.get(fileKey(id, version, "doc.json"));
    if (!raw) throw new PublishError(`No version ${version} of ${id}.`, 404);
    const r = await this.open(id);
    try {
      await restoreBlocks(r.doc, JSON.parse(new TextDecoder().decode(raw)) as Block[], "restore");
    } finally {
      this.idle(r);
    }
    await this.save(r);
    return (await this.snapshot(id, actor, `Restored v${version}`))!;
  }

  // ----- comments -----

  /** Who a comment is from: a person's login, or an agent's key name after "agent:". */
  private async author(actor: Actor): Promise<string> {
    if (actor.keyId) {
      const [k] = await this.db`select label from api_keys where id = ${actor.keyId}`;
      return `agent:${k?.label ?? "agent"}`;
    }
    const [u] = await this.db`select login from users where id = ${actor.userId ?? 0}`;
    return u?.login ?? "someone";
  }

  async comments(id: string, opts: { resolved?: boolean } = {}): Promise<ThreadView[]> {
    const r = await this.open(id);
    this.idle(r);
    return listThreads(r.doc, opts);
  }

  async comment(id: string, input: { block: string; quote?: string; markdown: string }, actor: Actor): Promise<{ thread: string }> {
    const body = await this.commentBody(input.markdown);
    const r = await this.open(id);
    try {
      return { thread: addThread(r.doc, String(input.block ?? ""), input.quote || undefined, body, await this.author(actor), "agent") };
    } finally {
      this.idle(r);
    }
  }

  async reply(id: string, thread: string, markdown: string, actor: Actor): Promise<void> {
    const body = await this.commentBody(markdown);
    const r = await this.open(id);
    try {
      reply(r.doc, thread, body, await this.author(actor), "agent");
    } finally {
      this.idle(r);
    }
  }

  async resolve(id: string, thread: string, resolved: boolean, actor: Actor): Promise<void> {
    const r = await this.open(id);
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
  async saveVersion(id: string, actor: Actor, note?: string | null): Promise<{ version: number } | null> {
    const r = await this.open(id);
    this.idle(r);
    if (!r.dirtySince) return null;
    await this.save(r);
    return this.snapshot(id, actor, note?.trim() || null, { unlessSame: true });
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
        if (await this.autoVersion(r.id, [...r.dirtyUsers])) made++;
      }
    }
    // The database's clock, which also wrote updated_at: Postgres keeps microseconds, so a state saved in the same
    // millisecond as a JS cutoff would look newer than it, and a clock difference between the two hosts would skew it.
    const rows = await this.db`
      select artifact_id as id, dirty_users from doc_states
      where dirty_since is not null and updated_at <= now() - ${this.autoVersionMs} * interval '1 millisecond'`;
    for (const row of rows as { id: string; dirty_users: (number | string)[] }[]) {
      if (this.rooms.has(row.id)) continue;
      if (await this.autoVersion(row.id, row.dirty_users.map(Number))) made++;
    }
    return made;
  }

  private async autoVersion(id: string, users: number[]): Promise<boolean> {
    const logins: string[] = users.length
      ? (await this.db`select login from users where id = any(${this.db.array(users, "int8")}::bigint[]) order by login`).map((u: { login: string }) => u.login)
      : [];
    return !!(await this.snapshot(id, { userId: users[0] }, logins.length ? `Edits by ${logins.join(", ")}` : "Edits", { unlessSame: true }));
  }

  /**
   * Writes the doc as it stands as the next version: doc.json and index.md in storage, a versions row, and the
   * artifact's summary and search text.
   */
  private async snapshot(id: string, actor: Actor, note: string | null, opts: { unlessSame?: boolean } = {}): Promise<{ version: number } | null> {
    // The live doc when it is open here; else the saved state.
    const live = this.loaded(id);
    let blocks: Block[];
    let rev: number | null = null;
    if (live) {
      await blockEditor();
      rev = live.rev;
      blocks = await readBlocks(live.doc);
    } else {
      const [row] = await this.db`select state from doc_states where artifact_id = ${id}`;
      if (!row) throw new PublishError(`No doc with id ${id}.`, 404);
      const doc = new Y.Doc();
      Y.applyUpdate(doc, new Uint8Array(row.state));
      blocks = await readBlocks(doc);
      doc.destroy();
    }
    const json = JSON.stringify(blocks);
    // Only comments changed (they aren't part of a version): nothing to keep, and nothing left unsaved.
    if (opts.unlessSame) {
      const [a] = await this.db`select latest_version from artifacts where id = ${id}`;
      const prev = a ? await this.storage.get(fileKey(id, a.latest_version, "doc.json")) : null;
      if (prev && new TextDecoder().decode(prev) === json) {
        await this.clearDirty(id, rev);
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

    const out = await this.db.begin(async (tx) => {
      const [a] = await tx`select latest_version from artifacts where id = ${id} and kind = 'doc' for update`;
      if (!a) throw new PublishError(`No doc with id ${id}.`, 404);
      const version = a.latest_version + 1;
      // Inside the lock, so two snapshots can't take the same number. Files first: no row points at missing files.
      for (const f of files) await this.storage.put(fileKey(id, version, f.path), f.data, f.type);
      await tx`insert into versions (artifact_id, version, entry, files, total_bytes, note, published_by_key, published_by_user)
               values (${id}, ${version}, 'index.md', ${infos}, ${total}, ${note}, ${actor.keyId ?? null}, ${actor.userId ?? null})`;
      // A doc that starts with a heading is titled by it, so renaming it is editing that line.
      const title = leadTitle(blocks) ?? null;
      await tx`update artifacts set latest_version = ${version}, title = coalesce(${title}, title), summary = ${docSummary(blocks)}, body = ${docText(blocks).slice(0, 100_000)},
                 body_version = ${version}, updated_at = now() where id = ${id}`;
      await this.clearDirty(id, rev, tx);
      this.artifacts.clearCache();
      return { version };
    });
    // Open pages learn of the new version through the server's own presence state, outside the doc's history.
    this.loaded(id)?.awareness.setLocalState({ version: out.version });
    return out;
  }

  /** Nothing left to put in a version. Changes made while a version was being written stay unsaved, for the next one. */
  private async clearDirty(id: string, rev: number | null, db: Db = this.db) {
    const r = this.loaded(id);
    if (r && r.rev !== rev) return;
    await db`update doc_states set dirty_since = null, dirty_users = '{}' where artifact_id = ${id}`;
    if (r) {
      r.dirtySince = null;
      r.dirtyUsers.clear();
    }
  }

    // ----- live documents in memory -----

  private loaded(id: string): Room | null {
    const p = this.rooms.get(id) as (Promise<Room> & { value?: Room }) | undefined;
    return p?.value ?? null;
  }

  /** The live doc, loaded from the database on first use. */
  async open(id: string): Promise<Room> {
    id = id.toLowerCase();
    let p = this.rooms.get(id);
    if (!p) {
      p = this.load(id);
      this.rooms.set(id, p);
      p.then((r) => ((p as Promise<Room> & { value?: Room }).value = r)).catch(() => this.rooms.delete(id));
    }
    const r = await p;
    clearTimeout(r.unloadTimer);
    return r;
  }

  private async load(id: string): Promise<Room> {
    const [row] = await this.db`select state, rev, dirty_since, dirty_users from doc_states where artifact_id = ${id}`;
    if (!row) throw new PublishError(`No doc with id ${id}.`, 404);
    const doc = new Y.Doc({ gc: true });
    Y.applyUpdate(doc, new Uint8Array(row.state));
    const awareness = new awarenessProtocol.Awareness(doc);
    awareness.setLocalState(null);
    const r: Room = {
      id,
      doc,
      awareness,
      conns: new Map(),
      rev: Number(row.rev),
      dirtySince: row.dirty_since,
      dirtyUsers: new Set((row.dirty_users as (number | string)[]).map(Number)),
      lastChange: this.now(),
      saving: Promise.resolve(),
    };
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      r.rev++;
      r.lastChange = this.now();
      r.dirtySince ??= new Date();
      const from = origin as Socket | undefined;
      if (from && typeof from === "object" && "data" in from && from.data?.kind === "doc") r.dirtyUsers.add(from.data.userId);
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, SYNC);
      syncProtocol.writeUpdate(e, update);
      const msg = encoding.toUint8Array(e);
      for (const ws of r.conns.keys()) if (ws !== origin) ws.send(msg);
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

  /** Writes the doc's state. Saves run one after another, so an older state never lands after a newer one. */
  private save(r: Room): Promise<void> {
    clearTimeout(r.saveTimer);
    r.saving = r.saving.then(async () => {
      const state = Y.encodeStateAsUpdate(r.doc);
      await this.db`update doc_states set state = ${state}, rev = ${r.rev}, dirty_since = ${r.dirtySince},
                      dirty_users = ${this.db.array([...r.dirtyUsers], "int8")}::bigint[], updated_at = now()
                    where artifact_id = ${r.id}`;
      // Lists show the title people are typing, before it is in a version.
      const title = liveTitle(r.doc);
      if (title && title !== r.title) {
        r.title = title;
        await this.db`update artifacts set title = ${title} where id = ${r.id} and title <> ${title}`;
        this.artifacts.clearCache();
      }
    }).catch((e) => console.error(`Docs: couldn't save ${r.id}:`, e));
    return r.saving;
  }

  /** Drops a doc nobody has open from memory after a while. */
  private idle(r: Room) {
    if (r.conns.size) return;
    clearTimeout(r.unloadTimer);
    r.unloadTimer = setTimeout(async () => {
      if (r.conns.size) return;
      await this.save(r);
      if (r.conns.size) return;
      this.rooms.delete(r.id);
      r.doc.destroy();
    }, UNLOAD_MS);
    (r.unloadTimer as { unref?: () => void }).unref?.();
  }

  // ----- the WebSocket: Yjs sync and presence -----

  readonly websocket = {
    open: async (ws: Socket) => {
      const r = await this.open(ws.data.id).catch(() => null);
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
    },
    message: async (ws: Socket, message: string | Buffer) => {
      const r = this.loaded(ws.data.id) ?? (await this.open(ws.data.id).catch(() => null));
      if (!r || !r.conns.has(ws)) return;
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
