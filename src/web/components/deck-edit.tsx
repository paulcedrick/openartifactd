import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { CheckIcon, CircleAlertIcon, CopyPlusIcon, EllipsisIcon, LoaderCircleIcon, MessageSquareIcon, MoveLeftIcon, MoveRightIcon, PlusIcon, RotateCcwIcon, Trash2Icon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { AgentAvatar } from "@/components/bits";
import { deckComment, deckCompare, deckHistory, editDeck, type DeckData } from "@/server/data";
import type { DeckOp, SlideChange, SlideThread } from "../../decks.ts";
import { ago } from "@/lib/format";
import { cn } from "@/lib/utils";

// People's edits to a deck. Text is typed on the slide itself (the runtime in the deck's frame sends each change);
// notes, the grid's moves and comments are made here. Each change is saved at once, one after another, against the
// slide's hash: if someone changed that slide first, nothing is overwritten and the person is asked to reload.

export type LiveSlide = DeckData["slides"][number];
type EditOp = DeckOp | { op: "duplicate"; id: string };
export type SaveState = "idle" | "saving" | "saved" | "failed";

/** A text block typed on a slide, as the deck's runtime reports it. */
export type TextEdit = { id: string; block: number; html: string; was: string };

/** The blank slide "Add a slide" makes: a heading and one point, both ready to type over. */
const BLANK = '<section data-layout="bullets"><h2>New slide</h2><ul><li>First point</li></ul></section>';

export function useDeckEdits(o: { id: string; data: DeckData | null; version: number }) {
  const router = useRouter();
  const edit = useServerFn(editDeck);
  const [slides, setSlides] = useState<LiveSlide[]>(o.data?.slides ?? []);
  const live = useRef(slides);
  const [status, setStatus] = useState<SaveState>("idle");
  const [conflict, setConflict] = useState<string | null>(null);
  // Bumped after a change to the slides' order or number: the frames load the deck again.
  const [rev, setRev] = useState(0);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  // Versions these edits made. Another version on the screen (picked, or someone else's) starts again from its data.
  const ours = useRef(new Set<number>());
  useEffect(() => {
    if (ours.current.has(o.version)) return;
    live.current = o.data?.slides ?? [];
    setSlides(live.current);
  }, [o.id, o.version, o.data]);

  const run = useCallback(
    (make: (s: LiveSlide[]) => EditOp[], opts: { structural?: boolean } = {}) => {
      const p = chain.current.then(async () => {
        setStatus("saving");
        try {
          const r = await edit({ data: { id: o.id, ops: make(live.current) } });
          if ("error" in r) {
            setStatus("failed");
            if ("conflict" in r && r.conflict) setConflict(r.error);
            else toast.error(r.error);
            return false;
          }
          ours.current.add(r.version);
          live.current = r.slides;
          setSlides(r.slides);
          setStatus("saved");
          await router.invalidate();
          if (opts.structural) setRev((x) => x + 1);
          return true;
        } catch (e) {
          setStatus("failed");
          toast.error((e as Error).message || "Couldn't save that change.");
          return false;
        }
      });
      chain.current = p;
      return p;
    },
    [edit, o.id, router],
  );

  const hash = (s: LiveSlide[], id: string) => s.find((x) => x.id === id)?.hash;
  return {
    slides,
    status,
    conflict,
    dismissConflict: () => setConflict(null),
    rev,
    text: (t: TextEdit) => run((s) => [{ op: "text", id: t.id, if_hash: hash(s, t.id), block: t.block, html: t.html, was: t.was }]),
    notes: (id: string, notes: string) => run((s) => [{ op: "notes", id, if_hash: hash(s, id), notes }]),
    move: (id: string, to: { before?: string; after?: string }) => run(() => [{ op: "move", id, ...to }], { structural: true }),
    duplicate: (id: string) => run(() => [{ op: "duplicate", id }], { structural: true }),
    add: (after: string) => run(() => [{ op: "insert", html: BLANK, after }], { structural: true }),
    remove: (id: string) => run((s) => [{ op: "delete", id, if_hash: hash(s, id) }], { structural: true }),
  };
}
export type DeckEdits = ReturnType<typeof useDeckEdits>;

/** Saving, saved, or not: beside the Edit button while editing. */
export function SaveStatus({ status }: { status: SaveState }) {
  if (status === "idle") return null;
  return (
    <span role="status" className={cn("inline-flex shrink-0 items-center gap-1 px-1 text-xs max-md:sr-only", status === "failed" ? "text-destructive" : "text-muted-foreground")}>
      {status === "saving" ? <LoaderCircleIcon className="size-3.5 animate-spin" /> : status === "saved" ? <CheckIcon className="size-3.5" /> : <CircleAlertIcon className="size-3.5" />}
      {status === "saving" ? "Saving…" : status === "saved" ? "Saved" : "Not saved"}
    </span>
  );
}

/** Someone else changed the slide first: nothing was overwritten, and reloading shows their change. */
export function ConflictDialog({ edits }: { edits: DeckEdits }) {
  return (
    <AlertDialog open={!!edits.conflict} onOpenChange={(open) => !open && edits.dismissConflict()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>This slide changed since you opened it</AlertDialogTitle>
          <AlertDialogDescription>
            Someone else (a person or an agent) changed it first, so your change wasn't saved and theirs is kept. Reload the deck to see it, then make your change again.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Not now</AlertDialogCancel>
          <Button onClick={() => window.location.reload()}>
            <RotateCcwIcon />
            Reload the deck
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** The speaker notes of the slide on screen, under it while editing. Saved when the box loses focus. */
export function NotesBox({ slide, n, edits }: { slide: LiveSlide | undefined; n: number; edits: DeckEdits }) {
  const [text, setText] = useState(slide?.notes ?? "");
  const saved = useRef(slide?.notes ?? "");
  // Another slide, or the notes saved from elsewhere: show them, unless the person is typing here.
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    saved.current = slide?.notes ?? "";
    if (document.activeElement !== box.current) setText(saved.current);
  }, [slide?.id, slide?.notes]);
  if (!slide) return null;
  const save = () => {
    if (text.trim() === saved.current.trim()) return;
    saved.current = text;
    void edits.notes(slide.id, text);
  };
  return (
    <div className="shrink-0 border-t bg-card px-3 py-2 lg:px-4">
      <label htmlFor="deck-notes" className="mb-1 block text-xs font-medium text-muted-foreground">
        Speaker notes · slide {n}
      </label>
      <Textarea
        ref={box}
        id="deck-notes"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setText(saved.current);
            e.currentTarget.blur();
          }
        }}
        placeholder="What to say on this slide. Only you see these, in the presenter view."
        className="max-h-32 min-h-12 resize-none text-sm md:text-[13px]"
      />
    </div>
  );
}

