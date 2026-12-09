// Comments in docs, in the format BlockNote's YjsThreadStore uses, so people's comments (made in the editor) and
// agents' comments (made here) are the same threads.
//
// Threads live in the doc's Y.Map "threads"; a thread's place in the text is a `comment` mark carrying its id. The
// mark overlaps other comment marks, so y-prosemirror stores it under `comment--<hash of the mark>`; the hash is
// worked out the same way here, so the editor sees the mark it would have written itself.

import * as Y from "yjs";
import * as sha256 from "lib0/hash/sha256";
import * as buf from "lib0/buffer";
import { randomString } from "./crypto.ts";
import { blocksToMarkdown, DocEditError, findContainer, FRAGMENT, type Block } from "./doc-blocks.ts";

export const THREADS = "threads";

export type CommentView = { id: string; by: string; markdown: string; at: string; edited: boolean };
export type ThreadView = {
  id: string;
  resolved: boolean;
  resolved_by: string | null;
  /** The block the comment is on, and the words it marks (null once they were deleted). */
  block: string | null;
  quote: string | null;
  comments: CommentView[];
};

/** y-prosemirror's name for an overlapping mark: the mark name and a short hash of the mark as JSON. */
function markKey(threadId: string): string {
  const digest = sha256.digest(buf.encodeAny({ type: "comment", attrs: { orphan: false, threadId } }));
  for (let i = 6; i < digest.length; i++) digest[i % 6]! ^= digest[i]!;
  return `comment--${buf.toBase64(digest.slice(0, 6))}`;
}

const isCommentAttr = (k: string) => k === "comment" || k.startsWith("comment--");
const plain = (t: Y.XmlText) => (t.toDelta() as { insert: unknown }[]).map((d) => (typeof d.insert === "string" ? d.insert : "")).join("");

/** Each thread's block and marked words, read from the comment marks in the tree. */
function anchors(doc: Y.Doc): Map<string, { block: string; quote: string }> {
  const out = new Map<string, { block: string; quote: string }>();
  const visit = (el: Y.XmlElement | Y.XmlFragment, block: string | null) => {
    for (const child of el.toArray()) {
      if (child instanceof Y.XmlText) {
        if (!block) continue;
        for (const d of child.toDelta() as { insert: unknown; attributes?: Record<string, { threadId?: string }> }[]) {
          if (typeof d.insert !== "string") continue;
          for (const [k, v] of Object.entries(d.attributes ?? {})) {
            if (!isCommentAttr(k) || !v?.threadId) continue;
            const a = out.get(v.threadId);
            if (a) a.quote += d.insert;
            else out.set(v.threadId, { block, quote: d.insert });
          }
        }
      } else if (child instanceof Y.XmlElement) {
        visit(child, child.nodeName === "blockContainer" ? ((child.getAttribute("id") as string) ?? block) : block);
      }
    }
  };
  visit(doc.getXmlFragment(FRAGMENT), null);
  return out;
}

const time = (n: unknown) => new Date(typeof n === "number" ? n : 0).toISOString();

/** Every thread, oldest first, with its comments as Markdown. */
export async function listThreads(doc: Y.Doc, opts: { resolved?: boolean } = {}): Promise<ThreadView[]> {
  const where = anchors(doc);
  const threads = [...doc.getMap<Y.Map<unknown>>(THREADS).values()]
    .filter((t) => !t.get("deletedAt") && (opts.resolved || !t.get("resolved")))
    .sort((a, b) => Number(a.get("createdAt")) - Number(b.get("createdAt")));
  const out: ThreadView[] = [];
  for (const t of threads) {
    const id = t.get("id") as string;
    const comments: CommentView[] = [];
    for (const c of (t.get("comments") as Y.Array<Y.Map<unknown>>).toArray()) {
      const body = c.get("body") as Block[] | undefined;
      if (c.get("deletedAt") || !body) continue;
      comments.push({
        id: c.get("id") as string,
        by: String(c.get("userId")),
        markdown: (await blocksToMarkdown(body)).trim(),
        at: time(c.get("createdAt")),
        edited: c.get("updatedAt") !== c.get("createdAt"),
      });
    }
    const a = where.get(id);
    out.push({ id, resolved: !!t.get("resolved"), resolved_by: (t.get("resolvedBy") as string) ?? null, block: a?.block ?? null, quote: a?.quote ?? null, comments });
  }
  return out;
}

function commentMap(userId: string, body: Block[]): Y.Map<unknown> {
  const now = Date.now();
  const c = new Y.Map<unknown>();
  c.set("id", randomString(16));
  c.set("userId", userId);
  c.set("createdAt", now);
  c.set("updatedAt", now);
  c.set("body", body);
  c.set("reactionsByUser", new Y.Map());
  c.set("metadata", undefined);
  return c;
}

/**
 * A new thread on a block: on the words `quote` when given (the first place they appear in the block), else on all of
 * the block's text. Returns the thread id.
 */
export function addThread(doc: Y.Doc, blockId: string, quote: string | undefined, body: Block[], userId: string, origin: unknown): string {
  const container = findContainer(doc.getXmlFragment(FRAGMENT), blockId);
  if (!container) throw new DocEditError(`No block ${blockId}. Read the doc again for current ids.`);
  const content = container.get(0);
  const texts = content instanceof Y.XmlElement ? (content.toArray().filter((x) => x instanceof Y.XmlText) as Y.XmlText[]) : [];
  let at: { text: Y.XmlText; index: number; length: number } | null = null;
  for (const text of texts) {
    const s = plain(text);
    if (quote) {
      const i = s.indexOf(quote);
      if (i >= 0) {
        at = { text, index: i, length: quote.length };
        break;
      }
    } else if (s.length) {
      at = { text, index: 0, length: s.length };
      break;
    }
  }
  if (!at) throw new DocEditError(quote ? `"${quote}" isn't in block ${blockId}.` : `Block ${blockId} has no text to comment on (a table or an image): comment on a block near it.`);
  const id = randomString(16);
  const now = Date.now();
  doc.transact(() => {
    const t = new Y.Map<unknown>();
    t.set("id", id);
    t.set("createdAt", now);
    t.set("updatedAt", now);
    const comments = new Y.Array<Y.Map<unknown>>();
    comments.push([commentMap(userId, body)]);
    t.set("comments", comments);
    t.set("resolved", false);
    t.set("resolvedUpdatedAt", undefined);
    t.set("resolvedBy", undefined);
    t.set("metadata", undefined);
    doc.getMap(THREADS).set(id, t);
    at!.text.format(at!.index, at!.length, { [markKey(id)]: { orphan: false, threadId: id } });
  }, origin);
  return id;
}

function thread(doc: Y.Doc, threadId: string): Y.Map<unknown> {
  const t = doc.getMap<Y.Map<unknown>>(THREADS).get(threadId);
  if (!t || t.get("deletedAt")) throw new DocEditError(`No comment thread ${threadId}. List them with list_comments.`);
  return t;
}

export function reply(doc: Y.Doc, threadId: string, body: Block[], userId: string, origin: unknown): void {
  const t = thread(doc, threadId);
  doc.transact(() => {
    (t.get("comments") as Y.Array<Y.Map<unknown>>).push([commentMap(userId, body)]);
    t.set("updatedAt", Date.now());
  }, origin);
}

export function resolve(doc: Y.Doc, threadId: string, resolved: boolean, userId: string, origin: unknown): void {
  const t = thread(doc, threadId);
  doc.transact(() => {
    t.set("resolved", resolved);
    t.set("resolvedUpdatedAt", Date.now());
    if (resolved) t.set("resolvedBy", userId);
  }, origin);
}
