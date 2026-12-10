import "@blocknote/shadcn/style.css";
import { useEffect, useMemo, useState } from "react";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { withCollaboration } from "@blocknote/core/yjs";
import type { PartialBlock } from "@blocknote/core";
import { useCreateBlockNote } from "@blocknote/react";
import { BlockNoteView } from "@blocknote/shadcn";
import { hueFor } from "@/lib/colors";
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

async function upload(id: string, file: File): Promise<string> {
  const body = new FormData();
  body.set("file", file);
  const r = await fetch(`/api/docs/${id}/files`, { method: "POST", body });
  const j = (await r.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!r.ok || !j.url) throw new Error(j.error ?? `Upload failed (${r.status})`);
  return j.url;
}

export function LiveDoc({
  id,
  login,
  onStatus,
  onPresence,
  onTitle,
  onVersion,
}: {
  id: string;
  login: string;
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
    provider.on("status", status);
    provider.on("sync", sync);
    aw.on("change", people);
    provider.connect();
    return () => {
      provider.off("status", status);
      provider.off("sync", sync);
      aw.off("change", people);
      provider.disconnect();
    };
  }, [doc, provider, onStatus, onPresence, onVersion]);

  const editor = useCreateBlockNote(
    withCollaboration({
      collaboration: {
        fragment: doc.getXmlFragment("prosemirror"),
        user: { name: login, color: cursorColor(login) },
        provider,
        showCursorLabels: "activity",
      },
      uploadFile: (file: File) => upload(id, file),
    }),
    [doc, provider],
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
      />
    </div>
  );
}

/** An old version: the blocks it saved, read-only. */
export function SavedDoc({ blocks }: { blocks: unknown[] }) {
  const theme = useTheme();
  const editor = useCreateBlockNote({ initialContent: blocks.length ? (blocks as PartialBlock[]) : undefined }, [blocks]);
  return <BlockNoteView editor={editor} theme={theme} editable={false} />;
}
