import "@blocknote/shadcn/style.css";
import { refusedToast } from "@/lib/refused";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { withCollaboration, YjsThreadStore } from "@blocknote/core/yjs";
import { CommentsExtension, DefaultThreadStoreAuth } from "@blocknote/core/comments";
import type { PartialBlock } from "@blocknote/core";
import { useCreateBlockNote } from "@blocknote/react";
import type { BlockNoteEditor } from "@blocknote/core";
import type { ThreadData } from "@blocknote/core/comments";
import { CheckIcon, RotateCcwIcon } from "lucide-react";
import { ago } from "@/lib/format";
import { BlockNoteView } from "@blocknote/shadcn";
import { avatarColor, hueFor } from "@/lib/colors";
import { initials } from "@/lib/format";
import { DocLines } from "@/components/bits";
import { useTheme } from "@/lib/theme";

/**
 * The doc editor: BlockNote on a Yjs doc that the server keeps (src/docs.ts), synced over /collab/:id.
 * Loaded only in the browser, and only on a doc's screen, so pages never download it.
 */

export type Presence = { name: string; color: string; self: boolean }[];
export type Status = "connecting" | "live" | "offline";

export const cursorColor = (login: string) => hueFor(login).ac;

/** The first block's text when it is a heading: the doc's title, as the person types it. */
function leadTitle(blocks: { type: string; content?: unknown }[]): string | null {
  const b = blocks.find((x) => Array.isArray(x.content) && x.content.length > 0);
  if (!b || b.type !== "heading") return null;
  const text = (b.content as { type: string; text?: string }[]).map((c) => c.text ?? "").join("").trim();
  return text || null;
}

/** Comment authors: people by login, agents by key name (stored as "agent:<name>"), with the app's avatars. */
function commentUsers(ids: string[]) {
  return Promise.resolve(
    ids.map((id) => {
      const name = id.startsWith("agent:") ? id.slice(6) : id;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" rx="24" fill="${avatarColor(name)}"/><text x="24" y="30" text-anchor="middle" font-family="system-ui,sans-serif" font-size="18" font-weight="600" fill="#1c1917">${initials(name)}</text></svg>`;
      return { id, username: id.startsWith("agent:") ? `${name} (agent)` : name, avatarUrl: `data:image/svg+xml,${encodeURIComponent(svg)}` };
    }),
  );
}

async function upload(id: string, file: File): Promise<string> {
  const body = new FormData();
  body.set("file", file);
  const r = await fetch(`/api/docs/${id}/files`, { method: "POST", body });
  const j = (await r.json().catch(() => ({}))) as { url?: string; error?: string; upgrade_url?: string };
  if (!r.ok || !j.url) {
    // Said out loud: the editor only drops a failed image. Over a limit, with the way to raise it.
    const error = j.error ?? `Upload failed (${r.status})`;
    refusedToast({ error, upgrade: j.upgrade_url });
    throw new Error(error);
  }
  return j.url;
}

