import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import {
  ArrowUpCircleIcon,
  CircleCheckIcon,
  CircleIcon,
  CircleXIcon,
  ExternalLinkIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ServerCrashIcon,
  TerminalIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { AppShell } from "@/components/shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ago, bytes, day } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Shell } from "@/types";
import type { Progress, UpdaterStatus } from "../../installer.ts";
import type { Job, Step } from "../../updater/core.ts";
import type { Release, UpdateStatus } from "../../updates.ts";
import { checkForUpdates, goBackUpdate, installUpdate, updateProgress } from "@/server/data";

export type UpdatesProps = { shell: Shell } & ({ admin: false } | { admin: true; channel: string; check: UpdateStatus; progress: Progress });

const POLL = 2000;

export default function Updates(props: UpdatesProps) {
  const { shell } = props;
  return (
    <AppShell shell={shell} active="updates">
      <main className="mx-auto flex max-w-[960px] flex-col gap-7 px-4 pt-7 pb-14 sm:px-8">
        <div>
          <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.01em]">Updates</h1>
          <p className="mt-2 max-w-2xl text-base text-muted-foreground">
            {`You run openartifactd ${shell.site.version}.`}
            {props.admin && ` ${channelText(props.channel)}`}
          </p>
        </div>
        {props.admin ? (
          <Admin {...props} />
        ) : (
          <Alert>
            <TriangleAlertIcon />
            <AlertTitle>Only admins can install updates.</AlertTitle>
            <AlertDescription>Admins are the people in ADMIN_USERS on the server, or the first person who signed in when it isn't set.</AlertDescription>
          </Alert>
        )}
      </main>
    </AppShell>
  );
}

