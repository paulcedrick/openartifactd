import { useCallback, useEffect, useRef, useState } from "react";
import { useHydrated } from "@tanstack/react-router";
import { ChevronLeftIcon, ChevronRightIcon, MinusIcon, PauseIcon, PlayIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { DeckFrame, SANDBOX, SANDBOX_OWN_ORIGIN, channelName, deckKey, deckSrc, type SlideMeta } from "@/components/deck-view";
import { cn } from "@/lib/utils";
import type { ViewerProps } from "./viewer";

/**
 * The presenter window: the current slide, the next one, the speaker notes, a timer and the clock. Moving here moves
 * the audience's window (the viewer, usually full screen on the other display) and the other way round.
 */
export default function Presenter(props: ViewerProps) {
  const { artifact: a, frameUrl } = props;
  const sandbox = props.sealed ? SANDBOX : SANDBOX_OWN_ORIGIN;
  const [n, setN] = useState(props.slide ?? 1);
  const nRef = useRef(n);
  const [count, setCount] = useState(0);
  const countRef = useRef(0);
  const [slides, setSlides] = useState<SlideMeta[]>([]);
  const [size, setSize] = useState(22);
  const channel = useRef<BroadcastChannel | null>(null);
  const [linked, setLinked] = useState(false);

  const go = useCallback((k: number, from: "here" | "channel" = "here") => {
    const next = Math.max(1, Math.min(countRef.current || Infinity, k));
    nRef.current = next;
    setN(next);
    if (from === "here") channel.current?.postMessage({ type: "at", n: next });
  }, []);

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(channelName(a.id));
    channel.current = ch;
    ch.onmessage = (e: MessageEvent<{ type: string; n?: number }>) => {
      if (e.data?.type === "at" && typeof e.data.n === "number") {
        setLinked(true);
        go(e.data.n, "channel");
      }
    };
    // The audience window says where it is, and we follow. We don't announce our own slide on opening: after a
    // reload, ours is the one in the address, from when the window first opened, and would pull the audience back.
    ch.postMessage({ type: "hello" });
    return () => ch.close();
  }, [a.id, go]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.key === " " || e.key === "Enter") && e.target instanceof HTMLElement && e.target.closest("button")) return;
      const k = deckKey(e.key);
      if (k === "next") go(nRef.current + 1);
      else if (k === "prev") go(nRef.current - 1);
      else if (k === "first") go(1);
      else if (k === "last") go(countRef.current);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [go]);

  const onCurrent = useCallback(
    (m: { type: string; count?: number; slides?: SlideMeta[]; key?: string }) => {
      if (m.type === "ready") {
        countRef.current = m.count ?? 0;
        setCount(m.count ?? 0);
        setSlides(m.slides ?? []);
      } else if (m.type === "key" && m.key) {
        const k = deckKey(m.key);
        if (k === "next") go(nRef.current + 1);
        else if (k === "prev") go(nRef.current - 1);
      }
    },
    [go],
  );

  const timer = useTimer();
  const notes = slides[n - 1]?.notes;
  const last = count > 0 && n >= count;

  return (
    <div className="dark flex h-svh flex-col bg-stone-950 text-stone-100">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-white/10 px-4">
        <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">
          {a.title} <span className="font-normal text-stone-400">· Presenter view</span>
        </h1>
        <span role="status" className={cn("text-xs", linked ? "text-teal-300" : "text-stone-400")}>
          {linked ? "In step with the audience window" : "Open the deck and press Present: it follows this window"}
        </span>
        <span className="font-mono text-sm text-stone-300 tabular-nums" aria-label="Time now">
          {timer.clock}
        </span>
      </header>
      <main className="grid min-h-0 flex-1 gap-4 p-4 lg:grid-cols-[minmax(0,1.7fr)_minmax(320px,1fr)]">
        <section aria-label={`Slide ${n} of ${count}`} className="flex min-h-0 flex-col gap-2">
          <div className="flex items-baseline justify-between text-xs tracking-wide text-stone-400 uppercase">
            <span>Now</span>
            <span className="font-mono normal-case tabular-nums" aria-live="polite">
              {n} / {count || "…"}
            </span>
          </div>
          <div className="relative aspect-video max-h-full w-full overflow-hidden rounded-lg bg-black ring-2 ring-teal-400/70">
            <DeckFrame src={deckSrc(frameUrl, { thumb: 1, slide: n })} n={n} sandbox={sandbox} onMessage={onCurrent} title={`Slide ${n}`} />
          </div>
          <div className="mt-1 flex items-center gap-2">
            <Button variant="secondary" onClick={() => go(n - 1)} disabled={n <= 1} aria-label="Previous slide">
              <ChevronLeftIcon />
              Back
            </Button>
            <Button onClick={() => go(n + 1)} disabled={last} aria-label="Next slide" className="flex-1">
              Next
              <ChevronRightIcon />
            </Button>
          </div>
        </section>
        <aside className="flex min-h-0 flex-col gap-4">
          <div className="flex flex-col gap-2">
            <span className="text-xs tracking-wide text-stone-400 uppercase">Next</span>
            <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-black">
              <div className={cn("size-full", last && "invisible")}>
                <DeckFrame src={deckSrc(frameUrl, { thumb: 1, slide: count ? Math.min(n + 1, count) : n + 1 })} n={count ? Math.min(n + 1, count) : n + 1} sandbox={sandbox} title="Next slide" interactive={false} />
              </div>
              {last && <p className="absolute inset-0 grid place-items-center text-sm text-stone-400">End of the deck</p>}
            </div>
          </div>
          <div className="flex items-center gap-2 rounded-lg bg-white/5 px-3 py-2">
            <span className="font-mono text-2xl font-semibold tabular-nums" aria-label="Time presenting">
              {timer.elapsed}
            </span>
            <span className="flex-1" />
            <Button variant="ghost" size="icon-sm" aria-label={timer.running ? "Pause the timer" : "Start the timer"} onClick={timer.toggle} className="text-stone-300 hover:bg-white/10">
              {timer.running ? <PauseIcon /> : <PlayIcon />}
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label="Restart the timer" onClick={timer.reset} className="text-stone-300 hover:bg-white/10">
              <RotateCcwIcon />
            </Button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            <div className="flex items-center justify-between">
              <h2 className="text-xs tracking-wide text-stone-400 uppercase">Notes</h2>
              <span className="flex items-center gap-1">
                <Button variant="ghost" size="icon-xs" aria-label="Smaller notes" onClick={() => setSize((s) => Math.max(14, s - 2))} className="text-stone-300 hover:bg-white/10">
                  <MinusIcon />
                </Button>
                <Button variant="ghost" size="icon-xs" aria-label="Larger notes" onClick={() => setSize((s) => Math.min(40, s + 2))} className="text-stone-300 hover:bg-white/10">
                  <PlusIcon />
                </Button>
              </span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto rounded-lg bg-white/5 p-4 leading-relaxed whitespace-pre-wrap" style={{ fontSize: size }}>
              {notes ? notes : <span className="text-stone-500">No notes on this slide.</span>}
            </div>
          </div>
          <p className="text-xs text-stone-500">
            <Kbd>←</Kbd> <Kbd>→</Kbd> or a clicker move both windows.
          </p>
        </aside>
      </main>
    </div>
  );
}

/** Time since the presenter window opened (pausable), and the clock. */
function useTimer() {
  const hydrated = useHydrated();
  const [now, setNow] = useState(() => Date.now());
  const [start, setStart] = useState(() => Date.now());
  const [pausedAt, setPausedAt] = useState<number | null>(null);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const ms = (pausedAt ?? now) - start;
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (x: number) => String(x).padStart(2, "0");
  return {
    elapsed: `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ""}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`,
    // Only in the browser: the server doesn't know the presenter's time zone.
    clock: hydrated ? new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "",
    running: pausedAt === null,
    toggle: () => {
      if (pausedAt === null) setPausedAt(Date.now());
      else {
        setStart((x) => x + (Date.now() - pausedAt));
        setPausedAt(null);
      }
    },
    reset: () => {
      setStart(Date.now());
      setNow(Date.now());
      setPausedAt(null);
    },
  };
}