export function LiveDoc({
  id,
  login,
  onStatus,
  onPresence,
  onTitle,
  onVersion,
  comments,
  commentFilter = "open",
}: {
  id: string;
  login: string;
  /** Where to show the comment threads (the details panel), and which. */
  comments?: HTMLElement | null;
  commentFilter?: "open" | "resolved";
  onVersion: (v: number) => void;
  onStatus: (s: Status) => void;
  onPresence: (p: Presence) => void;
  onTitle: (t: string | null) => void;
}) {
  const theme = useTheme();
  const { doc, provider } = useMemo(() => {
    const doc = new Y.Doc();
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const provider = new WebsocketProvider(`${proto}//${location.host}/collab`, id, doc, { connect: false });
    return { doc, provider };
  }, [id]);
  const [synced, setSynced] = useState(false);

  useEffect(() => {
    const status = ({ status }: { status: string }) => onStatus(status === "connected" ? "live" : status === "connecting" ? "connecting" : "offline");
    const sync = (s: boolean) => s && setSynced(true);
    const aw = provider.awareness;
    let lastVersion = 0;
    const people = () => {
      const seen = new Map<string, Presence[number]>();
      for (const [client, st] of aw.getStates()) {
        // The server's own state says which version is the latest.
        const version = (st as { version?: unknown }).version;
        if (typeof version === "number" && version !== lastVersion) onVersion((lastVersion = version));
        const u = (st as { user?: { name?: string; color?: string } }).user;
        if (!u?.name) continue;
        const self = client === aw.clientID;
        if (!seen.has(u.name) || self) seen.set(u.name, { name: u.name, color: u.color ?? "#888", self });
      }
      onPresence([...seen.values()].sort((a, b) => Number(b.self) - Number(a.self)));
    };
    // Someone deleted the doc: reloading shows that it's gone instead of reconnecting for ever.
    const closed = (e: CloseEvent | null) => {
      if (e?.code === 4410) {
        provider.disconnect();
        location.reload();
      }
    };
    provider.on("status", status);
    provider.on("sync", sync);
    provider.on("connection-close", closed);
    aw.on("change", people);
    provider.connect();
    return () => {
      provider.off("status", status);
      provider.off("sync", sync);
      provider.off("connection-close", closed);
      aw.off("change", people);
      provider.disconnect();
    };
  }, [doc, provider, onStatus, onPresence, onVersion]);

  const threadStore = useMemo(() => new YjsThreadStore(login, doc.getMap("threads"), new DefaultThreadStoreAuth(login, "editor")), [doc, login]);
  const editor = useCreateBlockNote(
    withCollaboration({
      extensions: [CommentsExtension({ threadStore, resolveUsers: commentUsers })],
      collaboration: {
        fragment: doc.getXmlFragment("prosemirror"),
        user: { name: login, color: cursorColor(login) },
        provider,
        showCursorLabels: "activity",
      },
      uploadFile: (file: File) => upload(id, file),
    }),
    [doc, provider, threadStore],
  );

  useEffect(() => {
    if (synced) onTitle(leadTitle(editor.document));
  }, [synced, editor, onTitle]);

  return (
    <div className="relative">
      {!synced && <DocLines />}
      <BlockNoteView
        editor={editor}
        theme={theme}
        className={synced ? undefined : "invisible absolute inset-x-0 top-0"}
        onChange={() => onTitle(leadTitle(editor.document))}
        data-doc-editor=""
      >
        {comments && createPortal(<ThreadList editor={editor} store={threadStore} filter={commentFilter} />, comments)}
      </BlockNoteView>
    </div>
  );
}

type SavedBlock = { id: string; type: string; props?: unknown; content?: unknown; children?: SavedBlock[] };
export type Change = "added" | "changed" | "removed";

/**
 * What changed from one version's blocks to the next, by block id: blocks added, changed (type, props or text), and
 * removed. Removed top-level blocks are put back where they were, so they can be shown struck out.
 */
export function compareBlocks(blocks: SavedBlock[], prev: SavedBlock[]): { blocks: SavedBlock[]; changes: Map<string, Change> } {
  const own = (b: SavedBlock) => JSON.stringify([b.type, b.props, b.content]);
  const flat = (bs: SavedBlock[], into = new Map<string, SavedBlock>()) => {
    for (const b of bs) {
      into.set(b.id, b);
      flat(b.children ?? [], into);
    }
    return into;
  };
  const before = flat(prev);
  const now = flat(blocks);
  const changes = new Map<string, Change>();
  for (const [id, b] of now) {
    const p = before.get(id);
    if (!p) changes.set(id, "added");
    else if (own(p) !== own(b)) changes.set(id, "changed");
  }
  const out = [...blocks];
  prev.forEach((p, i) => {
    if (now.has(p.id)) return;
    changes.set(p.id, "removed");
    // After the nearest earlier block that is still there; else first.
    const anchor = prev.slice(0, i).reverse().find((x) => out.some((o) => o.id === x.id));
    out.splice(anchor ? out.findIndex((o) => o.id === anchor.id) + 1 : 0, 0, { ...p, children: [] });
  });
  return { blocks: out, changes };
}

const CHANGE_STYLE: Record<Change, string> = {
  added: "background: color-mix(in srgb, #16a34a 12%, transparent); box-shadow: inset 3px 0 #16a34a;",
  changed: "background: color-mix(in srgb, #d97706 13%, transparent); box-shadow: inset 3px 0 #d97706;",
  removed: "background: color-mix(in srgb, #dc2626 10%, transparent); box-shadow: inset 3px 0 #dc2626; text-decoration: line-through; opacity: .7;",
};

/** An old version: the blocks it saved, read-only, with what changed from the version before marked when asked. */
export function SavedDoc({ blocks, prev }: { blocks: unknown[]; prev?: unknown[] | null }) {
  const theme = useTheme();
  const shown = useMemo(() => (prev ? compareBlocks(blocks as SavedBlock[], prev as SavedBlock[]) : { blocks: blocks as SavedBlock[], changes: new Map<string, Change>() }), [blocks, prev]);
  const editor = useCreateBlockNote({ initialContent: shown.blocks.length ? (shown.blocks as PartialBlock[]) : undefined }, [shown]);
  const css = [...shown.changes]
    .map(([id, c]) => `.bn-block-outer[data-id="${CSS.escape(id)}"] > .bn-block > .bn-block-content { ${CHANGE_STYLE[c]} border-radius: 4px; }`)
    .join("\n");
  return (
    <>
      {css && <style>{css}</style>}
      <BlockNoteView editor={editor} theme={theme} editable={false} />
    </>
  );
}

