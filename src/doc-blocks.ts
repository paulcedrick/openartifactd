// Docs as BlockNote blocks on the server: Markdown in and out, the text for search, and the edits agents make.
//
// Agents' edits are applied to the live Yjs tree one block at a time (a block's own element, or one text run), never by
// rebuilding the whole document and diffing it: a rebuild shifts every block after an insert and overwrites what a
// person is typing at that moment. Applied per block, both merge.

import * as Y from "yjs";
import type { Node as PmNode } from "@tiptap/pm/model";
import { updateYFragment } from "y-prosemirror";
import type { ServerBlockNoteEditor } from "@blocknote/server-util";

/** Name of the Y.XmlFragment that holds the document, as BlockNote's collaboration extension expects. */
export const FRAGMENT = "prosemirror";

export type InlineItem = { type: string; text?: string; content?: InlineItem[] | string; href?: string };
export type TableContent = { type: "tableContent"; rows: { cells: (InlineItem[] | { content: InlineItem[] })[] }[] };
export type Block = {
  id: string;
  type: string;
  props?: Record<string, unknown>;
  content?: InlineItem[] | TableContent;
  children: Block[];
};

export type Op =
  /** New blocks from Markdown, after or before a block, or at the end. */
  | { op: "insert"; markdown: string; after?: string; before?: string }
  /** A block rewritten from Markdown. One block for one keeps its id (and what hangs on it). */
  | { op: "replace"; id: string; markdown: string; if_hash?: string }
  | { op: "delete"; id: string; if_hash?: string }
  /** Words replaced in place, inside one block's text. */
  | { op: "find"; text: string; with: string; in?: string }
  /** A block moved after or before another. */
  | { op: "move"; id: string; after?: string; before?: string };

export class DocEditError extends Error {
  constructor(
    message: string,
    /** The block as it stands, when the edit was refused because someone changed it. */
    readonly block?: { id: string; hash: string; markdown: string },
  ) {
    super(message);
  }
}

let server: Promise<ServerBlockNoteEditor> | null = null;
/**
 * BlockNote for blocks, Yjs and ProseMirror conversions, which need no DOM. Loaded on first use.
 *
 * Its schema must know every mark people's editors write: y-prosemirror deletes a text run it can't read (it takes it
 * for a conflict), so reading a doc with a schema that lacks the comment mark would erase the commented words. The
 * comments extension is here for its mark; its thread store is never used.
 */
export function blockEditor(): Promise<ServerBlockNoteEditor> {
  server ??= Promise.all([import("@blocknote/server-util"), import("@blocknote/core/comments"), import("@blocknote/core/yjs")]).then(
    ([{ ServerBlockNoteEditor }, { CommentsExtension, DefaultThreadStoreAuth }, { YjsThreadStore }]) => {
      const threadStore = new YjsThreadStore("server", new Y.Doc().getMap("threads"), new DefaultThreadStoreAuth("server", "editor"));
      return ServerBlockNoteEditor.create({ extensions: [CommentsExtension({ threadStore, resolveUsers: async () => [] })] } as never) as ServerBlockNoteEditor;
    },
  );
  return server;
}

// Markdown conversions need a DOM, so they run in a worker (see doc-markdown.worker.ts).
let worker: Worker | null = null;
let nextId = 0;
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
function inWorker<T>(op: "parse" | "render", input: unknown): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL("./doc-markdown.worker.ts", import.meta.url).href);
    (worker as Worker & { unref?: () => void }).unref?.();
    worker.onmessage = (ev: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
      const w = waiting.get(ev.data.id);
      waiting.delete(ev.data.id);
      if (ev.data.error !== undefined) w?.reject(new DocEditError(`Couldn't read the Markdown: ${ev.data.error}`));
      else w?.resolve(ev.data.result);
    };
    worker.onerror = (e) => {
      for (const w of waiting.values()) w.reject(new Error(`Markdown worker failed: ${e.message}`));
      waiting.clear();
      worker = null;
    };
  }
  const id = ++nextId;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
    worker!.postMessage({ id, op, input });
  });
}

