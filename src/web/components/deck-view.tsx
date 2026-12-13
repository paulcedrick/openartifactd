import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon, GitCompareArrowsIcon, LayoutGridIcon, LinkIcon, MessageSquareIcon, MonitorPlayIcon, PencilIcon, PlayIcon, PresentationIcon, PrinterIcon, RectangleHorizontalIcon, SmartphoneIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { copyText } from "@/components/copy-button";
import { cn } from "@/lib/utils";
import { SaveVersion } from "@/components/save-version";
import { ConflictDialog, DeckCompare, DeleteSlideDialog, NotesBox, SaveStatus, TileMenu, type DeckEdits, type LiveSlide, type TextEdit } from "@/components/deck-edit";

// A deck is a page that the content host serves with a small runtime (src/deck-runtime.ts). The runtime draws one
// slide at a time and talks to us with postMessage: "ready" (slides, notes, overflow), "at", "key", "open". The
// viewer keeps the slide number, the keys and the views; the presenter window follows over a BroadcastChannel,
// which both app windows share. Every frame is made here: the content host lets only the app frame a page.

// With wildcard pages each page has its own origin, so it may keep it (and its storage). Sealed pages may not.
export const SANDBOX_OWN_ORIGIN = "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";
export const SANDBOX = SANDBOX_OWN_ORIGIN.replace(" allow-same-origin", "");

export type SlideMeta = { id?: string; title: string; notes: string; layout: string };
export type DeckView = "slides" | "grid" | "phone" | "compare";

/** The deck's address with view settings: slide, thumb (no keys), all (stacked), notes. */
export const deckSrc = (frameUrl: string, params: Record<string, string | number>) => `${frameUrl}?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))}`;

type Msg = { deck: 1; type: string; n?: number; count?: number; slides?: SlideMeta[]; overflow?: number[]; key?: string; on?: boolean } & Partial<TextEdit>;

/**
 * One frame of the deck. Sends "go" whenever `n` changes (and again once the frame is ready), turns edit mode on and
 * off with `editing`, and hands on its messages.
 */