function Admin({ shell, check, progress: first }: { shell: Shell; check: UpdateStatus; progress: Progress }) {
  const router = useRouter();
  const poll = useServerFn(updateProgress);
  const install = useServerFn(installUpdate);
  const goBack = useServerFn(goBackUpdate);
  const recheck = useServerFn(checkForUpdates);
  const [progress, setProgress] = useState<Progress>(first);
  // The app goes away for a few seconds at the switch; the page keeps asking until the new version answers.
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(check);
  const status = progress.reachable ? progress.updater : null;
  const command = progress.reachable ? undefined : progress.command;
  const running = status?.job ?? null;
  const watching = running !== null || restarting;
  const version = useRef(shell.site.version);

  useEffect(() => setProgress(first), [first]);
  useEffect(() => setChecked(check), [check]);

  useEffect(() => {
    if (!watching) return;
    let stop = false;
    const tick = async () => {
      try {
        const r = await poll();
        if (stop) return;
        if (r.version !== version.current) {
          // The new version is serving: load the page from it, which carries on following the job.
          location.reload();
          return;
        }
        setRestarting(false);
        setProgress(r.progress);
        if (r.progress.reachable && !r.progress.updater.job) await router.invalidate();
      } catch {
        if (!stop) setRestarting(true);
      }
      if (!stop) timer = setTimeout(tick, POLL);
    };
    let timer = setTimeout(tick, POLL);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [watching]);

  const start = async (call: () => Promise<{ ok: true; job: Job } | { ok: false; error: string }>) => {
    setBusy(true);
    setError(null);
    try {
      const r = await call();
      if (!r.ok) setError(r.error);
      else if (status) setProgress({ reachable: true, updater: { ...status, job: r.job } });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const last = status && !running ? (status.history[0] ?? null) : null;
  const canAct = !!status && !running && !busy;

  return (
    <>
      {command && <ByCommand command={command} />}
      {!progress.reachable && !command && <Unreachable reason={progress.reason} latest={checked.state === "available" ? checked.latest : null} />}
      {error && (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      )}

      {(running || restarting) && <Running job={running} restarting={restarting} />}
      {last && <LastJob job={last} now={shell.now} canGoBack={status!.can_go_back} disabled={!canAct} onGoBack={() => start(() => goBack())} />}

      <section className="flex flex-col gap-4 rounded-lg border bg-card p-5" aria-label="Release">
        <Offer
          check={checked}
          now={shell.now}
          disabled={!canAct}
          button={!command}
          checking={busy}
          onCheck={async () => {
            setBusy(true);
            try {
              setChecked(await recheck());
              await router.invalidate(); // the top bar's notice too
            } finally {
              setBusy(false);
            }
          }}
          onInstall={(v) => start(() => install({ data: { version: v } }))}
        />
      </section>

      {status && status.history.length > 0 && <History jobs={status.history} now={shell.now} />}
      {status && <Backups backups={status.backups} />}
    </>
  );
}

function channelText(channel: string) {
  if (channel === "stable") return "It follows stable, so every release is offered.";
  if (channel === "edge") return "It follows edge, which changes with every merge and isn't compared with releases.";
  return `It follows ${channel}, so only ${channel} patches are offered.`;
}

/**
 * `disabled` holds the Update button while the updater is busy or can't be reached; checking needs no updater. Without
 * `button` there is none, for servers updated with a command.
 */
function Offer({ check, now, disabled, button, checking, onCheck, onInstall }: { check: UpdateStatus; now: number; disabled: boolean; button: boolean; checking: boolean; onCheck: () => void; onInstall: (v: string) => void }) {
  const again = (label = "Check now") =>
    check.state !== "off" && (
      <Button variant="outline" onClick={onCheck} disabled={checking} className="self-start">
        <RefreshCwIcon />
        {label}
      </Button>
    );
  switch (check.state) {
    case "off":
      return <p className="text-muted-foreground">{check.reason}</p>;
    case "pending":
      return (
        <>
          <p className="text-muted-foreground">The first check for new releases runs a minute after the app starts.</p>
          {again()}
        </>
      );
    case "error":
      return (
        <>
          <p className="text-muted-foreground">{`The last check failed ${ago(check.checkedAt, now)}: ${check.error}`}</p>
          {again("Check again")}
        </>
      );
    case "current":
      return (
        <>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <CircleCheckIcon className="size-5 text-primary" />
            This is the latest release.
          </h2>
          <p className="text-muted-foreground">{`Checked ${ago(check.checkedAt, now)}.`}</p>
          {again()}
        </>
      );
    case "available":
      return (
        <>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 text-lg font-semibold">
                <ArrowUpCircleIcon className="size-5 text-primary" />
                {`${check.latest} is available`}
              </h2>
              <p className="text-muted-foreground">{`Checked ${ago(check.checkedAt, now)}. What changed since ${check.current}:`}</p>
            </div>
            {button && (
              <AlertDialog>
                <AlertDialogTrigger render={<Button size="lg" className="h-10 px-4" disabled={disabled} />}>
                  <ArrowUpCircleIcon />
                  {`Update to ${check.latest}`}
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{`Update to ${check.latest}?`}</AlertDialogTitle>
                    <AlertDialogDescription>
                      The database is backed up first, and the new version is tried beside this one before anything changes. The app is down for a few
                      seconds while it restarts. If the new version isn't healthy within a minute, it goes back to {check.current} by itself.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogCancel variant="default" onClick={() => onInstall(check.latest)}>
                      Update now
                    </AlertDialogCancel>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </div>
          <div className="flex flex-col gap-5 border-t pt-4">
            {check.releases.length === 0 && (
              <a href={check.releasesUrl} target="_blank" rel="noreferrer" className="text-primary underline-offset-4 hover:underline">
                Release notes on GitHub
              </a>
            )}
            {check.releases.map((r) => (
              <Notes key={r.version} release={r} />
            ))}
          </div>
        </>
      );
  }
}

/** Release notes as GitHub writes them: headings, bullets and links. Shown as text, never as HTML. */
function Notes({ release }: { release: Release }) {
  const blocks: ReactNode[] = [];
  let items: string[] = [];
  const flush = () => {
    if (items.length) blocks.push(
      <ul key={blocks.length} className="ml-5 list-disc space-y-1">
        {items.map((t, i) => (
          <li key={i}>{inline(t)}</li>
        ))}
      </ul>,
    );
    items = [];
  };
  for (const line of release.notes.split("\n")) {
    const t = line.trim();
    const bullet = /^[*-]\s+(.*)$/.exec(t);
    if (bullet) {
      items.push(bullet[1]!);
      continue;
    }
    flush();
    const heading = /^#{1,6}\s+(.*)$/.exec(t);
    if (heading) blocks.push(<h4 key={blocks.length} className="font-semibold">{inline(heading[1]!)}</h4>);
    else if (t) blocks.push(<p key={blocks.length}>{inline(t)}</p>);
  }
  flush();
  return (
    <article className="flex flex-col gap-2 text-[15px]">
      <h3 className="flex flex-wrap items-baseline gap-x-3 text-base font-semibold">
        <a href={release.url} target="_blank" rel="noreferrer" className="hover:underline">
          {release.name || release.version}
        </a>
        {release.published_at && <span className="text-[13px] font-normal text-muted-foreground">{day(release.published_at)}</span>}
      </h3>
      {blocks.length ? blocks : <p className="text-muted-foreground">No notes for this release.</p>}
    </article>
  );
}

/** Links and bold in one line of notes. A pull request link reads as #12. */
function inline(text: string): ReactNode[] {
  return text
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .split(/(https:\/\/[^\s)]+)/)
    .map((part, i) => {
      if (!part.startsWith("https://")) return part;
      const pr = /\/pull\/(\d+)$/.exec(part);
      return (
        <a key={i} href={part} target="_blank" rel="noreferrer" className="text-primary underline-offset-4 hover:underline">
          {pr ? `#${pr[1]}` : part.replace(/^https:\/\/github\.com\//, "")}
        </a>
      );
    });
}

const STEPS: Record<Job["kind"], Step[]> = { update: ["pull", "backup", "preflight", "switch", "watch"], "go-back": ["switch", "watch"] };

function stepLabel(step: Step, job: Job): string {
  switch (step) {
    case "pull":
      return `Download ${job.to}`;
    case "backup":
      return "Back up the database";
    case "preflight":
      return `Try ${job.to} beside the running version`;
    case "switch":
      return `Switch to ${job.to}`;
    case "watch":
      return "Check that it stays healthy for a minute";
    case "rollback":
      return `Go back to ${job.from}`;
  }
}

function Running({ job, restarting }: { job: Job | null; restarting: boolean }) {
  const steps = job ? [...STEPS[job.kind], ...(job.step === "rollback" ? (["rollback"] as Step[]) : [])] : [];
  const at = job?.step ? steps.indexOf(job.step) : -1;
  return (
    <section className="flex flex-col gap-4 rounded-lg border bg-card p-5 ring-1 ring-primary/30" aria-live="polite" aria-label="Update in progress">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <LoaderCircleIcon className="size-5 animate-spin text-primary" />
        {job ? (job.kind === "update" ? `Updating to ${job.to}` : `Going back to ${job.to}`) : "Updating"}
      </h2>
      {job && (
        <ol className="flex flex-col gap-2.5">
          {steps.map((s, i) => {
            const state = i < at ? "done" : i === at ? "now" : "next";
            return (
              <li key={s} className={cn("flex items-center gap-2.5", state === "next" && "text-muted-foreground")} data-step={s} data-state={state}>
                {state === "done" ? (
                  <CircleCheckIcon className="size-4 text-primary" />
                ) : state === "now" ? (
                  <LoaderCircleIcon className="size-4 animate-spin text-primary" />
                ) : (
                  <CircleIcon className="size-4" />
                )}
                <span className={cn(state === "now" && "font-medium")}>{stepLabel(s, job)}</span>
                {state === "now" && s === "switch" && <span className="text-[13px] text-muted-foreground">The app restarts here, for a few seconds.</span>}
              </li>
            );
          })}
        </ol>
      )}
      {restarting && <p className="text-muted-foreground">The app is restarting. This page carries on when it's back.</p>}
      {job && job.log.length > 0 && (
        <details>
          <summary className="cursor-pointer text-[13px] text-muted-foreground">Details</summary>
          <pre className="mt-2 max-h-72 overflow-auto rounded-md bg-sidebar p-4 font-mono text-[12px] leading-relaxed text-[#e2ece9]">{job.log.join("\n")}</pre>
        </details>
      )}
    </section>
  );
}

function LastJob({ job, now, canGoBack, disabled, onGoBack }: { job: UpdaterStatus["history"][number]; now: number; canGoBack: { to: string } | null; disabled: boolean; onGoBack: () => void }) {
  const what = job.kind === "update" ? `Updated from ${job.from} to ${job.to}` : `Went back from ${job.from} to ${job.to}`;
  const who = `${job.by ? ` by ${job.by}` : ""}, ${ago(job.finished_at ?? job.started_at, now)}.`;
  if (job.state === "done")
    return (
      <Alert role="status" className="border-primary/40 bg-primary/5 dark:bg-primary/10">
        <CircleCheckIcon />
        <AlertTitle>{`${what}${who}`}</AlertTitle>
        {canGoBack && (
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>{`If something's wrong with ${job.to}, you can go back to ${canGoBack.to}. Releases only add to the database, so ${canGoBack.to} runs on it as it is.`}</span>
            <AlertDialog>
              <AlertDialogTrigger render={<Button variant="outline" size="sm" disabled={disabled} />}>
                <RotateCcwIcon />
                {`Go back to ${canGoBack.to}`}
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{`Go back to ${canGoBack.to}?`}</AlertDialogTitle>
                  <AlertDialogDescription>{`The app restarts on ${canGoBack.to}, which takes a few seconds. Pages published since the update stay.`}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogCancel variant="default" onClick={onGoBack}>
                    Go back
                  </AlertDialogCancel>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </AlertDescription>
        )}
      </Alert>
    );
  const title =
    job.state === "rolled_back" ? `${job.to} wasn't healthy, so ${job.from} is running again.` : job.kind === "update" ? `The update to ${job.to} didn't happen.` : `Going back to ${job.to} didn't work.`;
  return (
    <Alert variant="destructive">
      <CircleXIcon />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <span>{job.error}</span>
        <span>{`Started${who}`}</span>
      </AlertDescription>
    </Alert>
  );
}

const RESULT: Record<Job["state"], string> = { running: "Running", done: "Done", failed: "Failed", rolled_back: "Rolled back" };

function History({ jobs, now }: { jobs: UpdaterStatus["history"]; now: number }) {
  return (
    <section className="overflow-hidden rounded-lg border bg-card" aria-label="History">
      <h2 className="px-5 pt-4 text-lg font-semibold">History</h2>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-5">When</TableHead>
            <TableHead>Change</TableHead>
            <TableHead className="max-sm:hidden">By</TableHead>
            <TableHead className="pr-5 text-right">Result</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {jobs.map((j) => (
            <TableRow key={j.id}>
              <TableCell className="pl-5">{ago(j.started_at, now)}</TableCell>
              <TableCell className="tabular-nums">{`${j.kind === "go-back" ? "Back: " : ""}${j.from} → ${j.to}`}</TableCell>
              <TableCell className="max-sm:hidden">{j.by ?? "—"}</TableCell>
              <TableCell className="pr-5 text-right">
                <Badge variant={j.state === "done" ? "secondary" : j.state === "running" ? "default" : "destructive"} title={j.error ?? undefined}>
                  {RESULT[j.state]}
                </Badge>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

function Backups({ backups }: { backups: UpdaterStatus["backups"] }) {
  const sorted = [...backups].sort((a, b) => b.created_at.localeCompare(a.created_at));
  return (
    <section className="flex flex-col gap-3 rounded-lg border bg-card p-5" aria-label="Backups">
      <h2 className="text-lg font-semibold">Backups</h2>
      <p className="text-muted-foreground">
        A copy of the database is taken before every update, in the <code className="font-mono text-[13px] text-foreground">backups</code> volume; the last 5 are kept. Restoring one
        is described in docs/self-hosting.md.
      </p>
      {sorted.length > 0 && (
        <ul className="flex flex-col divide-y">
          {sorted.map((b) => (
            <li key={b.file} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
              <code className="font-mono text-[13px] break-all">{b.file.split("/").pop()}</code>
              <span className="text-[13px] text-muted-foreground tabular-nums">{`${bytes(b.bytes)} · ${day(b.created_at)}`}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** For servers without the updater that say how they are updated (UPDATE_COMMAND). */
function ByCommand({ command }: { command: string }) {
  return (
    <Alert>
      <TerminalIcon />
      <AlertTitle>This server is updated with a command</AlertTitle>
      <AlertDescription className="flex min-w-0 flex-col gap-2">
        <span>Run it where you deployed this server from:</span>
        <pre className="w-full overflow-x-auto rounded-md bg-sidebar p-3 font-mono text-[12px] text-[#e2ece9]">{command}</pre>
      </AlertDescription>
    </Alert>
  );
}

function Unreachable({ reason, latest }: { reason: string; latest: string | null }) {
  const manual = `${latest ? `# in .env: OA_VERSION=${latest}\n` : ""}docker compose pull app && docker compose up -d app`;
  return (
    <Alert className="border-amber-500/50 bg-amber-50/60 dark:bg-amber-500/10">
      <ServerCrashIcon className="text-amber-600" />
      <AlertTitle>{reason}</AlertTitle>
      <AlertDescription className="flex min-w-0 flex-col gap-2">
        <span>
          The updater is a second service in compose.yml, added in 0.2.0. A server set up with an older compose.yml needs it once: get compose.yml from 0.2.0 or later
          (a git pull in your clone), then run <code className="font-mono text-[13px]">docker compose up -d</code> on the server.
        </span>
        <span>Until then, update by hand:</span>
        <pre className="w-full overflow-x-auto rounded-md bg-sidebar p-3 font-mono text-[12px] text-[#e2ece9]">{manual}</pre>
        <a href="https://github.com/paulcedrick/openartifactd/blob/main/docs/updater.md" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline-offset-4 hover:underline">
          How the updater works <ExternalLinkIcon className="size-3.5" />
        </a>
      </AlertDescription>
    </Alert>
  );
}