export function markdownToBlocks(markdown: string): Promise<Block[]> {
  return inWorker<Block[]>("parse", markdown);
}

export function blocksToMarkdown(blocks: Block[]): Promise<string> {
  return inWorker<string>("render", blocks);
}

export async function readBlocks(doc: Y.Doc): Promise<Block[]> {
  return (await blockEditor()).yDocToBlocks(doc, FRAGMENT) as unknown as Block[];
}

/** A Y.Doc holding these blocks, for a new doc. */
export async function docFromBlocks(blocks: Block[]): Promise<Y.Doc> {
  return (await blockEditor()).blocksToYDoc(blocks as never, FRAGMENT);
}

/** A short fingerprint of a block as it stands: an edit that names it applies only if nobody changed the block since. */
export const blockHash = (b: Block) => new Bun.CryptoHasher("sha256").update(JSON.stringify(b)).digest("hex").slice(0, 8);

function inlineText(items: InlineItem[] | string | undefined): string {
  if (!items) return "";
  if (typeof items === "string") return items;
  return items.map((i) => (typeof i.text === "string" ? i.text : inlineText(i.content))).join("");
}

/** The readable text of one block, without its children. */
export function blockText(b: Block): string {
  const c = b.content;
  if (!c) return "";
  if (Array.isArray(c)) return inlineText(c);
  if (c.type === "tableContent") return c.rows.map((r) => r.cells.map((cell) => inlineText(Array.isArray(cell) ? cell : cell.content)).join(" ")).join(" ");
  return "";
}

/** Every block, depth first. */
export function* walk(blocks: Block[]): Generator<Block> {
  for (const b of blocks) {
    yield b;
    yield* walk(b.children ?? []);
  }
}

/** The doc's text for search, one block per line. */
export const docText = (blocks: Block[]) =>
  [...walk(blocks)]
    .map(blockText)
    .filter(Boolean)
    .join("\n");

/** A teaser for cards: the first paragraph that says something, else the first words. */
export function docSummary(blocks: Block[]): string {
  const all = [...walk(blocks)];
  const para = all.find((b) => b.type !== "heading" && blockText(b).trim().length > 20) ?? all.find((b) => blockText(b).trim());
  const t = (para ? blockText(para) : "").replace(/\s+/g, " ").trim();
  return t.length > 220 ? t.slice(0, 217).trimEnd() + "…" : t;
}

/** The first heading's text, for a doc made without a title. */
export function docTitle(blocks: Block[]): string | undefined {
  const h = [...walk(blocks)].find((b) => b.type === "heading" && blockText(b).trim());
  return h ? blockText(h).trim().slice(0, 200) : undefined;
}

/** The doc's title as people see it: the first block with text, when that block is a heading. */
export function leadTitle(blocks: Block[]): string | undefined {
  const b = blocks.find((x) => blockText(x).trim());
  return b?.type === "heading" ? blockText(b).trim().slice(0, 200) : undefined;
}

// ----- edits on the live tree -----

const CONTAINER = "blockContainer";
const GROUP = "blockGroup";

export function findContainer(el: Y.XmlFragment | Y.XmlElement, id: string): Y.XmlElement | null {
  for (const child of el.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName === CONTAINER && child.getAttribute("id") === id) return child;
    const hit = findContainer(child, id);
    if (hit) return hit;
  }
  return null;
}

const textOf = (el: Y.XmlElement): string =>
  el
    .toArray()
    .map((c) => (c instanceof Y.XmlText ? (c.toDelta() as { insert: unknown }[]).map((d) => (typeof d.insert === "string" ? d.insert : "")).join("") : c instanceof Y.XmlElement ? textOf(c) : ""))
    .join("");

/**
 * leadTitle, read straight from the live tree: cheap enough to run on every save, so a doc's title follows its
 * first heading while people type, not only when a version is made.
 */