export function DeckFrame({
  src,
  n,
  sandbox,
  onMessage,
  title,
  className,
  interactive = true,
  editing = false,
}: {
  src: string;
  n?: number;
  sandbox: string;
  onMessage?: (m: Msg) => void;
  title: string;
  className?: string;
  interactive?: boolean;
  editing?: boolean;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const nRef = useRef(n);
  nRef.current = n;
  const editRef = useRef(editing);
  editRef.current = editing;
  const on = useRef(onMessage);
  on.current = onMessage;
  // The address stays the one the frame was made with: later slides go by message, so the deck isn't loaded again.
  const [first] = useState(src);
  useEffect(() => {
    const listen = (e: MessageEvent) => {
      if (!ref.current || e.source !== ref.current.contentWindow) return;
      const m = e.data as Msg;
      if (!m || m.deck !== 1 || typeof m.type !== "string") return;
      if (m.type === "ready" && nRef.current !== undefined && m.n !== nRef.current) ref.current.contentWindow?.postMessage({ type: "go", n: nRef.current }, "*");
      if (m.type === "ready" && editRef.current) ref.current.contentWindow?.postMessage({ type: "edit", on: true }, "*");
      on.current?.(m);
    };
    window.addEventListener("message", listen);
    // The frame may have loaded before this page's script ran, and said "ready" to no one: ask again.
    ref.current?.contentWindow?.postMessage({ type: "hello" }, "*");
    return () => window.removeEventListener("message", listen);
  }, []);
  useEffect(() => {
    if (n !== undefined) ref.current?.contentWindow?.postMessage({ type: "go", n }, "*");
  }, [n]);
  useEffect(() => {
    if (interactive) ref.current?.contentWindow?.postMessage({ type: "edit", on: editing }, "*");
  }, [editing, interactive]);
  return (
    <iframe
      ref={ref}
      src={first}
      title={title}
      sandbox={sandbox}
      referrerPolicy="no-referrer"
      allow="fullscreen"
      tabIndex={interactive ? undefined : -1}
      aria-hidden={interactive ? undefined : true}
      loading={interactive ? undefined : "lazy"}
      className={cn("block size-full border-0", !interactive && "pointer-events-none", className)}
    />
  );
}

/** Whether a key press belongs to something else on the screen: typing, a menu or a dialog. */
const busy = (t: EventTarget | null) => t instanceof Element && !!t.closest("input, textarea, select, [contenteditable], [role=menu], [role=dialog], [role=alertdialog], [role=listbox]");

/** What a key does in a deck; null when it does nothing. */
export function deckKey(k: string): "next" | "prev" | "first" | "last" | "present" | "presenter" | "grid" | "edit" | "escape" | null {
  if (k === "ArrowRight" || k === "ArrowDown" || k === "PageDown" || k === " ") return "next";
  if (k === "ArrowLeft" || k === "ArrowUp" || k === "PageUp") return "prev";
  if (k === "Home") return "first";
  if (k === "End") return "last";
  if (k === "f" || k === "F") return "present";
  if (k === "s" || k === "S") return "presenter";
  if (k === "g" || k === "G") return "grid";
  if (k === "e" || k === "E") return "edit";
  if (k === "Escape") return "escape";
  return null;
}

export const channelName = (id: string) => `oa-deck:${id}`;
type Sync = { type: "at"; n: number } | { type: "hello" };

/** The deck's state in the viewer: slide number, views, Present, and the presenter window kept in step. */
export function useDeck(o: {
  on: boolean;
  id: string;
  frameUrl: string;
  start: number;
  link: string;
  version: number | null;
  narrow: boolean;
  /** Whether this is the version people edit (the latest). */
  canEdit?: boolean;
  /** Text typed on a slide in edit mode. */
  onText?: (t: TextEdit) => void;
}) {
  const [n, setN] = useState(o.start);
  const nRef = useRef(n);
  const [count, setCount] = useState(0);
  const [slides, setSlides] = useState<SlideMeta[]>([]);
  const [overflow, setOverflow] = useState<number[]>([]);
  const [view, setView] = useState<DeckView>("slides");
  const [presenting, setPresenting] = useState(false);
  // Edit mode: text on the slide can be clicked and typed in. `typing` while a piece of it has focus.
  const [editing, setEditingState] = useState(false);
  const [typing, setTyping] = useState(false);
  const canEdit = !!o.canEdit && !o.narrow;
  const setEditing = useCallback((on: boolean) => {
    setEditingState(on);
    if (on) setView("slides");
  }, []);
  useEffect(() => {
    if (!canEdit) setEditingState(false);
  }, [canEdit]);
  const onText = useRef(o.onText);
  onText.current = o.onText;
  const stage = useRef<HTMLDivElement>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const countRef = useRef(0);
  countRef.current = count;

  const go = useCallback(
    (k: number, from: "here" | "channel" = "here") => {
      const max = countRef.current || Infinity;
      const next = Math.max(1, Math.min(max, k));
      nRef.current = next;
      setN(next);
      if (from === "here") channel.current?.postMessage({ type: "at", n: next } satisfies Sync);
      // The address names the slide, so a copied or reloaded link opens it. Not through the router: that would load the page again.
      const url = new URL(window.location.href);
      if (next === 1) url.searchParams.delete("slide");
      else url.searchParams.set("slide", String(next));
      window.history.replaceState(window.history.state, "", url);
    },
    [],
  );

  // On a phone the slides read best stacked, like a page.
  useEffect(() => setView(o.narrow ? "phone" : "slides"), [o.narrow]);

  useEffect(() => {
    if (!o.on || typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(channelName(o.id));
    channel.current = ch;
    ch.onmessage = (e: MessageEvent<Sync>) => {
      if (e.data?.type === "at" && typeof e.data.n === "number") go(e.data.n, "channel");
      else if (e.data?.type === "hello") ch.postMessage({ type: "at", n: nRef.current } satisfies Sync);
    };
    return () => {
      ch.close();
      channel.current = null;
    };
  }, [o.on, o.id, go]);

  const present = useCallback(async (on: boolean) => {
    if (on) {
      setView("slides");
      setPresenting(true);
      try {
        await stage.current?.requestFullscreen();
      } catch {
        // Without full screen (an iPhone), the slides still fill the window.
      }
    } else {
      setPresenting(false);
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    }
  }, []);
  useEffect(() => {
    const left = () => !document.fullscreenElement && setPresenting(false);
    document.addEventListener("fullscreenchange", left);
    return () => document.removeEventListener("fullscreenchange", left);
  }, []);

  const openPresenter = useCallback(() => {
    const url = `/a/${o.id}/present?${new URLSearchParams({ ...(o.version ? { v: String(o.version) } : {}), slide: String(nRef.current) })}`;
    const w = window.open(url, `oa-present-${o.id}`, "popup,width=1280,height=760");
    if (!w) toast.error("The browser blocked the presenter window. Allow pop-ups for this site, then press S again.");
  }, [o.id, o.version]);

  const print = useCallback(() => {
    setView("slides");
    // The deck prints itself: its own print CSS puts one slide on each page.
    setTimeout(() => {
      const f = stage.current?.querySelector("iframe");
      f?.contentWindow?.postMessage({ type: "print" }, "*");
    }, 50);
  }, []);

  const copySlideLink = useCallback(() => copyText(`${o.link}${o.link.includes("?") ? "&" : "?"}slide=${nRef.current}`, `Link to slide ${nRef.current} copied`), [o.link]);

  const editingRef = useRef(editing);
  editingRef.current = editing;
  const act = useCallback(
    (k: string) => {
      const a = deckKey(k);
      if (a === "next") go(nRef.current + 1);
      else if (a === "prev") go(nRef.current - 1);
      else if (a === "first") go(1);
      else if (a === "last") go(countRef.current);
      else if (a === "present") void present(!document.fullscreenElement);
      else if (a === "presenter") openPresenter();
      else if (a === "grid") setView((v) => (v === "grid" ? "slides" : "grid"));
      else if (a === "edit") {
        if (!canEdit) return false;
        setEditing(!editingRef.current);
      } else if (a === "escape") setView((v) => (v === "phone" && o.narrow ? v : "slides"));
      return a !== null;
    },
    [go, present, openPresenter, o.narrow, canEdit, setEditing],
  );

  useEffect(() => {
    if (!o.on) return;
    const down = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || busy(e.target)) return;
      // Space and Enter press a focused button; leave them to it.
      if ((e.key === " " || e.key === "Enter") && e.target instanceof HTMLElement && e.target.closest("button, a")) return;
      if (act(e.key)) e.preventDefault();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [act, o.on]);

  const onMessage = useCallback(
    (m: Msg) => {
      if (m.type === "ready") {
        countRef.current = m.count ?? 0;
        setCount(m.count ?? 0);
        setSlides(m.slides ?? []);
        setOverflow(m.overflow ?? []);
        if (nRef.current > (m.count ?? 0)) go(m.count ?? 1);
      } else if (m.type === "overflow") setOverflow(m.overflow ?? []);
      else if (m.type === "key" && m.key) act(m.key);
      else if (m.type === "slides" && m.slides) setSlides(m.slides);
      else if (m.type === "editing") setTyping(!!m.on);
      else if (m.type === "text" && typeof m.id === "string" && typeof m.block === "number" && typeof m.html === "string") onText.current?.({ id: m.id, block: m.block, html: m.html, was: String(m.was ?? "") });
    },
    [act, go],
  );
  const onPhoneMessage = useCallback(
    (m: Msg) => {
      if (m.type === "ready" && !countRef.current) {
        countRef.current = m.count ?? 0;
        setCount(m.count ?? 0);
        setSlides(m.slides ?? []);
      } else if (m.type === "open" && m.n) {
        setView("slides");
        go(m.n);
      }
    },
    [go],
  );

  return { n, count, slides, overflow, view, setView, presenting, present, openPresenter, print, copySlideLink, go, stage, onMessage, onPhoneMessage, editing, setEditing, typing, canEdit };
}
export type Deck = ReturnType<typeof useDeck>;

/** The deck's part of the top bar: back, counter, forward, Edit, Present, and the deck menu. */
export function DeckControls({ deck, edits, id, versions }: { deck: Deck; edits?: DeckEdits; id: string; versions: number }) {
  const { n, count, view } = deck;
  return (
    <>
      <div className="flex shrink-0 items-center max-sm:hidden" role="group" aria-label="Slides">
        <Button variant="ghost" size="icon-sm" aria-label="Previous slide" disabled={n <= 1} onClick={() => deck.go(n - 1)} className="text-muted-foreground">
          <ChevronLeftIcon />
        </Button>
        <span className="min-w-12 text-center font-mono text-[13px] tabular-nums" aria-live="polite" aria-label={`Slide ${n} of ${count || "…"}`}>
          {n} / {count || "…"}
        </span>
        <Button variant="ghost" size="icon-sm" aria-label="Next slide" disabled={!!count && n >= count} onClick={() => deck.go(n + 1)} className="text-muted-foreground">
          <ChevronRightIcon />
        </Button>
      </div>
      {deck.canEdit && edits && (
        <>
          {deck.editing && <SaveStatus status={edits.status} />}
          {deck.editing && <SaveVersion id={id} kind="deck" size="sm" className="h-7 max-md:hidden" />}
          <Tooltip>
            <TooltipTrigger
              render={<Button variant={deck.editing ? "secondary" : "ghost"} size="sm" aria-pressed={deck.editing} onClick={() => deck.setEditing(!deck.editing)} className="h-7 shrink-0 aria-pressed:bg-primary/10 aria-pressed:text-primary" />}
            >
              <PencilIcon />
              {deck.editing ? "Done" : "Edit"}
            </TooltipTrigger>
            <TooltipContent>{deck.editing ? "Stop editing (E)" : "Edit text, notes and slides (E)"}</TooltipContent>
          </Tooltip>
        </>
      )}
      <Tooltip>
        <TooltipTrigger render={<Button size="sm" onClick={() => void deck.present(true)} aria-label="Present" className="h-7 shrink-0 max-sm:size-9 max-sm:px-0" />}>
          <PlayIcon />
          <span className="max-sm:hidden">Present</span>
        </TooltipTrigger>
        <TooltipContent>Full screen (F)</TooltipContent>
      </Tooltip>
      <DropdownMenu>
        <DropdownMenuTrigger aria-label="Slides menu" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "h-7 shrink-0 gap-1 px-1.5 text-muted-foreground aria-expanded:bg-muted max-sm:size-9")}>
          <PresentationIcon />
          <span className="max-lg:hidden">Slides</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={deck.openPresenter}>
              <MonitorPlayIcon />
              Presenter view
              <DropdownMenuShortcut>S</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => deck.setView(view === "grid" ? "slides" : "grid")}>
              {view === "grid" ? <RectangleHorizontalIcon /> : <LayoutGridIcon />}
              {view === "grid" ? "Back to the slide" : deck.canEdit ? "Slide grid: reorder, duplicate, delete" : "Slide grid"}
              <DropdownMenuShortcut>G</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => deck.setView(view === "phone" ? "slides" : "phone")}>
              {view === "phone" ? <RectangleHorizontalIcon /> : <SmartphoneIcon />}
              {view === "phone" ? "One slide at a time" : "Read as a list, with notes"}
            </DropdownMenuItem>
            {versions > 1 && (
              <DropdownMenuItem onClick={() => deck.setView(view === "compare" ? "slides" : "compare")}>
                <GitCompareArrowsIcon />
                {view === "compare" ? "Back to the slide" : "Compare versions"}
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={deck.print}>
            <PrinterIcon />
            Download PDF
          </DropdownMenuItem>
          <DropdownMenuItem onClick={deck.copySlideLink}>
            <LinkIcon />
            Copy link to slide {n}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

/**
 * The deck itself: one slide, the grid, the stacked list, or two versions compared. Present makes the slide area
 * full screen. While editing, the slide's notes sit under it.
 */
export function DeckBody({
  deck,
  frameUrl,
  sealed,
  title,
  start,
  edits,
  comments,
  compare,
}: {
  deck: Deck;
  frameUrl: string;
  sealed?: boolean;
  title: string;
  start: number;
  edits?: DeckEdits;
  /** Open comment threads per slide id, for the grid. */
  comments?: Map<string, number>;
  compare?: { id: string; versions: number[]; from: number; to: number };
}) {
  const sandbox = sealed ? SANDBOX : SANDBOX_OWN_ORIGIN;
  const { view, presenting } = deck;
  const rev = edits?.rev ?? 0;
  // The slide on screen stays on screen when slides are added, moved or deleted before it.
  const here = useRef<string | undefined>(undefined);
  const slides = edits?.slides;
  useEffect(() => {
    if (!slides) return;
    const i = here.current ? slides.findIndex((s) => s.id === here.current) : -1;
    if (i >= 0 && i + 1 !== deck.n) deck.go(i + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slides]);
  useEffect(() => {
    here.current = slides?.[deck.n - 1]?.id;
  }, [deck.n, slides]);
  // After a change to the slides' order or number the frame loads again, at the slide on screen.
  const [first] = useState(start);
  const at = rev ? deck.n : first;
  return (
    <div className="relative flex min-w-0 flex-1 flex-col">
      <div className={cn("relative flex min-h-0 flex-1 flex-col", view !== "slides" && "invisible absolute inset-0")}>
        <div ref={deck.stage} className={cn("relative flex-1 bg-muted/60", presenting && "fixed inset-0 z-50 bg-black")}>
          <DeckFrame key={rev} src={deckSrc(frameUrl, { slide: at, ...(rev ? { r: rev } : {}) })} n={deck.n} sandbox={sandbox} onMessage={deck.onMessage} title={title} editing={deck.editing && !presenting} />
          {presenting && <PresentHint deck={deck} />}
          {deck.editing && !presenting && (
            <p className="pointer-events-none absolute inset-x-0 top-2 flex justify-center px-2" aria-live="polite">
              <span className="rounded-full bg-foreground/80 px-3 py-1 text-xs text-background shadow">
                {deck.typing ? "Enter saves · Shift+Enter adds a line · Esc puts it back" : "Click any text on the slide to change it"}
              </span>
            </p>
          )}
        </div>
        {deck.editing && !presenting && edits && <NotesBox slide={edits.slides[deck.n - 1]} n={deck.n} edits={edits} />}
      </div>
      {view === "grid" && <SlideGrid key={rev} deck={deck} frameUrl={frameUrl} sandbox={sandbox} edits={deck.canEdit ? edits : undefined} comments={comments} rev={rev} />}
      {view === "phone" && (
        <div className="flex flex-1 justify-center overflow-hidden bg-muted/60 sm:p-4">
          <div className="h-full w-full sm:w-[390px] sm:overflow-hidden sm:rounded-[10px] sm:shadow-[0_1px_3px_rgba(0,0,0,.08)]">
            <DeckFrame key={rev} src={deckSrc(frameUrl, { all: 1, notes: 1, ...(rev ? { r: rev } : {}) })} sandbox={sandbox} onMessage={deck.onPhoneMessage} title={`${title}: every slide, with notes`} />
          </div>
        </div>
      )}
      {view === "compare" && compare && (
        <DeckCompare id={compare.id} versions={compare.versions} start={{ from: compare.from, to: compare.to }} sandbox={sandbox} Frame={(p) => <DeckFrame {...p} />} onClose={() => deck.setView("slides")} />
      )}
      {edits && <ConflictDialog edits={edits} />}
    </div>
  );
}

/** A quiet bar at the bottom while presenting, for a mouse or a touch screen; keys and clickers need none of it. */
function PresentHint({ deck }: { deck: Deck }) {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    let t = setTimeout(() => setShown(false), 2500);
    const wake = () => {
      setShown(true);
      clearTimeout(t);
      t = setTimeout(() => setShown(false), 2500);
    };
    window.addEventListener("mousemove", wake);
    return () => {
      clearTimeout(t);
      window.removeEventListener("mousemove", wake);
    };
  }, []);
  return (
    <div className={cn("absolute inset-x-0 bottom-4 flex justify-center transition-opacity", shown ? "opacity-100" : "pointer-events-none opacity-0")}>
      <div className="flex items-center gap-1 rounded-full bg-black/70 px-2 py-1 text-white shadow-lg">
        <Button variant="ghost" size="icon-sm" aria-label="Previous slide" onClick={() => deck.go(deck.n - 1)} className="text-white hover:bg-white/15 hover:text-white">
          <ChevronLeftIcon />
        </Button>
        <span className="min-w-14 text-center font-mono text-[13px] tabular-nums">
          {deck.n} / {deck.count}
        </span>
        <Button variant="ghost" size="icon-sm" aria-label="Next slide" onClick={() => deck.go(deck.n + 1)} className="text-white hover:bg-white/15 hover:text-white">
          <ChevronRightIcon />
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void deck.present(false)} className="h-7 text-white hover:bg-white/15 hover:text-white">
          Exit (Esc)
        </Button>
      </div>
    </div>
  );
}