/** The ⋯ menu on a slide in the grid: duplicate, add one after, move, delete. */
export function TileMenu({ i, count, slide, edits, onDelete }: { i: number; count: number; slide: LiveSlide; edits: DeckEdits; onDelete: () => void }) {
  const before = edits.slides[i - 2];
  const after = edits.slides[i];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Slide ${i} actions`}
        className={cn(buttonVariants({ variant: "secondary", size: "icon-sm" }), "absolute top-3 right-3 z-10 opacity-0 shadow-sm group-hover/tile:opacity-100 group-focus-within/tile:opacity-100 aria-expanded:opacity-100 max-lg:opacity-100")}
      >
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem onClick={() => void edits.duplicate(slide.id)}>
          <CopyPlusIcon />
          Duplicate
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => void edits.add(slide.id)}>
          <PlusIcon />
          Add a slide after
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!before} onClick={() => before && void edits.move(slide.id, { before: before.id })}>
          <MoveLeftIcon />
          Move earlier
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!after} onClick={() => after && void edits.move(slide.id, { after: after.id })}>
          <MoveRightIcon />
          Move later
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" disabled={count <= 1} onClick={onDelete}>
          <Trash2Icon />
          Delete slide
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Asks before deleting a slide. Its comments stay, marked as on a deleted slide; old versions keep it. */
export function DeleteSlideDialog({ slide, n, onClose, edits }: { slide: LiveSlide | null; n: number; onClose: () => void; edits: DeckEdits }) {
  return (
    <AlertDialog open={!!slide} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete slide {n}?</AlertDialogTitle>
          <AlertDialogDescription>“{slide?.title}” and its notes leave the deck. Earlier versions still have it.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            className="bg-destructive text-white hover:bg-destructive/90 dark:bg-destructive"
            onClick={() => {
              if (slide) void edits.remove(slide.id);
              onClose();
            }}
          >
            Delete slide
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Comment threads on the deck's slides, beside the slides: the slide on screen first, then in slide order. */
export function DeckComments({
  id,
  threads,
  slides,
  n,
  go,
  now,
  onClose,
}: {
  id: string;
  threads: SlideThread[];
  slides: LiveSlide[];
  n: number;
  go: (n: number) => void;
  now: number;
  onClose: () => void;
}) {
  const router = useRouter();
  const send = useServerFn(deckComment);
  const [filter, setFilter] = useState<"open" | "resolved">("open");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const current = slides[n - 1];
  const at = useMemo(() => new Map(slides.map((s, i) => [s.id, i])), [slides]);
  const shown = threads
    .filter((t) => (filter === "open" ? !t.resolved : t.resolved))
    .sort((a, b) => order(a) - order(b));
  function order(t: SlideThread) {
    const i = at.get(t.slide);
    if (t.slide === current?.id) return -1;
    return i === undefined ? 1e6 : i;
  }
  const act = async (data: Parameters<typeof send>[0]["data"]) => {
    setBusy(true);
    try {
      const r = await send({ data });
      if (r && "error" in r) {
        toast.error(r.error);
        return false;
      }
      await router.invalidate();
      return true;
    } catch (e) {
      toast.error((e as Error).message || "Couldn't save the comment.");
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-1.5 font-semibold">
          <MessageSquareIcon className="size-4 text-primary" />
          Comments
        </h2>
        <div className="flex items-center gap-1">
          <ToggleGroup aria-label="Which comments" value={[filter]} onValueChange={(x) => x[0] && setFilter(x[0] as "open" | "resolved")} spacing={0} className="rounded-lg bg-secondary p-0.5">
            {(["open", "resolved"] as const).map((f) => (
              <ToggleGroupItem key={f} value={f} className="h-7 rounded-md! border-0 px-2.5 text-xs text-muted-foreground capitalize hover:bg-transparent data-pressed:bg-card data-pressed:text-foreground data-pressed:shadow-xs">
                {f}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <Button variant="ghost" size="icon-sm" aria-label="Close comments" onClick={onClose} className="lg:hidden">
            <XIcon />
          </Button>
        </div>
      </div>
      {current && (
        <form
          className="flex flex-col gap-1.5 rounded-xl border bg-background p-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!draft.trim()) return;
            if (await act({ id, action: "add", slide: current.id, markdown: draft })) {
              setDraft("");
              setFilter("open");
            }
          }}
        >
          <label htmlFor="deck-comment" className="line-clamp-2 px-0.5 text-xs text-muted-foreground">
            Comment on slide {n}: <span className="font-medium text-foreground">{current.title}</span>
          </label>
          <Textarea id="deck-comment" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Ask a question or suggest a change" className="min-h-14 resize-none border-0 p-0.5 text-sm shadow-none focus-visible:ring-0 md:text-[13px] dark:bg-transparent" />
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={busy || !draft.trim()}>
              Comment
            </Button>
          </div>
        </form>
      )}
      <ol className="flex flex-col gap-2" aria-label={filter === "open" ? "Open comments" : "Resolved comments"}>
        {shown.map((t) => (
          <Thread key={t.id} t={t} deckId={id} index={at.get(t.slide)} here={t.slide === current?.id} title={slides[at.get(t.slide) ?? -1]?.title} go={go} now={now} act={act} busy={busy} />
        ))}
      </ol>
      {!shown.length && <p className="text-[13px] text-muted-foreground">{filter === "open" ? "No open comments." : "Nothing resolved yet."}</p>}
      <p className="text-[13px] text-muted-foreground">Agents read these with read_deck or list_comments, and comment with add_comment.</p>
    </>
  );
}

function Thread({
  t,
  deckId,
  index,
  here,
  title,
  go,
  now,
  act,
  busy,
}: {
  t: SlideThread;
  deckId: string;
  index: number | undefined;
  here: boolean;
  title: string | undefined;
  go: (n: number) => void;
  now: number;
  act: (d: { id: string; action: "reply"; thread: string; markdown: string } | { id: string; action: "resolve"; thread: string; resolved: boolean }) => Promise<boolean>;
  busy: boolean;
}) {
  const [reply, setReply] = useState<string | null>(null);
  return (
    <li aria-label={`Comment on ${index === undefined ? "a deleted slide" : `slide ${index + 1}`}`} className={cn("flex flex-col gap-2 rounded-xl border bg-card p-3 text-[13px]", here && "border-primary/40 ring-2 ring-primary/15")}>
      {index === undefined ? (
        <span className="text-xs text-muted-foreground">On a deleted slide</span>
      ) : (
        <button type="button" onClick={() => go(index + 1)} className="flex max-w-full min-w-0 items-center gap-1.5 self-start rounded-md bg-secondary px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground">
          <b className="font-mono tabular-nums">{index + 1}</b>
          <span className="truncate">{title}</span>
        </button>
      )}
      {t.quote && <q className="border-l-2 border-primary/40 pl-2 text-muted-foreground">{t.quote}</q>}
      {t.comments.map((c) => (
        <div key={c.id} className="flex flex-col gap-1">
          <div className="flex items-center gap-1.5">
            <AgentAvatar name={c.by.replace(/^agent:/, "")} size={20} ring="" />
            <span className="font-medium">{c.by.replace(/^agent:/, "")}</span>
            {c.by.startsWith("agent:") && <span className="rounded bg-secondary px-1 text-[10px] text-muted-foreground uppercase">agent</span>}
            <span className="text-xs text-muted-foreground">{ago(c.at, now)}</span>
          </div>
          <p className="pl-6.5 break-words whitespace-pre-wrap">{c.markdown}</p>
        </div>
      ))}
      {reply !== null ? (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={async (e) => {
            e.preventDefault();
            if (reply.trim() && (await act({ id: deckId, action: "reply", thread: t.id, markdown: reply }))) setReply(null);
          }}
        >
          <Textarea aria-label="Reply" autoFocus value={reply} onChange={(e) => setReply(e.target.value)} className="min-h-12 resize-none text-sm md:text-[13px]" />
          <div className="flex justify-end gap-1">
            <Button type="button" variant="ghost" size="sm" onClick={() => setReply(null)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={busy || !reply.trim()}>
              Reply
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex gap-1">
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => setReply("")}>
            Reply
          </Button>
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" disabled={busy} onClick={() => void act({ id: deckId, action: "resolve", thread: t.id, resolved: !t.resolved })}>
            {t.resolved ? "Reopen" : "Resolve"}
          </Button>
          {t.resolved && t.resolved_by && <span className="self-center text-xs text-muted-foreground">by {t.resolved_by.replace(/^agent:/, "")}</span>}
        </div>
      )}
    </li>
  );
}

/** Each version's changed slides, for the version list: fetched when the list opens. */
export function useDeckHistory(id: string, on: boolean) {
  const get = useServerFn(deckHistory);
  const [history, setHistory] = useState<Map<number, { changes: SlideChange[]; slides: { id: string; title: string }[] }>>(new Map());
  const asked = useRef("");
  const ask = useCallback(
    (key: string) => {
      if (!on || asked.current === key) return;
      asked.current = key;
      void get({ data: { id } })
        .then((h) => setHistory(new Map(h.map((x) => [x.version, x]))))
        .catch(() => (asked.current = ""));
    },
    [get, id, on],
  );
  return { history, ask };
}

const CHANGE_WORDS: Record<SlideChange["change"], string> = { added: "added", changed: "changed", removed: "removed", moved: "moved" };

/** "Changed 2 slides: Intro, Next · added 1" for one version. */
export function changeLine(h: { changes: SlideChange[]; slides: { id: string; title: string }[] } | undefined, first: boolean): string | null {
  if (!h) return null;
  if (first) return `${h.changes.length} slide${h.changes.length === 1 ? "" : "s"}`;
  if (!h.changes.length) return "No slide changed";
  const title = new Map(h.slides.map((s) => [s.id, s.title]));
  const parts = (["changed", "added", "removed", "moved"] as const)
    .map((k) => {
      const ids = h.changes.filter((c) => c.change === k).map((c) => c.id);
      if (!ids.length) return null;
      const names = ids.slice(0, 2).map((x) => title.get(x) ?? "Slide").join(", ");
      return `${CHANGE_WORDS[k]} ${ids.length > 2 ? `${names} +${ids.length - 2}` : names}`;
    })
    .filter(Boolean);
  const s = parts.join(" · ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

type Side = { version: number; frameUrl: string; slides: { id: string; hash: string; title: string }[] };

/** Two versions side by side, slide by slide: what was added, changed, moved or removed. */
export function DeckCompare({
  id,
  versions,
  start,
  sandbox,
  Frame,
  onClose,
}: {
  id: string;
  versions: number[];
  start: { from: number; to: number };
  sandbox: string;
  Frame: (p: { src: string; sandbox: string; title: string; interactive?: boolean }) => React.ReactNode;
  onClose: () => void;
}) {
  const get = useServerFn(deckCompare);
  const [pick, setPick] = useState(start);
  const [data, setData] = useState<{ from: Side; to: Side; changes: SlideChange[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyChanged, setOnlyChanged] = useState(true);
  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    get({ data: { id, from: pick.from, to: pick.to } })
      .then((r) => live && ("error" in r ? setError(r.error) : setData(r)))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [get, id, pick.from, pick.to]);

  const rows = useMemo(() => {
    if (!data) return [];
    const change = new Map(data.changes.map((c) => [c.id, c.change]));
    const fromAt = new Map(data.from.slides.map((s, i) => [s.id, i]));
    const out: { id: string; from: number | null; to: number | null; title: string; change: SlideChange["change"] | "same" }[] = [];
    data.to.slides.forEach((s, i) => out.push({ id: s.id, from: fromAt.get(s.id) ?? null, to: i, title: s.title, change: change.get(s.id) ?? "same" }));
    // A removed slide goes after the slide it followed.
    data.from.slides.forEach((s, i) => {
      if (change.get(s.id) !== "removed") return;
      const prev = data.from.slides[i - 1];
      const at = prev ? out.findIndex((r) => r.id === prev.id) + 1 : 0;
      out.splice(at, 0, { id: s.id, from: i, to: null, title: s.title, change: "removed" });
    });
    return out;
  }, [data]);
  const shown = onlyChanged ? rows.filter((r) => r.change !== "same") : rows;

  const select = (which: "from" | "to") => (
    <select
      aria-label={which === "from" ? "Older version" : "Newer version"}
      value={pick[which]}
      onChange={(e) => setPick((p) => ({ ...p, [which]: Number(e.target.value) }))}
      className="h-8 rounded-lg border bg-card px-2 font-mono text-[13px]"
    >
      {versions.map((v) => (
        <option key={v} value={v}>
          v{v}
        </option>
      ))}
    </select>
  );

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-muted/60">
      <div className="flex flex-wrap items-center gap-2 border-b bg-card px-3 py-2 text-[13px]">
        <span className="font-semibold">Compare</span>
        {select("from")}
        <span className="text-muted-foreground">with</span>
        {select("to")}
        <label className="ml-2 flex items-center gap-1.5">
          <input type="checkbox" checked={onlyChanged} onChange={(e) => setOnlyChanged(e.target.checked)} className="accent-primary" />
          Only slides that changed
        </label>
        <span className="flex-1" />
        <Button variant="ghost" size="sm" onClick={onClose}>
          Back to the slide
        </Button>
      </div>
      <div className="flex-1 overflow-y-auto p-4 lg:p-6">
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {!data && !error && <p className="text-sm text-muted-foreground">Loading both versions…</p>}
        {data && (
          <ol aria-label="Slides compared" className="mx-auto flex max-w-[960px] flex-col gap-5">
            <li aria-hidden="true" className="grid grid-cols-[1fr_1fr] gap-4 px-1 font-mono text-xs text-muted-foreground">
              <span>v{data.from.version}</span>
              <span>v{data.to.version}</span>
            </li>
            {shown.map((r) => (
              <li key={r.id} aria-label={`${r.title}: ${r.change === "same" ? "unchanged" : r.change}`} className="flex flex-col gap-1.5">
                <span className="flex items-center gap-2 px-1 text-[13px]">
                  <Change change={r.change} />
                  <span className="truncate font-medium">{r.title}</span>
                </span>
                <div className="grid grid-cols-[1fr_1fr] gap-4">
                  {[
                    [data.from, r.from],
                    [data.to, r.to],
                  ].map(([side, i], k) => (
                    <span key={k} className="relative block aspect-video overflow-hidden rounded-lg bg-card shadow-[0_1px_3px_rgba(0,0,0,.1)]">
                      {i === null ? (
                        <span className="grid size-full place-items-center text-xs text-muted-foreground">{k === 0 ? "Not in this version" : "Removed"}</span>
                      ) : (
                        <Frame src={`${(side as Side).frameUrl}?thumb=1&slide=${(i as number) + 1}`} sandbox={sandbox} title="" interactive={false} />
                      )}
                    </span>
                  ))}
                </div>
              </li>
            ))}
            {!shown.length && <li className="text-sm text-muted-foreground">No slide changed between these versions.</li>}
          </ol>
        )}
      </div>
    </div>
  );
}

const CHANGE_STYLE: Record<SlideChange["change"] | "same", string> = {
  added: "bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-100",
  changed: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100",
  removed: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-100",
  moved: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-100",
  same: "bg-secondary text-muted-foreground",
};

export function Change({ change }: { change: SlideChange["change"] | "same" }) {
  return <span className={cn("rounded-md px-1.5 py-0.5 text-[11px] font-medium capitalize", CHANGE_STYLE[change])}>{change === "same" ? "Unchanged" : change}</span>;
}