export function liveTitle(doc: Y.Doc): string | undefined {
  const group = doc.getXmlFragment(FRAGMENT).get(0);
  if (!(group instanceof Y.XmlElement)) return undefined;
  for (const c of group.toArray()) {
    const content = c instanceof Y.XmlElement ? c.get(0) : null;
    if (!(content instanceof Y.XmlElement)) continue;
    const text = textOf(content).trim();
    if (!text) continue;
    return content.nodeName === "heading" ? text.slice(0, 200) : undefined;
  }
  return undefined;
}

function parentOf(el: Y.XmlElement): Y.XmlElement {
  return el.parent as Y.XmlElement;
}
const indexIn = (parent: Y.XmlElement, el: Y.XmlElement) => parent.toArray().indexOf(el);

/** ProseMirror blockContainer nodes for some blocks. */
async function containers(blocks: Block[]): Promise<PmNode[]> {
  const pm = (await blockEditor())._blocksToProsemirrorNode(blocks as never) as PmNode;
  const out: PmNode[] = [];
  pm.firstChild!.forEach((n) => void out.push(n));
  return out;
}

function write(doc: Y.Doc, el: Y.XmlElement, node: PmNode) {
  updateYFragment(doc, el, node, { mapping: new Map(), isOMark: new Map() });
}

function insertNodes(doc: Y.Doc, nodes: PmNode[], ref: Y.XmlElement | null, after: boolean) {
  const frag = doc.getXmlFragment(FRAGMENT);
  // A new doc's tree is empty until someone types: start its block group.
  if (!ref && frag.length === 0) frag.insert(0, [new Y.XmlElement(GROUP)]);
  const parent = ref ? parentOf(ref) : (frag.get(0) as Y.XmlElement);
  let at = ref ? indexIn(parent, ref) + (after ? 1 : 0) : parent.length;
  for (const n of nodes) {
    const el = new Y.XmlElement(CONTAINER);
    parent.insert(at++, [el]);
    write(doc, el, n);
  }
}

/** The plain text of a Y.XmlText, with an object-replacement character for anything that isn't text. */
const plain = (t: Y.XmlText) =>
  (t.toDelta() as { insert: unknown }[]).map((d) => (typeof d.insert === "string" ? d.insert : "￼")).join("");

function replaceText(el: Y.XmlFragment | Y.XmlElement, text: string, by: string): boolean {
  for (const child of el.toArray()) {
    if (child instanceof Y.XmlText) {
      const i = plain(child).indexOf(text);
      if (i >= 0) {
        // Keep the formatting of the words replaced.
        const attrs = (child.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]).reduce<{ at: number; attrs?: Record<string, unknown> }>(
          (acc, d) => {
            if (acc.attrs !== undefined) return acc;
            const len = typeof d.insert === "string" ? d.insert.length : 1;
            return i < acc.at + len ? { at: acc.at, attrs: d.attributes ?? {} } : { at: acc.at + len };
          },
          { at: 0 },
        ).attrs;
        child.delete(i, text.length);
        child.insert(i, by, attrs);
        return true;
      }
    } else if (child instanceof Y.XmlElement && replaceText(child, text, by)) return true;
  }
  return false;
}

/**
 * Applies an agent's edits to the live document, in order, as one change. Guards are checked first against the doc as
 * it stands: if any block named with `if_hash` changed since the agent read it, nothing is written.
 */