/**
 * Every slide as a tile; a slide whose content runs past its bottom is marked. On the version people edit, tiles
 * can be dragged to a new place, and each has a menu to duplicate, add after, move or delete.
 */
function SlideGrid({ deck, frameUrl, sandbox, edits, comments, rev }: { deck: Deck; frameUrl: string; sandbox: string; edits?: DeckEdits; comments?: Map<string, number>; rev: number }) {
  const tiles = Array.from({ length: deck.count }, (_, i) => i + 1);
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => current.current?.focus({ preventScroll: false }), []);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; side: "before" | "after" } | null>(null);
  const [deleting, setDeleting] = useState<{ slide: LiveSlide; n: number } | null>(null);
  const editable = !!edits && edits.slides.length === deck.count;
  return (
    <div className="flex-1 overflow-y-auto bg-muted/60 p-4 lg:p-6">
      {editable && <p className="mx-auto mb-3 max-w-[1400px] text-[13px] text-muted-foreground">Drag a slide to move it. Its ⋯ menu duplicates, adds a slide after it, or deletes it.</p>}
      <ol aria-label="Slides" className="mx-auto grid max-w-[1400px] grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4 lg:gap-5">
        {tiles.map((i) => {
          const m = deck.slides[i - 1];
          const s = editable ? edits!.slides[i - 1] : undefined;
          const over = deck.overflow.includes(i);
          const open = s ? (comments?.get(s.id) ?? 0) : m?.id ? (comments?.get(m.id) ?? 0) : 0;
          const mark = s && drop?.id === s.id && dragging !== s.id ? drop.side : null;
          return (
            <li
              key={s?.id ?? i}
              className={cn("group/tile relative", dragging === s?.id && "opacity-40")}
              draggable={!!s}
              onDragStart={(e) => {
                if (!s) return;
                setDragging(s.id);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", s.id);
              }}
              onDragEnd={() => {
                setDragging(null);
                setDrop(null);
              }}
              onDragOver={(e) => {
                if (!s || !dragging) return;
                e.preventDefault();
                const r = e.currentTarget.getBoundingClientRect();
                setDrop({ id: s.id, side: e.clientX < r.left + r.width / 2 ? "before" : "after" });
              }}
              onDrop={(e) => {
                e.preventDefault();
                const from = dragging;
                setDragging(null);
                setDrop(null);
                if (!s || !from || from === s.id || !drop) return;
                void edits!.move(from, drop.side === "before" ? { before: s.id } : { after: s.id });
              }}
            >
              {mark && <span aria-hidden="true" className={cn("absolute top-1.5 bottom-10 w-1 rounded-full bg-primary", mark === "before" ? "-left-2.5 lg:-left-3" : "-right-2.5 lg:-right-3")} />}
              <button
                ref={i === deck.n ? current : undefined}
                type="button"
                onClick={() => {
                  deck.go(i);
                  deck.setView("slides");
                }}
                aria-current={i === deck.n ? "true" : undefined}
                aria-label={`Slide ${i}: ${m?.title ?? ""}${over ? " (content runs past the bottom)" : ""}${open ? ` (${open} open comment${open === 1 ? "" : "s"})` : ""}`}
                className="flex w-full flex-col gap-2 rounded-xl p-1.5 text-left outline-none hover:bg-card focus-visible:ring-3 focus-visible:ring-ring/50 aria-current:bg-card aria-current:ring-2 aria-current:ring-primary"
              >
                <span className="relative block aspect-video overflow-hidden rounded-lg bg-card shadow-[0_1px_3px_rgba(0,0,0,.1)]">
                  <DeckFrame src={deckSrc(frameUrl, { thumb: 1, slide: i, ...(rev ? { r: rev } : {}) })} sandbox={sandbox} title="" interactive={false} />
                </span>
                <span className="flex items-start gap-2 px-0.5 text-[13px]">
                  <b className="w-5 shrink-0 font-mono text-muted-foreground tabular-nums">{i}</b>
                  <span className="line-clamp-2 min-w-0 flex-1 font-medium">{m?.title}</span>
                </span>
                <span className="flex flex-wrap gap-1 px-0.5 pl-7.5 text-[11px]">
                  {m && <span className="rounded-md bg-secondary px-1.5 py-0.5 text-muted-foreground">{m.layout}</span>}
                  {over && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-1.5 py-0.5 font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-100">
                      <TriangleAlertIcon className="size-3" />
                      Overflows
                    </span>
                  )}
                  {m?.notes && <span className="rounded-md bg-secondary px-1.5 py-0.5 text-muted-foreground">notes</span>}
                  {open > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-1.5 py-0.5 font-medium text-primary">
                      <MessageSquareIcon className="size-3" />
                      {open}
                    </span>
                  )}
                </span>
              </button>
              {s && <TileMenu i={i} count={deck.count} slide={s} edits={edits!} onDelete={() => setDeleting({ slide: s, n: i })} />}
            </li>
          );
        })}
      </ol>
      {edits && <DeleteSlideDialog slide={deleting?.slide ?? null} n={deleting?.n ?? 0} onClose={() => setDeleting(null)} edits={edits} />}
    </div>
  );
}

/** Small screen wrapper used by the presenter: a 16:9 box. */
export function SlideBox({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("relative aspect-video w-full overflow-hidden rounded-lg bg-black", className)}>{children}</div>;
}
