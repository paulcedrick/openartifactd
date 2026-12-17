import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { ArchiveRestoreIcon, BrainIcon, EyeOffIcon, FileTextIcon, HistoryIcon, ListIcon, PencilIcon } from "lucide-react";
import { AppShell } from "@/components/shell";
import { AgentAvatar, PageHead, ProjectSwatch } from "@/components/bits";
import { ProjectTabs } from "@/components/project-tabs";
import { CopyButton } from "@/components/copy-button";
import { EmptyCard } from "@/components/empty-states";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ago, bytes, day, plural, type When } from "@/lib/format";
import { cn } from "@/lib/utils";
import { forgetMemory, restoreMemory, saveMemory } from "@/server/data";
import type { Shell } from "@/types";

/** The index's cap, and the size past which a notebook should be split (src/memory.ts). */
const INDEX = "MEMORY.md";
const INDEX_LIMIT = 8 * 1024;
const NOTEBOOK_WARN = 4 * 1024;

type NotebookInfo = { name: string; title: string | null; description: string | null; size: number; version: string; updated_at: When; by: string | null };
type Open = NotebookInfo & { text: string; html: string };
type Change = { kind: string; reason: string | null; by: string | null; created_at: When; size: number | null };
type Forgotten = { id: number; name: string; title: string | null; description: string | null; size: number; forgotten_at: When; reason: string | null; by: string | null; restorable_until: When };

export type MemoryProps = {
  shell: Shell;
  project: { name: string; pages: number };
  notebooks: NotebookInfo[];
  open: Open | null;
  missing: string | null;
  changes: Change[];
  forgotten: Forgotten[];
  view: "notebook" | "forgotten";
  mcp: string;
};

/** A project's Memory tab: what its agents remember, for people to read, correct and prune. */
export default function MemoryPage(props: MemoryProps) {
  const { shell, project: p, notebooks, open, forgotten, view } = props;
  const now = shell.now;
  const last = notebooks.reduce<NotebookInfo | null>((a, n) => (!a || new Date(n.updated_at) > new Date(a.updated_at) ? n : a), null);
  return (
    <AppShell shell={shell} active="projects" project={p.name}>
      <div className="mx-auto flex max-w-[1200px] flex-col gap-5 px-4 pt-5 pb-14 sm:px-8">
        <div className="flex flex-col gap-2">
          <nav aria-label="Breadcrumb" className="text-[13px] text-muted-foreground">
            <Link to="/" className="hover:text-foreground">
              Projects
            </Link>{" "}
            <span className="text-input">/</span>{" "}
            <Link to="/p/$project" params={{ project: p.name }} className="hover:text-foreground">
              {p.name}
            </Link>{" "}
            <span className="text-input">/</span> <span className="text-foreground">Memory</span>
          </nav>
          <PageHead
            icon={<ProjectSwatch name={p.name} className="size-2.5" />}
            title={p.name}
            sub={notebooks.length ? `${plural(notebooks.length, "notebook")} · ${bytes(notebooks.reduce((a, n) => a + n.size, 0))}${last ? ` · last change ${ago(last.updated_at, now)}${last.by ? ` by ${last.by}` : ""}` : ""}` : "No memory yet"}
          />
        </div>
        <ProjectTabs project={p.name} pages={p.pages} notebooks={notebooks.length} active="memory" />

        <div className="flex flex-wrap items-start gap-6">
          <aside aria-label="Notebooks" className="flex w-full flex-col gap-5 max-lg:order-last lg:w-80 lg:shrink-0">
            <NotebookList project={p.name} notebooks={notebooks} open={view === "notebook" ? (open?.name ?? null) : null} now={now} />
            <Link
              to="/p/$project/memory"
              params={{ project: p.name }}
              search={{ forgotten: true }}
              activeOptions={{ exact: true }}
              aria-current={view === "forgotten" ? "page" : undefined}
              className="flex items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground aria-[current=page]:bg-muted aria-[current=page]:text-foreground"
            >
              <EyeOffIcon className="size-4" />
              Forgotten
              <span className="ml-auto font-mono text-xs tabular-nums">{forgotten.length}</span>
            </Link>
            <ConnectCard project={p.name} mcp={props.mcp} />
          </aside>

          <main className="flex min-w-0 flex-[999_1_560px] flex-col gap-4">
            {view === "forgotten" ? (
              <ForgottenList project={p.name} items={forgotten} now={now} />
            ) : open ? (
              <NotebookView key={`${open.name}:${open.version}`} project={p.name} open={open} changes={props.changes} now={now} />
            ) : props.missing ? (
              <EmptyCard icon={<FileTextIcon />} title={`${p.name} has no notebook ${props.missing}`}>
                It may have been forgotten: look under Forgotten, where it can be restored for 30 days.
              </EmptyCard>
            ) : (
              <NoMemory project={p.name} />
            )}
          </main>
        </div>
      </div>
    </AppShell>
  );
}