export async function applyOps(doc: Y.Doc, ops: Op[], origin: unknown = "agent"): Promise<void> {
  if (!Array.isArray(ops) || !ops.length) throw new DocEditError("Send at least one edit in `ops`.");
  const now = new Map([...walk(await readBlocks(doc))].map((b) => [b.id, b]));
  const need = (id: unknown) => {
    if (typeof id !== "string" || !now.has(id)) throw new DocEditError(`No block with id ${String(id)}. Read the doc again with read_doc.`);
    return id;
  };
  for (const o of ops) {
    if (o.op === "replace" || o.op === "delete") {
      const b = now.get(need(o.id))!;
      if (o.if_hash && blockHash(b) !== o.if_hash) {
        throw new DocEditError(`Block ${b.id} changed since you read it, so nothing was changed. It now reads as below; redo the edit from that.`, {
          id: b.id,
          hash: blockHash(b),
          markdown: await blocksToMarkdown([b]),
        });
      }
    } else if (o.op === "insert") {
      if (o.after) need(o.after);
      if (o.before) need(o.before);
    } else if (o.op === "move") {
      need(o.id);
      if (!o.after && !o.before) throw new DocEditError("A move needs `after` or `before`.");
      need(o.after ?? o.before);
    } else if (o.op === "find") {
      if (typeof o.text !== "string" || !o.text || typeof o.with !== "string") throw new DocEditError("A find needs `text` and `with`.");
      if (o.in) need(o.in);
    } else {
      throw new DocEditError(`Unknown op ${JSON.stringify((o as { op?: unknown }).op)}. Use insert, replace, delete, find or move.`);
    }
    if ((o.op === "insert" || o.op === "replace") && typeof o.markdown !== "string") throw new DocEditError(`${o.op} needs \`markdown\`.`);
  }

  // Parse first (async), then change the tree in one synchronous transaction.
  const parsed = await Promise.all(ops.map(async (o) => ("markdown" in o ? containers(await markdownToBlocks(o.markdown)) : null)));
  const oneFor = await Promise.all(
    ops.map(async (o, i) => {
      if (o.op !== "replace") return null;
      const blocks = await markdownToBlocks(o.markdown);
      return blocks.length === 1 ? (await containers([{ ...blocks[0]!, id: o.id, children: now.get(o.id)!.children }]))[0]! : null;
    }),
  );
  const frag = doc.getXmlFragment(FRAGMENT);
  const el = (id: string) => {
    const e = findContainer(frag, id);
    if (!e) throw new DocEditError(`Block ${id} was removed by an earlier edit in this call.`);
    return e;
  };
  doc.transact(() => {
    ops.forEach((o, i) => {
      if (o.op === "insert") {
        const ref = o.after ? el(o.after) : o.before ? el(o.before) : null;
        insertNodes(doc, parsed[i]!, ref, !!o.after || !ref);
      } else if (o.op === "replace") {
        const e = el(o.id);
        const one = oneFor[i];
        if (one) write(doc, e, one);
        else {
          insertNodes(doc, parsed[i]!, e, true);
          parentOf(e).delete(indexIn(parentOf(e), e), 1);
        }
      } else if (o.op === "delete") {
        const e = el(o.id);
        parentOf(e).delete(indexIn(parentOf(e), e), 1);
      } else if (o.op === "move") {
        const e = el(o.id);
        const copy = e.clone();
        parentOf(e).delete(indexIn(parentOf(e), e), 1);
        const ref = el((o.after ?? o.before)!);
        parentOf(ref).insert(indexIn(parentOf(ref), ref) + (o.after ? 1 : 0), [copy]);
      } else if (o.op === "find") {
        const root = o.in ? el(o.in) : frag;
        if (!replaceText(root, o.text, o.with)) throw new DocEditError(`"${o.text}" isn't in the doc${o.in ? ` block ${o.in}` : ""}.`);
      }
    });
  }, origin);
}

/**
 * Puts a saved version's blocks back as the live doc. A deliberate whole-doc change: blocks that are the same stay as
 * they are, and the rest become the version's.
 */
export async function restoreBlocks(doc: Y.Doc, blocks: Block[], origin: unknown): Promise<void> {
  const pm = (await blockEditor())._blocksToProsemirrorNode((blocks.length ? blocks : [{ type: "paragraph" }]) as never) as PmNode;
  doc.transact(() => {
    updateYFragment(doc, doc.getXmlFragment(FRAGMENT), pm, { mapping: new Map(), isOMark: new Map() });
  }, origin);
}
