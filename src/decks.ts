// Decks: slide shows written as HTML. Each slide is a top-level <section>, with speaker notes in an
// <aside class="notes"> inside it. A deck is stored like a page (files and versions); this module splits a deck
// into slides and joins them back, gives every slide a stable id (data-id) and a hash, and applies agents' edits.
// The theme and the runtime that presents the deck are added when the content host serves it (deck-runtime.ts),
// so the stored file stays what the agent wrote.

import { createHash } from "node:crypto";
import { PublishError, type Actor, type Artifacts, type UploadFile } from "./artifacts.ts";
import { randomString } from "./crypto.ts";
import type { Db } from "./db.ts";
import { fileKey, type Storage } from "./storage.ts";
import type { WorkspaceId } from "./workspaces.ts";

export const THEMES = ["paper", "ink"] as const;
export type Theme = (typeof THEMES)[number];

/** A deck holds at most this many slides. */
export const MAX_SLIDES = 300;

export type Slide = { id: string; html: string };

export type Deck = {
  title: string;
  lang: string;
  theme: Theme;
  /** What the agent put in <head> besides the title, charset, viewport and the deck's CSS: links, meta, scripts. */
  head: string;
  /** The deck's own CSS (a <style data-deck-css> in the head), which overrides the theme. */
  css: string;
  slides: Slide[];
  /** Scripts and styles in the body outside any slide, kept after the slides. */
  tail: string;
};

/** One slide as agents read it: its HTML without the notes, and the notes as text. */
export type SlideView = { id: string; hash: string; layout: string; title: string; html: string; notes: string };

export class DeckEditError extends Error {
  override name = "DeckEditError";
  /** The slide as it is now, when an edit was refused because it changed since it was read. */
  constructor(
    message: string,
    readonly slide?: SlideView,
  ) {
    super(message);
  }
}

/** Whether `e` is a DeckEditError, also from another copy of this module (the UI build bundles its own). */
export const isDeckEditError = (e: unknown): e is DeckEditError => e instanceof Error && e.name === "DeckEditError";

export const NO_SLIDES =
  'A deck needs at least one slide. Write each slide as a <section> element, e.g. <section data-layout="title"><h1>Title</h1></section>, ' +
  'with speaker notes in <aside class="notes"> inside it. Read the slides topic of the guide.';

const MARK = "\u0001";
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const slideHash = (html: string) => sha(html).slice(0, 10);

function newId(taken: Set<string>): string {
  for (;;) {
    const id = "s" + crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36).padStart(7, "0").slice(-6);
    if (!taken.has(id)) return id;
  }
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n) || 32))
    .replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16) || 32))
    .replace(/&amp;/g, "&");
}