function NotebookList({ project, notebooks, open, now }: { project: string; notebooks: NotebookInfo[]; open: string | null; now: number }) {
  if (!notebooks.length) return null;
  return (
    <ul aria-label="Notebooks" className="flex flex-col gap-1 rounded-lg border bg-card p-1.5">
      {notebooks.map((n) => {
        const index = n.name === INDEX;
        const big = !index && n.size > NOTEBOOK_WARN;
        return (
          <li key={n.name}>
            <Link
              to="/p/$project/memory"
              params={{ project }}
              search={index ? {} : { n: n.name }}
              activeOptions={{ exact: true }}
              aria-current={open === n.name ? "page" : undefined}
              className="flex flex-col gap-1 rounded-md px-3 py-2.5 hover:bg-muted aria-[current=page]:bg-muted"
            >
              <span className="flex items-center gap-2">
                {index ? <ListIcon className="size-4 shrink-0 text-primary" /> : <FileTextIcon className="size-4 shrink-0 text-muted-foreground" />}
                <span className="min-w-0 truncate font-mono text-[13px] font-medium">{n.name}</span>
                <span className={cn("ml-auto shrink-0 font-mono text-[11px] tabular-nums", big ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")}>{bytes(n.size)}</span>
              </span>
              {index ? (
                <SizeBar size={n.size} limit={INDEX_LIMIT} />
              ) : (
                n.description && <span className="line-clamp-2 text-[13px] text-muted-foreground">{n.description}</span>
              )}
              <span className="text-xs text-muted-foreground">
                {n.by ?? "someone"} · {ago(n.updated_at, now)}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** How full the index is: agents' saves are refused past the cap. */
function SizeBar({ size, limit }: { size: number; limit: number }) {
  const share = Math.min(1, size / limit);
  return (
    <span className="flex items-center gap-2" title={`${bytes(size)} of the ${bytes(limit)} the index may hold`}>
      <span className="h-1 flex-1 overflow-hidden rounded-full bg-muted-foreground/15" role="presentation">
        <span className={cn("block h-full rounded-full", share > 0.9 ? "bg-destructive" : share > 0.7 ? "bg-amber-500" : "bg-primary")} style={{ width: `${Math.max(2, share * 100)}%` }} />
      </span>
      <span className="font-mono text-[11px] text-muted-foreground tabular-nums">of {bytes(limit)}</span>
    </span>
  );
}

const VERBS: Record<string, string> = { create: "created", write: "rewrote", edit: "edited", append: "added to", forget: "forgot", restore: "restored" };

/** One notebook: read it, change it, forget it, and see who changed what. */
function NotebookView({ project, open, changes, now }: { project: string; open: Open; changes: Change[]; now: number }) {
  const router = useRouter();
  const save = useServerFn(saveMemory);
  const [mode, setMode] = useState<"read" | "source" | "edit">("read");
  const [draft, setDraft] = useState(open.text);
  // The version the draft is based on: moves to theirs when someone else saved first and the person merges.
  const [base, setBase] = useState(open.version);
  const [error, setError] = useState<string | null>(null);
  const [theirs, setTheirs] = useState<{ text: string; by: string | null; updated_at: When } | null>(null);
  const [busy, setBusy] = useState(false);
  const index = open.name === INDEX;
  const editing = mode === "edit";

  const onSave = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await save({ data: { project, name: open.name, text: draft, version: base } });
      if ("error" in r) {
        setError(r.error);
        if (r.current) {
          setTheirs(r.current);
          setBase(r.current.version);
        }
        return;
      }
      toast.success(`Saved ${open.name}`, r.saved.notices.length ? { description: r.saved.notices.join(" ") } : undefined);
      setTheirs(null);
      setMode("read");
      await router.invalidate();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section aria-label={open.name} className="flex flex-col rounded-lg border bg-card">
        <header className="flex flex-wrap items-start gap-3 border-b px-5 py-4">
          <div className="min-w-0 flex-1 basis-64">
            <h2 className="flex items-center gap-2 font-mono text-[15px] font-semibold">
              {index ? <ListIcon className="size-4 text-primary" /> : <FileTextIcon className="size-4 text-muted-foreground" />}
              {open.name}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {index ? "The project's index: agents get it when a session starts, and open the notebooks it points to." : (open.description ?? open.title ?? "No description")}
            </p>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
              {open.by && <AgentAvatar name={open.by} size={16} />}
              <span>
                {open.by ?? "someone"} · {ago(open.updated_at, now)} · {bytes(open.size)}
                {index ? ` of ${bytes(INDEX_LIMIT)}` : ""} · version <span className="font-mono">{open.version}</span>
              </span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            {!editing && (
              <ToggleGroup value={[mode]} onValueChange={(v: string[]) => v[0] && setMode(v[0] as "read" | "source")} variant="outline" size="sm" aria-label="Show">
                <ToggleGroupItem value="read" className="px-2.5 text-xs">
                  Read
                </ToggleGroupItem>
                <ToggleGroupItem value="source" className="px-2.5 text-xs">
                  Markdown
                </ToggleGroupItem>
              </ToggleGroup>
            )}
            {!editing && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setDraft(open.text);
                  setBase(open.version);
                  setError(null);
                  setTheirs(null);
                  setMode("edit");
                }}
              >
                <PencilIcon />
                Edit
              </Button>
            )}
            {!editing && !index && <ForgetButton project={project} open={open} />}
          </div>
        </header>

        {editing ? (
          <div className="flex flex-col gap-3 p-5">
            {theirs && (
              <div role="alert" className="flex flex-col gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3">
                <p className="text-sm">
                  <strong>{theirs.by ?? "Someone"}</strong> saved {open.name} {ago(theirs.updated_at, now)}, after you opened it. Their text is below: bring what you need into yours, then save again.
                </p>
                <pre className="max-h-64 overflow-auto rounded bg-muted p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap">{theirs.text}</pre>
              </div>
            )}
            {error && !theirs && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <Textarea
              aria-label={`Text of ${open.name}`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              spellCheck={false}
              className="min-h-[420px] font-mono text-[13px] leading-relaxed md:text-[13px]"
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={onSave} disabled={busy}>
                Save
              </Button>
              <Button variant="ghost" onClick={() => setMode("read")} disabled={busy}>
                Cancel
              </Button>
              <span className={cn("ml-auto font-mono text-xs tabular-nums", new Blob([draft]).size > (index ? INDEX_LIMIT : NOTEBOOK_WARN) ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")}>
                {bytes(new Blob([draft]).size)}
                {index ? ` of ${bytes(INDEX_LIMIT)}` : ""}
              </span>
            </div>
            {!index && <p className="text-xs text-muted-foreground">Keep the name and description lines at the top: agents pick notebooks by them.</p>}
          </div>
        ) : mode === "source" ? (
          <pre className="overflow-x-auto p-5 font-mono text-[13px] leading-relaxed whitespace-pre-wrap">{open.text}</pre>
        ) : (
          <article
            className="memory-md px-5 py-4"
            dangerouslySetInnerHTML={{ __html: open.html }}
            onClick={(e) => {
              // Links to other notebooks (?n=…, from the server) open them here without reloading the page.
              const a = (e.target as HTMLElement).closest("a");
              const n = a?.getAttribute("href")?.startsWith("?n=") ? new URLSearchParams(a.getAttribute("href")!.slice(1)).get("n") : null;
              if (!n || e.metaKey || e.ctrlKey || e.shiftKey) return;
              e.preventDefault();
              void router.navigate({ to: "/p/$project/memory", params: { project }, search: n === INDEX ? {} : { n } });
            }}
          />
        )}
      </section>

      <section aria-labelledby="changes" className="flex flex-col gap-2">
        <h3 id="changes" className="flex items-center gap-2 text-sm font-semibold">
          <HistoryIcon className="size-4 text-muted-foreground" />
          Changes
        </h3>
        <ol className="flex flex-col divide-y rounded-lg border bg-card">
          {changes.map((c, i) => (
            <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2.5 text-sm">
              <AgentAvatar name={c.by ?? "?"} size={18} />
              <span>
                <strong className="font-medium">{c.by ?? "Someone"}</strong> {VERBS[c.kind] ?? c.kind} it
                {c.reason ? <span className="text-muted-foreground"> · {c.reason}</span> : null}
              </span>
              <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                {c.size !== null ? `${bytes(c.size)} · ` : ""}
                <time dateTime={new Date(c.created_at).toISOString()} title={day(c.created_at)}>
                  {ago(c.created_at, now)}
                </time>
              </span>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}

/** Forget asks why: the reason is what someone reads when deciding whether to restore it. */
function ForgetButton({ project, open }: { project: string; open: Open }) {
  const router = useRouter();
  const forget = useServerFn(forgetMemory);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button variant="ghost" size="sm" className="text-destructive hover:bg-destructive/10 hover:text-destructive" />}>
        <EyeOffIcon />
        Forget
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Forget {open.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Agents stop seeing it at once, and its line comes out of {INDEX}. You can restore it from Forgotten for 30 days; after that it is deleted.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Why?
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="What was wrong, or why it no longer applies" maxLength={500} className="min-h-20 font-normal" />
        </label>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={busy || !reason.trim()}
            className="bg-destructive text-white hover:bg-destructive/90 dark:bg-destructive"
            onClick={async () => {
              setBusy(true);
              try {
                const r = await forget({ data: { project, name: open.name, reason, version: open.version } });
                if ("error" in r) return setError(r.error);
                toast.success(`Forgot ${open.name}`, { description: "Restore it from Forgotten within 30 days." });
                await router.navigate({ to: "/p/$project/memory", params: { project }, search: {} });
                await router.invalidate();
              } finally {
                setBusy(false);
              }
            }}
          >
            Forget
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ForgottenList({ project, items, now }: { project: string; items: Forgotten[]; now: number }) {
  const router = useRouter();
  const restore = useServerFn(restoreMemory);
  const [busy, setBusy] = useState<number | null>(null);
  if (!items.length)
    return (
      <EmptyCard icon={<EyeOffIcon />} title="Nothing forgotten">
        Notebooks that agents or people forget wait here for 30 days, in case they were right after all.
      </EmptyCard>
    );
  return (
    <section aria-labelledby="forgotten" className="flex flex-col gap-3">
      <div>
        <h2 id="forgotten" className="text-lg font-semibold">
          Forgotten
        </h2>
        <p className="text-sm text-muted-foreground">Agents don't see these. Restore one to bring it back with its line in {INDEX}.</p>
      </div>
      <ul className="flex flex-col divide-y rounded-lg border bg-card">
        {items.map((f) => (
          <li key={f.id} className="flex flex-wrap items-start gap-3 px-5 py-4">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="font-mono text-[13px] font-medium">{f.name}</span>
              {f.description && <span className="text-[13px] text-muted-foreground">{f.description}</span>}
              <span className="text-sm">
                <strong className="font-medium">{f.by ?? "Someone"}</strong> forgot it {ago(f.forgotten_at, now)}
                {f.reason ? <>: “{f.reason}”</> : null}
              </span>
              <span className="text-xs text-muted-foreground">
                {bytes(f.size)} · restorable until {day(f.restorable_until)}
              </span>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={async () => {
                setBusy(f.id);
                try {
                  const r = await restore({ data: { project, id: f.id } });
                  if ("error" in r) return void toast.error(r.error);
                  toast.success(`Restored ${r.restored.name}`, { description: r.restored.index_line_restored ? `Its line is back in ${INDEX}.` : `Add a line for it to ${INDEX} so agents find it.` });
                  await router.navigate({ to: "/p/$project/memory", params: { project }, search: { n: r.restored.name } });
                  await router.invalidate();
                } finally {
                  setBusy(null);
                }
              }}
            >
              <ArchiveRestoreIcon />
              Restore
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The project has no memory: what memory is, and how agents start it. */
function NoMemory({ project }: { project: string }) {
  return (
    <EmptyCard icon={<BrainIcon />} title={`${project} has no memory yet`}>
      Agents connected to this project keep notes here as they work: decisions, how things are set up, gotchas. A later session reads them instead of asking again. The first agent to learn something worth keeping starts {INDEX}.
    </EmptyCard>
  );
}

/** How an agent gets this project's memory at the start of every session. */
function ConnectCard({ project, mcp }: { project: string; mcp: string }) {
  return (
    <details className="group rounded-lg border bg-card text-sm">
      <summary className="cursor-pointer list-none px-4 py-3 font-medium select-none [&::-webkit-details-marker]:hidden">Give an agent this memory</summary>
      <div className="flex flex-col gap-2 px-4 pb-4 text-[13px] text-muted-foreground">
        <p>
          <strong className="text-foreground">Claude Code</strong> with the openartifactd plugin: memory follows the git repository's name, so a repo named <span className="font-mono">{project}</span> gets it by itself.
        </p>
        <p>
          <strong className="text-foreground">Other agents</strong>: connect with this address, and every session starts with the rules and {INDEX}.
        </p>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1.5 font-mono text-[12px] text-foreground">{mcp}</code>
          <CopyButton text={mcp} message="Copied the address" label="Copy the MCP address" iconOnly variant="ghost" />
        </div>
      </div>
    </details>
  );
}