/** A comment body (BlockNote blocks) as plain text, for the list. */
function bodyText(body: unknown): string {
  const walk = (x: unknown): string =>
    Array.isArray(x) ? x.map(walk).join(" ") : x && typeof x === "object" ? ("text" in x && typeof x.text === "string" ? x.text : walk((x as { content?: unknown }).content) + " " + walk((x as { children?: unknown }).children)) : "";
  return walk(body).replace(/\s+/g, " ").trim();
}

/**
 * The comments panel: every thread, in the order its words come in the doc. Choosing one opens it beside its words,
 * where people reply (BlockNote's own sidebar can't hand focus to that open thread in 0.57).
 */
function ThreadList({ editor, store, filter }: { editor: BlockNoteEditor<any, any, any>; store: YjsThreadStore; filter: "open" | "resolved" }) {
  const [threads, setThreads] = useState<Map<string, ThreadData>>(() => store.getThreads());
  const [positions, setPositions] = useState<Map<string, { from: number }>>(new Map());
  const comments = editor.getExtension(CommentsExtension);
  useEffect(() => store.subscribe((t) => setThreads(new Map(t))), [store]);
  useEffect(() => {
    if (!comments) return;
    setPositions(comments.store.state.threadPositions);
    return comments.store.subscribe(() => setPositions(comments.store.state.threadPositions));
  }, [comments]);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const list = [...threads.values()]
    .filter((t) => !t.deletedAt && (filter === "resolved" ? t.resolved : !t.resolved))
    .sort((a, b) => (positions.get(a.id)?.from ?? Infinity) - (positions.get(b.id)?.from ?? Infinity));
  useEffect(() => {
    const ids = [...new Set(list.flatMap((t) => t.comments.map((c) => c.userId)))].filter((id) => !names.has(id));
    if (ids.length) void commentUsers(ids).then((us) => setNames((m) => new Map([...m, ...us.map((u) => [u.id, u.username] as const)])));
  });
  const now = Date.now();
  const quote = (t: ThreadData) => {
    const p = positions.get(t.id) as { from: number; to: number } | undefined;
    if (!p) return null;
    return editor.transact((tr) => (p.to <= tr.doc.content.size ? tr.doc.textBetween(p.from, p.to) : null));
  };
  if (!list.length) return <p className="text-[13px] text-muted-foreground">{filter === "open" ? "No open comments." : "No resolved comments."}</p>;
  return (
    <ul className="flex flex-col gap-2">
      {list.map((t) => {
        const q = quote(t);
        const shown = t.comments.filter((c) => !c.deletedAt);
        return (
          <li key={t.id} className="group relative rounded-[10px] border bg-card text-[13px] transition-colors hover:border-primary">
            <button type="button" className="flex w-full flex-col gap-1.5 p-2.5 text-left" onClick={() => comments?.selectThread(t.id)} aria-label={`Open the comment on "${q ?? "deleted text"}"`}>
              <span className={q ? "truncate border-l-2 border-amber-400 pl-2 text-muted-foreground italic" : "text-muted-foreground italic"}>{q ?? "The words it was on were deleted"}</span>
              {shown.slice(0, 3).map((c, i) => (
                <span key={c.id} className="flex flex-col">
                  <span className="font-medium">
                    {names.get(c.userId) ?? c.userId} <span className="font-normal text-muted-foreground">· {ago(c.createdAt, now)}</span>
                  </span>
                  <span className={i === 0 ? "line-clamp-3" : "line-clamp-2"}>{bodyText(c.body)}</span>
                </span>
              ))}
              {shown.length > 3 && <span className="text-muted-foreground">{shown.length - 3} more</span>}
            </button>
            <button
              type="button"
              title={t.resolved ? "Reopen" : "Resolve"}
              aria-label={t.resolved ? "Reopen" : "Resolve"}
              onClick={() => void (t.resolved ? store.unresolveThread({ threadId: t.id }) : store.resolveThread({ threadId: t.id }))}
              className="absolute top-2 right-2 grid size-7 place-items-center rounded-md border bg-card text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-primary focus-visible:opacity-100"
            >
              {t.resolved ? <RotateCcwIcon className="size-3.5" /> : <CheckIcon className="size-3.5" />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