/** Text from HTML source: entities decoded, spaces inside lines collapsed, blank runs kept to one empty line. */
function plain(raw: string): string {
  return decodeEntities(raw)
    .split("\n")
    .map((l) => l.replace(/[ \t\r]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// What openartifactd adds when it serves a deck, in case someone uploads a copy saved from the browser.
const SERVED = /<(style|script)\b[^>]*\bdata-deck-(?:theme|runtime)\b[^>]*>[\s\S]*?<\/\1\s*>|<script>\/\* openartifactd: storage for sealed pages[\s\S]*?<\/script>/gi;

/**
 * Splits a deck's HTML into its parts. Slides are the outermost <section> elements, wherever they sit (a deck
 * written for reveal.js keeps its slides). Slides without an id, or with one that is taken (`taken`, or an
 * earlier slide), get a new one. `dropped` is any text outside the slides that the deck can't keep.
 */
export function parseDeck(html: string, taken: Set<string> = new Set()): { deck: Deck; dropped: string | null } {
  const src = html.replace(/\u0001/g, "").replace(SERVED, "");
  const ids = new Set<string>(taken);
  let depth = 0;
  let lang = "";
  let theme = "";
  let title = "";
  const out = new HTMLRewriter()
    .on("html", {
      element(el) {
        lang = el.getAttribute("lang") ?? "";
        theme = el.getAttribute("data-theme") ?? "";
      },
    })
    .on("head", {
      element(el) {
        el.prepend(`${MARK}H`, { html: true });
        el.append(`${MARK}h`, { html: true });
      },
    })
    .on("head > title", {
      text(t) {
        title += t.text;
      },
    })
    .on("section", {
      element(el) {
        const top = depth === 0;
        depth++;
        el.onEndTag((t) => {
          depth--;
          if (top) t.after(`${MARK}E`, { html: true });
        });
        if (!top) return;
        let id = el.getAttribute("data-id") ?? "";
        if (!ID_RE.test(id) || ids.has(id)) {
          id = newId(ids);
          el.setAttribute("data-id", id);
        }
        ids.add(id);
        el.before(`${MARK}S`, { html: true });
      },
    })
    .transform(src);

  let head = "";
  const slides: Slide[] = [];
  const loose: string[] = [];
  let mode: "out" | "head" | "slide" = "out";
  let at = 0;
  for (const m of out.matchAll(/\u0001([HhSE])/g)) {
    const chunk = out.slice(at, m.index);
    at = m.index + 2;
    if (mode === "head") head += chunk;
    else if (mode === "slide") {
      const id = chunk.match(/^<section\b[^>]*?\sdata-id="([^"]*)"/i)?.[1] ?? newId(ids);
      slides.push({ id, html: chunk.trim() });
    } else loose.push(chunk);
    mode = m[1] === "H" ? "head" : m[1] === "S" ? "slide" : "out";
  }
  loose.push(out.slice(at));

  // The head: our own lines are written again by joinDeck; the deck's CSS is kept apart so agents can change it.
  let css = "";
  head = head
    .replace(/<style\b[^>]*\bdata-deck-css\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (_m, c: string) => ((css += (css ? "\n" : "") + c.trim()), ""))
    .replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi, "")
    .replace(/<meta\b[^>]*\bcharset\b[^>]*>/gi, "")
    .replace(/<meta\b[^>]*name=["']?viewport["']?[^>]*>/gi, "");
  head = head
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim())
    .join("\n");

  // Outside the slides, scripts and styles are kept; other text would be lost, so the caller is told.
  const rest = loose.join("");
  const kept = rest.match(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi) ?? [];
  const left = plain(
    rest
      .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<!doctype[^>]*>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  ).replace(/\s+/g, " ");

  return {
    deck: {
      title: plain(title),
      lang: /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(lang) ? lang : "en",
      theme: (THEMES as readonly string[]).includes(theme) ? (theme as Theme) : "paper",
      head,
      css,
      slides,
      tail: kept.map((s) => s.trim()).join("\n"),
    },
    dropped: left ? (left.length > 80 ? left.slice(0, 77) + "…" : left) : null,
  };
}

/** The deck as one HTML file: the form it is stored in. */
export function joinDeck(d: Deck): string {
  const parts = [
    "<!DOCTYPE html>",
    `<html lang="${escapeHtml(d.lang)}" data-theme="${d.theme}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(d.title)}</title>`,
    ...(d.head ? [d.head] : []),
    ...(d.css.trim() ? [`<style data-deck-css>\n${d.css.trim()}\n</style>`] : []),
    "</head>",
    "<body>",
    "",
    d.slides.map((s) => s.html).join("\n\n"),
    "",
    ...(d.tail ? [d.tail] : []),
    "</body>",
    "</html>",
    "",
  ];
  return parts.join("\n");
}

/** A slide's notes, layout and title, and its HTML without the notes. */
export function viewSlide(s: Slide): SlideView {
  const notes: string[] = [];
  let layout = "";
  let given = "";
  let heading = "";
  let first = "";
  let inHeading = false;
  let headed = false;
  let inNotes = 0;
  let depth = 0;
  const html = new HTMLRewriter()
    .on("section", {
      element(el) {
        if (depth++ === 0) {
          layout = el.getAttribute("data-layout") ?? "";
          given = el.getAttribute("data-title") ?? "";
        }
        el.onEndTag(() => void depth--);
      },
    })
    .on("aside.notes", {
      element(el) {
        notes.push("");
        inNotes++;
        el.onEndTag(() => void inNotes--);
        el.remove();
      },
      text(t) {
        notes[notes.length - 1] += t.text;
      },
    })
    .on("h1, h2", {
      element(el) {
        if (headed || inNotes) return;
        headed = inHeading = true;
        el.onEndTag(() => void (inHeading = false));
      },
      text(t) {
        if (inHeading) heading += t.text;
      },
    })
    .on("*", {
      element() {
        if (!inNotes && first.length < 120) first += " ";
      },
      text(t) {
        if (!inNotes && first.length < 120) first += t.text;
      },
    })
    .transform(s.html);
  const title = plain(given) || plain(heading) || plain(first).replace(/\s+/g, " ").slice(0, 80) || "Slide";
  return { id: s.id, hash: slideHash(s.html), layout: layout || "free", title: title.replace(/\s+/g, " "), html, notes: notes.map(plain).filter(Boolean).join("\n\n") };
}

/** The slide with its notes replaced (none when `notes` is empty). */
export function withNotes(s: Slide, notes: string): Slide {
  const bare = new HTMLRewriter().on("aside.notes", { element: (el) => void el.remove() }).transform(s.html);
  const text = notes.trim();
  if (!text) return { id: s.id, html: bare };
  const aside = `  <aside class="notes">${escapeHtml(text)}</aside>\n`;
  const end = bare.search(/<\/section\s*>\s*$/i);
  return { id: s.id, html: end < 0 ? bare + aside : `${bare.slice(0, end).trimEnd()}\n${aside}${bare.slice(end)}` };
}

/**
 * The pieces of text people can click and change on a slide: the outermost elements matching this, outside the
 * notes, counted in document order. The deck runtime counts them the same way (deck-runtime.ts), so a text edit
 * names its block by number.
 */
export const TEXT_BLOCKS = "h1, h2, h3, h4, h5, h6, p, li, td, th, dt, dd, figcaption, blockquote, pre, .big";

/** Each text block of a slide's HTML, as plain text, in order. */
export function textBlocks(html: string): string[] {
  const texts: string[] = [];
  let inside = 0;
  let notes = 0;
  new HTMLRewriter()
    .on("aside.notes", {
      element(el) {
        notes++;
        el.onEndTag(() => void notes--);
      },
    })
    .on(TEXT_BLOCKS, {
      element(el) {
        if (notes || inside) return;
        inside++;
        texts.push("");
        el.onEndTag(() => void inside--);
      },
    })
    .onDocument({
      text(t) {
        if (inside && !notes) texts[texts.length - 1] += t.text;
      },
    })
    .transform(html);
  return texts.map((t) => plain(t).replace(/\s+/g, " "));
}

/**
 * The slide with text block `block` holding `html` instead. `before` is the block's text as the person saw it:
 * if the stored slide doesn't have that text there (it is written in a way the browser reads differently, or it
 * changed), nothing is changed.
 */
export function setTextBlock(slideHtml: string, block: number, html: string, before: string): string {
  const texts = textBlocks(slideHtml);
  const now = texts[block];
  if (now === undefined || now !== before.replace(/\s+/g, " ").trim()) {
    throw new DeckEditError("That text isn't where it was on the slide, so nothing was changed. Reload the deck and edit it again.");
  }
  let k = -1;
  let inside = 0;
  let notes = 0;
  return new HTMLRewriter()
    .on("aside.notes", {
      element(el) {
        notes++;
        el.onEndTag(() => void notes--);
      },
    })
    .on(TEXT_BLOCKS, {
      element(el) {
        if (notes || inside) return;
        inside++;
        el.onEndTag(() => void inside--);
        if (++k === block) el.setInnerContent(html, { html: true });
      },
    })
    .transform(slideHtml);
}

/** What a person typed into a text block, as HTML that can't break out of it. */
function cleanInline(html: unknown, what: string): string {
  if (typeof html !== "string") throw new DeckEditError(`${what} needs html: the text block's new content.`);
  if (html.length > 20_000) throw new DeckEditError(`${what}: that text is too long for one block.`);
  if (/<\/?(script|style|section|aside|iframe|object|embed|link|meta|base)\b/i.test(html)) throw new DeckEditError(`${what}: only text and inline formatting can be typed into a slide.`);
  return html.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "").trim();
}

export type SlideChange = { id: string; change: "added" | "changed" | "removed" | "moved" };

/** Which slides differ between two versions of a deck, by slide id: in the newer one's order, removed ones last. */
export function slideChanges(older: { id: string; hash: string }[], newer: { id: string; hash: string }[]): SlideChange[] {
  const was = new Map(older.map((s, i) => [s.id, { hash: s.hash, i }]));
  const is = new Set(newer.map((s) => s.id));
  // The slides that moved: the fewest that, set aside, leave the rest in the same order (all but the longest
  // common run of the two orders). Moving one slide shifts the others' numbers, but only it moved.
  const stayed = inOrder(
    older.filter((s) => is.has(s.id)).map((s) => s.id),
    newer.filter((s) => was.has(s.id)).map((s) => s.id),
  );
  const out: SlideChange[] = [];
  for (const s of newer) {
    const w = was.get(s.id);
    if (!w) out.push({ id: s.id, change: "added" });
    else if (w.hash !== s.hash) out.push({ id: s.id, change: "changed" });
    else if (!stayed.has(s.id)) out.push({ id: s.id, change: "moved" });
  }
  for (const s of older) if (!is.has(s.id)) out.push({ id: s.id, change: "removed" });
  return out;
}

/** The ids in the longest subsequence the two orders share. */
function inOrder(a: string[], b: string[]): Set<string> {
  const n = a.length;
  const m = b.length;
  const t = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  const keep = new Set<string>();
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[i] === b[j]) {
      keep.add(a[i]!);
      i++;
      j++;
    } else if (t[i + 1]![j]! >= t[i]![j + 1]!) i++;
    else j++;
  }
  return keep;
}

export type DeckOp = {
  op: "insert" | "replace" | "delete" | "move" | "notes" | "css" | "set" | "text";
  id?: string;
  html?: string;
  /** For text: which text block on the slide (from 0), and its text as the person saw it before the change. */
  block?: number;
  was?: string;
  notes?: string;
  after?: string;
  before?: string;
  if_hash?: string;
  css?: string;
  title?: string;
  theme?: string;
};

/** Slides from an edit's HTML: one or more <section>s, with new ids where theirs are taken. */
function slidesFrom(html: unknown, taken: Set<string>, what: string): Slide[] {
  if (typeof html !== "string" || !html.trim()) throw new DeckEditError(`${what} needs html: one or more <section> slides.`);
  const { deck, dropped } = parseDeck(html, taken);
  if (!deck.slides.length) throw new DeckEditError(`${what}: ${NO_SLIDES}`);
  if (dropped) throw new DeckEditError(`${what}: text outside a <section> would be lost ("${dropped}"). Put it inside a slide.`);
  return deck.slides;
}

/** Applies ops in order to a copy of the deck, all or none. Returns the new deck and the ids of slides it changed. */
export function applyOps(deck: Deck, ops: DeckOp[]): { deck: Deck; changed: string[] } {
  if (!Array.isArray(ops) || !ops.length) throw new DeckEditError("No ops. Pass ops: a list of insert, replace, delete, move, notes, css or set.");
  const d: Deck = { ...deck, slides: [...deck.slides] };
  const changed = new Set<string>();
  const index = (id: unknown, what: string) => {
    const i = d.slides.findIndex((s) => s.id === id);
    if (i < 0) throw new DeckEditError(`${what}: no slide ${String(id)}. Read the deck again with read_deck for the current ids.`);
    return i;
  };
  const guard = (i: number, op: DeckOp, what: string) => {
    if (!op.if_hash) throw new DeckEditError(`${what} needs if_hash: the slide's hash from read_deck.`);
    const now = viewSlide(d.slides[i]!);
    if (now.hash !== op.if_hash) throw new DeckEditError(`Slide ${now.id} changed since you read it, so nothing was changed. This is the slide now; edit it again from here.`, now);
  };
  const place = (op: DeckOp, what: string) => {
    if (op.after && op.before) throw new DeckEditError(`${what}: pass after or before, not both.`);
    if (op.after) return index(op.after, what) + 1;
    if (op.before) return index(op.before, what);
    return d.slides.length;
  };
  ops.forEach((op, n) => {
    const what = `Op ${n + 1} (${String(op?.op)})`;
    const taken = () => new Set(d.slides.map((s) => s.id));
    switch (op?.op) {
      case "insert": {
        let add = slidesFrom(op.html, taken(), what);
        if (op.notes !== undefined) add = add.map((s, i) => (i === 0 ? withNotes(s, String(op.notes)) : s));
        d.slides.splice(place(op, what), 0, ...add);
        add.forEach((s) => changed.add(s.id));
        break;
      }
      case "replace": {
        const i = index(op.id, what);
        guard(i, op, what);
        const id = d.slides[i]!.id;
        const others = taken();
        others.delete(id);
        let add = slidesFrom(op.html, others, what);
        // The first new slide takes the old one's place and id, so links and comments stay on it.
        add[0] = { id, html: add[0]!.html.replace(/^(<section\b[^>]*?\sdata-id=")[^"]*(")/i, `$1${id}$2`) };
        const keep = viewSlide(d.slides[i]!).notes;
        const notes = op.notes !== undefined ? String(op.notes) : viewSlide(add[0]).notes || keep;
        add[0] = withNotes(add[0], notes);
        d.slides.splice(i, 1, ...add);
        add.forEach((s) => changed.add(s.id));
        break;
      }
      case "delete": {
        const i = index(op.id, what);
        guard(i, op, what);
        d.slides.splice(i, 1);
        changed.add(String(op.id));
        break;
      }
      case "move": {
        const i = index(op.id, what);
        if (op.after === op.id || op.before === op.id) throw new DeckEditError(`${what}: a slide can't move next to itself.`);
        const [s] = d.slides.splice(i, 1);
        d.slides.splice(place(op, what), 0, s!);
        changed.add(s!.id);
        break;
      }
      case "notes": {
        const i = index(op.id, what);
        guard(i, op, what);
        if (typeof op.notes !== "string") throw new DeckEditError(`${what} needs notes (empty to remove them).`);
        d.slides[i] = withNotes(d.slides[i]!, op.notes);
        changed.add(d.slides[i]!.id);
        break;
      }
      case "css":
        if (typeof op.css !== "string") throw new DeckEditError(`${what} needs css: the deck's whole CSS (empty to remove it).`);
        if (/<\/style/i.test(op.css)) throw new DeckEditError(`${what}: css can't contain </style>.`);
        d.css = op.css;
        break;
      case "text": {
        const i = index(op.id, what);
        guard(i, op, what);
        if (!Number.isInteger(op.block) || op.block! < 0) throw new DeckEditError(`${what} needs block: the text block's number on the slide.`);
        const html = setTextBlock(d.slides[i]!.html, op.block!, cleanInline(op.html, what), String(op.was ?? ""));
        // The edit has to leave the slide one slide, with its id: typed markup can't close it or add another.
        const { deck: again, dropped } = parseDeck(html, new Set(d.slides.filter((_, j) => j !== i).map((s) => s.id)));
        if (again.slides.length !== 1 || again.slides[0]!.id !== d.slides[i]!.id || dropped) throw new DeckEditError(`${what}: that text would break the slide.`);
        d.slides[i] = { id: d.slides[i]!.id, html };
        changed.add(d.slides[i]!.id);
        break;
      }
      case "set":
        if (op.title !== undefined) {
          if (!String(op.title).trim()) throw new DeckEditError(`${what}: a title can't be empty.`);
          d.title = String(op.title).trim().slice(0, 200);
        }
        if (op.theme !== undefined) {
          if (!(THEMES as readonly string[]).includes(String(op.theme))) throw new DeckEditError(`${what}: theme is ${THEMES.join(" or ")}.`);
          d.theme = op.theme as Theme;
        }
        break;
      default:
        throw new DeckEditError(`${what}: op is insert, replace, delete, move, notes, css, set or text.`);
    }
  });
  if (!d.slides.length) throw new DeckEditError("A deck can't be left with no slides. Delete the deck instead, or insert a slide.");
  if (d.slides.length > MAX_SLIDES) throw new DeckEditError(`Too many slides (limit ${MAX_SLIDES}).`);
  return { deck: d, changed: [...changed] };
}

/**
 * A deck ready to store: its slides parsed and joined back, every slide with an id. Refuses HTML with no slide.
 * `notice` says what was dropped, for the agent's reply.
 */
export function normalizeDeck(html: string, title?: string): { html: string; title: string; notice: string | null } {
  const { deck, dropped } = parseDeck(html);
  if (!deck.slides.length) throw new PublishError(NO_SLIDES);
  if (deck.slides.length > MAX_SLIDES) throw new PublishError(`Too many slides: ${deck.slides.length} (limit ${MAX_SLIDES}).`);
  if (title?.trim()) deck.title = title.trim().slice(0, 200);
  if (!deck.title) deck.title = viewSlide(deck.slides[0]!).title;
  return { html: joinDeck(deck), title: deck.title, notice: dropped ? `Text outside the slides was left out: "${dropped}". Put it inside a <section> to keep it.` : null };
}

export type DeckRead = {
  id: string;
  title: string;
  version: number;
  theme: Theme;
  css: string;
  head: string;
  slides: SlideView[];
};

/** A comment thread on a slide. `slide` is the slide's id; a thread whose slide was deleted keeps it. */
export type SlideThread = {
  id: string;
  slide: string;
  quote: string | null;
  resolved: boolean;
  resolved_by: string | null;
  comments: { id: string; by: string; markdown: string; at: string }[];
};

/** A person's edits after this long a pause start a new version. */
export const QUIET_MS = 10 * 60_000;

/** Decks for the API, agents and people: create, read, edit, versions and comments. Versions are published through Artifacts. */
export class Decks {
  constructor(
    private artifacts: Artifacts,
    private storage: Storage,
    private db: Db,
  ) {}

  async create(
    ws: WorkspaceId,
    input: { html: string; title?: string; theme?: string; css?: string; project?: string | null; tags?: string[]; note?: string | null },
    actor: Actor,
  ) {
    const { deck } = parseDeck(input.html);
    if (!deck.slides.length) throw new PublishError(NO_SLIDES);
    if (input.theme !== undefined) {
      if (!(THEMES as readonly string[]).includes(input.theme)) throw new PublishError(`theme is ${THEMES.join(" or ")}.`);
      deck.theme = input.theme as Theme;
    }
    if (input.css !== undefined) deck.css = input.css.replace(/<\/style/gi, "");
    const data = new TextEncoder().encode(joinDeck(deck));
    return this.artifacts.publish(ws, { kind: "deck", title: input.title, project: input.project, tags: input.tags, note: input.note ?? null, files: [{ path: "index.html", data }] }, actor);
  }

  /** The deck's latest version, or `version`. Null when there is no such deck here. */
  async read(ws: WorkspaceId, id: string, version?: number): Promise<(DeckRead & { entry: string; files: string[] }) | null> {
    const a = await this.artifacts.get(ws, id);
    if (!a || a.kind !== "deck") return null;
    const v = a.versions.find((x) => x.version === (version ?? a.latest_version));
    if (!v) throw new PublishError(`${a.id} has no version ${version}. The latest is ${a.latest_version}.`, 404);
    const raw = await this.storage.get(fileKey(a.id, v.version, v.entry));
    const { deck } = parseDeck(raw ? new TextDecoder().decode(raw) : "");
    return {
      id: a.id,
      title: a.title,
      version: v.version,
      theme: deck.theme,
      css: deck.css,
      head: deck.head,
      slides: deck.slides.map(viewSlide),
      entry: v.entry,
      files: v.files.map((f) => f.path),
    };
  }

  /**
   * Applies ops to the latest version and publishes the result as a new version, with the deck's other files kept.
   * With `person`, a person editing in the browser: their edits go into the version they have open, if they still
   * have one (see QUIET_MS), and otherwise start one, noted "Edits by <login>".
   */
  async edit(ws: WorkspaceId, id: string, ops: DeckOp[], actor: Actor, note?: string | null, opts: { person?: boolean } = {}) {
    const a = await this.artifacts.get(ws, id);
    if (!a || a.kind !== "deck") throw new PublishError(`No deck with id ${id}.`, 404);
    const v = a.versions[0]!;
    const raw = await this.storage.get(fileKey(a.id, v.version, v.entry));
    const { deck } = parseDeck(raw ? new TextDecoder().decode(raw) : "");
    const { deck: next, changed } = applyOps(deck, ops);
    const entry: UploadFile = { path: v.entry, data: new TextEncoder().encode(joinDeck(next)) };
    const title = next.title !== deck.title ? next.title : undefined;
    const by = opts.person && !actor.keyId ? actor.userId : undefined;
    if (by) {
      const r = await this.artifacts.amend(ws, a.id, entry, by, { quiet: QUIET_MS, title });
      if (r) return { id: a.id, version: r.version, created: false, changed, slides: next.slides.length, amended: true, views: next.slides.map(viewSlide) };
    }
    const files: UploadFile[] = [entry];
    for (const f of v.files) {
      if (f.path === v.entry) continue;
      const data = await this.storage.get(fileKey(a.id, v.version, f.path));
      if (data) files.push({ path: f.path, data });
    }
    const r = await this.artifacts.publish(ws, { id: a.id, title, note: note ?? (by ? `Edits by ${await this.author(actor)}` : null), files, openBy: by }, actor);
    return { ...r, changed, slides: next.slides.length, amended: false, views: next.slides.map(viewSlide) };
  }

  /** "Save version": the version a person has open gets their note, and their next edit starts a new one. */
  async saveVersion(ws: WorkspaceId, id: string, actor: Actor, note: string | null): Promise<{ version: number | null }> {
    if (!actor.userId) return { version: null };
    return { version: await this.artifacts.closeOpen(ws, id.toLowerCase(), actor.userId, note?.trim() || null) };
  }

  /** The slides of the latest `count` versions, each with what changed from the one before it. Newest first. */
  async history(ws: WorkspaceId, id: string, count = 20): Promise<{ version: number; changes: SlideChange[]; slides: { id: string; title: string }[] }[]> {
    const a = await this.artifacts.get(ws, id);
    if (!a || a.kind !== "deck") return [];
    const versions = a.versions.slice(0, count + 1);
    const read = await Promise.all(versions.map(async (v) => {
      const raw = await this.storage.get(fileKey(a.id, v.version, v.entry));
      return parseDeck(raw ? new TextDecoder().decode(raw) : "").deck.slides.map(viewSlide);
    }));
    return versions.slice(0, count).map((v, i) => {
      const older = read[i + 1];
      const titles = new Map([...(older ?? []), ...read[i]!].map((s) => [s.id, s.title]));
      // The first version (or the oldest one kept) has no "before": every slide is new.
      const changes = older ? slideChanges(older, read[i]!) : read[i]!.map((s) => ({ id: s.id, change: "added" as const }));
      return { version: v.version, changes, slides: changes.map((c) => ({ id: c.id, title: titles.get(c.id) ?? "Slide" })) };
    });
  }

  // ----- comments -----

  /** Who a comment is from: a person's login, or an agent's key name after "agent:". */
  private async author(actor: Actor): Promise<string> {
    if (actor.keyId) {
      // any-workspace: the key is the one the request was authenticated with, so it is in the deck's workspace.
      const [k] = await this.db.any`select label from api_keys where id = ${actor.keyId}`;
      return `agent:${k?.label ?? "agent"}`;
    }
    const [u] = await this.db`select login from users where id = ${actor.userId ?? 0}`;
    return u?.login ?? "someone";
  }

  private async deck(ws: WorkspaceId, id: string) {
    const [a] = await this.db.in(ws)`select id from artifacts where id = ${id.toLowerCase()} and workspace_id = ${ws} and kind = 'deck'`;
    if (!a) throw new PublishError(`No deck with id ${id}.`, 404);
    return a.id as string;
  }

  /** The deck's comment threads, oldest first; open ones only unless `resolved`. */
  async comments(ws: WorkspaceId, id: string, opts: { resolved?: boolean } = {}): Promise<SlideThread[]> {
    const deck = await this.deck(ws, id);
    const threads = await this.db.in(ws)`
      select id, slide, quote, resolved, resolved_by from deck_threads
      where artifact_id = ${deck} and workspace_id = ${ws} and (${!!opts.resolved} or not resolved) order by created_at, id`;
    if (!threads.length) return [];
    const comments = await this.db.in(ws)`
      select id, thread_id, author, body, created_at from deck_comments
      where workspace_id = ${ws} and thread_id = any(${this.db.array(threads.map((t: { id: string }) => t.id), "text")}) order by created_at, id`;
    return threads.map((t: { id: string; slide: string; quote: string | null; resolved: boolean; resolved_by: string | null }) => ({
      id: t.id,
      slide: t.slide,
      quote: t.quote,
      resolved: t.resolved,
      resolved_by: t.resolved_by,
      comments: comments
        .filter((c: { thread_id: string }) => c.thread_id === t.id)
        .map((c: { id: string; author: string; body: string; created_at: Date }) => ({ id: c.id, by: c.author, markdown: c.body, at: new Date(c.created_at).toISOString() })),
    }));
  }

  /** A new thread on a slide of the latest version. */
  async comment(ws: WorkspaceId, id: string, input: { slide: string; quote?: string; markdown: string }, actor: Actor): Promise<{ thread: string }> {
    const body = commentBody(input.markdown);
    const d = await this.read(ws, id);
    if (!d) throw new PublishError(`No deck with id ${id}.`, 404);
    const slide = d.slides.find((s) => s.id === input.slide);
    if (!slide) throw new DeckEditError(`No slide ${input.slide || "(none given)"} in ${d.id}. Read the deck with read_deck for the slide ids.`);
    const quote = input.quote?.trim() || null;
    if (quote && !viewSlide({ id: slide.id, html: slide.html }).html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").includes(quote)) {
      throw new DeckEditError(`"${quote}" isn't on slide ${slide.id}. Leave out quote to comment on the whole slide.`);
    }
    const thread = randomString(16);
    const by = await this.author(actor);
    await this.db.in(ws).begin(async (tx) => {
      await tx`insert into deck_threads (id, workspace_id, artifact_id, slide, quote) values (${thread}, ${ws}, ${d.id}, ${slide.id}, ${quote})`;
      await tx`insert into deck_comments (id, workspace_id, thread_id, author, body) values (${randomString(16)}, ${ws}, ${thread}, ${by}, ${body})`;
    });
    return { thread };
  }

  async reply(ws: WorkspaceId, id: string, thread: string, markdown: string, actor: Actor): Promise<void> {
    const body = commentBody(markdown);
    const t = await this.thread(ws, id, thread);
    const by = await this.author(actor);
    await this.db.in(ws).begin(async (tx) => {
      await tx`insert into deck_comments (id, workspace_id, thread_id, author, body) values (${randomString(16)}, ${ws}, ${t}, ${by}, ${body})`;
      await tx`update deck_threads set updated_at = now() where id = ${t} and workspace_id = ${ws}`;
    });
  }

  async resolve(ws: WorkspaceId, id: string, thread: string, resolved: boolean, actor: Actor): Promise<void> {
    const t = await this.thread(ws, id, thread);
    const by = resolved ? await this.author(actor) : null;
    await this.db.in(ws)`update deck_threads set resolved = ${resolved}, resolved_by = ${by}, updated_at = now() where id = ${t} and workspace_id = ${ws}`;
  }

  private async thread(ws: WorkspaceId, id: string, thread: string): Promise<string> {
    const deck = await this.deck(ws, id);
    const [t] = await this.db.in(ws)`select id from deck_threads where id = ${String(thread)} and artifact_id = ${deck} and workspace_id = ${ws}`;
    if (!t) throw new DeckEditError(`No comment thread ${thread} on ${deck}. List them with list_comments.`);
    return t.id;
  }
}

function commentBody(markdown: unknown): string {
  if (typeof markdown !== "string" || !markdown.trim()) throw new DeckEditError("Write the comment in `markdown`.");
  if (markdown.length > 10_000) throw new DeckEditError("That comment is too long (limit 10,000 characters).");
  return markdown.trim();
}
