import { useRef, useState } from "react";
import { Link, useRouter } from "@tanstack/react-router";
import { CheckIcon, DownloadIcon, TriangleAlertIcon, UploadIcon } from "lucide-react";
import { AppShell } from "@/components/shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { bytes, day, plural } from "@/lib/format";
import type { Shell } from "@/types";
import type { ExportArtifact, ExportEnd, ExportHeader, ExportImage, ExportNotebook, ExportVersion, ImportResult } from "../../transfer.ts";

export type TransferProps = {
  shell: Shell;
  /** An owner or admin of the workspace: only they export and import. */
  manage: boolean;
  workspace: string | null;
  holds: { pages: number; docs: number; versions: number; bytes: number } | null;
};

/** Export the workspace as one file, or import such a file from another server. */
export default function Transfer({ shell, manage, workspace, holds }: TransferProps) {
  const where = workspace ?? "this server";
  return (
    <AppShell shell={shell} active="transfer">
      <main className="mx-auto flex max-w-[720px] flex-col gap-7 px-4 pt-7 pb-14 sm:px-8">
        <div>
          <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.01em]">Export and import</h1>
          <p className="mt-2 text-base text-muted-foreground">
            {manage
              ? "Move pages, docs and decks between openartifactd servers, or into the cloud. They keep their links, versions, dates, projects and tags."
              : "Only the workspace's owners and admins can export or import."}
          </p>
        </div>
        {manage && holds && (
          <>
            <section aria-labelledby="export" className="flex flex-col gap-4 rounded-lg border bg-card p-5">
              <div>
                <h2 id="export" className="text-lg font-semibold">
                  Export
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {`Everything ${workspace ? "in" : "on"} ${where} as one file: ${plural(holds.pages, "page")}, ${plural(holds.docs, "doc")}, ${plural(holds.versions, "version")}, ${bytes(holds.bytes)}. Nothing here changes.`}
                </p>
              </div>
              <a href="/api/export" download className={cn(buttonVariants({ size: "lg" }), "h-10 self-start px-4")}>
                <DownloadIcon />
                Download export
              </a>
            </section>
            <Import where={where} />
          </>
        )}
      </main>
    </AppShell>
  );
}

type Progress = { done: number; added: number; already: number; artifacts: number; current: string | null };
type Renamed = { from: string; to: string; title: string };
type State =
  | { step: "pick" }
  | { step: "ready"; file: File; header: ExportHeader }
  | { step: "running" | "stopped" | "done" | "failed"; file: File; header: ExportHeader; progress: Progress; renamed: Renamed[]; missing?: string[]; error?: string };

function Import({ where }: { where: string }) {
  const router = useRouter();
  const [state, setState] = useState<State>({ step: "pick" });
  const [pickError, setPickError] = useState<string | null>(null);
  const stop = useRef(false);

  const pick = async (file: File | undefined) => {
    setPickError(null);
    if (!file) return setState({ step: "pick" });
    try {
      const first = (await lines(file).next()).value;
      const header = first ? (JSON.parse(first) as ExportHeader) : null;
      if (header?.format !== "openartifactd-export") throw new Error("not an export");
      if (header.version !== 1 && header.version !== 2) return setPickError("This export was made by a newer openartifactd. Update this server, then import it.");
      setState({ step: "ready", file, header });
    } catch {
      setPickError("That isn't an openartifactd export file. Pick the .ndjson.gz file that Download export saved.");
      setState({ step: "pick" });
    }
  };

  const run = async (file: File, header: ExportHeader) => {
    stop.current = false;
    const progress: Progress = { done: 0, added: 0, already: 0, artifacts: 0, current: null };
    const renamed: Renamed[] = [];
    const show = (step: "running" | "stopped" | "done" | "failed", extra: { missing?: string[]; error?: string } = {}) =>
      setState({ step, file, header, progress: { ...progress }, renamed: [...renamed], ...extra });
    show("running");
    let artifact: ExportArtifact | null = null;
    let end: ExportEnd | null = null;
    try {
      let first = true;
      for await (const line of lines(file)) {
        if (first) {
          first = false;
          continue;
        }
        if (stop.current) return show("stopped");
        const rec = JSON.parse(line) as ExportArtifact | ExportVersion | ExportImage | ExportNotebook | ExportEnd;
        if (rec.type === "end") {
          end = rec;
          break;
        }
        if (rec.type === "memory") {
          progress.current = `${rec.project} memory`;
          const r = await fetch("/api/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source: header.source, memory: rec }) });
          const out = (await r.json().catch(() => ({ error: `The server answered ${r.status}.` }))) as { status?: string; error?: string };
          if (!r.ok) throw new Error(`${rec.project} memory, ${rec.name}: ${out.error ?? `the server answered ${r.status}`}`);
          if (out.status === "added") progress.added++;
          else progress.already++;
          progress.done++;
          show("running");
          continue;
        }
        if (rec.type === "artifact") {
          artifact = rec;
          progress.artifacts++;
          progress.current = rec.title;
          show("running");
          continue;
        }
        if (!artifact || rec.artifact !== artifact.id) throw new Error("The file is out of order. Export it again.");
        const r = await fetch("/api/import", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ source: header.source, artifact, item: rec }),
        });
        const out = (await r.json().catch(() => ({ error: `The server answered ${r.status}.` }))) as ImportResult & { error?: string };
        if (!r.ok) throw new Error(`${artifact.title}: ${out.error ?? `the server answered ${r.status}`}`);
        if (out.status === "added") progress.added++;
        else progress.already++;
        if (out.renamed && !renamed.some((x) => x.from === artifact!.id)) renamed.push({ from: artifact.id, to: out.id, title: artifact.title });
        progress.done++;
        show("running");
      }
      if (!end) throw new Error("The file stops before its end: it was cut short while downloading. Export it again.");
      show("done", { missing: end.missing });
      // The counts above and the sidebar's projects now include what came in.
      await router.invalidate();
    } catch (e) {
      show("failed", { error: e instanceof Error ? e.message : String(e) });
    }
  };

  const total = state.step === "pick" ? 0 : state.header.versions + state.header.images + (state.header.notebooks ?? 0);
  return (
    <section aria-labelledby="import" className="flex flex-col gap-4 rounded-lg border bg-card p-5">
      <div>
        <h2 id="import" className="text-lg font-semibold">
          Import
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {`Adds the pages, docs, decks and project memory of an export to ${where}. Nothing already here is replaced, and importing the same file again picks up where it stopped.`}
        </p>
      </div>
      {(state.step === "pick" || state.step === "ready") && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="import-file">Export file</Label>
          <Input id="import-file" type="file" accept=".gz,application/gzip" onChange={(e) => void pick(e.currentTarget.files?.[0])} className="h-10 text-base sm:text-sm" />
        </div>
      )}
      {pickError && (
        <Alert variant="destructive" role="alert">
          <TriangleAlertIcon />
          <AlertTitle className="line-clamp-none">{pickError}</AlertTitle>
        </Alert>
      )}
      {state.step !== "pick" && (
        <p className="text-sm" data-testid="import-summary">
          {`From ${new URL(state.header.source).host} (${state.header.workspace.name}), exported ${day(state.header.exported_at)}: ${plural(state.header.artifacts, "artifact")}, ${plural(state.header.versions, "version")}, ${bytes(state.header.bytes)}.`}
        </p>
      )}
      {state.step === "ready" && (
        <Button size="lg" className="h-10 self-start px-4" onClick={() => void run(state.file, state.header)}>
          <UploadIcon />
          Import
        </Button>
      )}
      {"progress" in state && (
        <div className="flex flex-col gap-2">
          <div className="flex justify-between gap-3 text-sm">
            <span className="min-w-0 truncate">{state.step === "running" ? `Importing ${state.progress.current ?? ""}` : `${plural(state.progress.artifacts, "artifact")} read`}</span>
            <span className="shrink-0 text-muted-foreground tabular-nums">{`${state.progress.done} of ${total}`}</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={state.progress.done} aria-label="Import progress">
            <div className={cn("h-full rounded-full", state.step === "failed" ? "bg-destructive" : "bg-primary")} style={{ width: `${total ? (state.progress.done / total) * 100 : 0}%` }} />
          </div>
          {state.step === "running" && (
            <Button variant="outline" size="sm" className="self-start" onClick={() => (stop.current = true)}>
              Stop
            </Button>
          )}
        </div>
      )}
      {"progress" in state && state.step === "done" && (
        <p role="status" className="flex items-center gap-1.5 text-sm text-primary">
          <CheckIcon className="size-4" />
          {`Done: ${plural(state.progress.artifacts, "artifact")}, ${plural(state.progress.added, "version, image or memory file", "versions, images and memory files")} added${state.progress.already ? `, ${state.progress.already} already here` : ""}.`}
        </p>
      )}
      {"progress" in state && (state.step === "failed" || state.step === "stopped") && (
        <Alert variant={state.step === "failed" ? "destructive" : "default"} role="alert">
          <TriangleAlertIcon />
          <AlertTitle className="line-clamp-none">{state.step === "failed" ? state.error : "Stopped."}</AlertTitle>
          <AlertDescription>
            {`${state.progress.added} added so far. Import again to carry on: what is already here is skipped.`}
            <Button variant="outline" size="sm" className="mt-2" onClick={() => void run(state.file, state.header)}>
              Import again
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {"progress" in state && state.renamed.length > 0 && (
        <div className="flex flex-col gap-1.5 text-sm">
          <p>{`${plural(state.renamed.length, "artifact")} got a new link, because the old id is taken on this server:`}</p>
          <ul className="flex flex-col gap-1">
            {state.renamed.map((r) => (
              <li key={r.from}>
                <Link to="/a/$id" params={{ id: r.to }} className="underline underline-offset-2">
                  {r.title}
                </Link>
                <span className="font-mono text-muted-foreground">{` /a/${r.from} → /a/${r.to}`}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {"progress" in state && state.step === "done" && (state.missing?.length ?? 0) > 0 && (
        <Alert role="alert">
          <TriangleAlertIcon />
          <AlertTitle className="line-clamp-none">{`${plural(state.missing!.length, "file")} couldn't be read on the old server, so they were left out:`}</AlertTitle>
          <AlertDescription className="font-mono text-xs">{state.missing!.slice(0, 20).join(", ")}</AlertDescription>
        </Alert>
      )}
      {"progress" in state && state.step === "done" && (
        <Link to="/everything" className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-10 self-start px-4")}>
          See everything
        </Link>
      )}
    </section>
  );
}

/**
 * The export's lines, read straight from the file: unzipped and split as it streams, so a file of hundreds of
 * megabytes never sits in memory whole. A line is one version, at most about one publish in size.
 */
async function* lines(file: File): AsyncGenerator<string> {
  const reader = file
    .stream()
    .pipeThrough(new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)
    .pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>)
    .getReader();
  let parts: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      let start = 0;
      for (let i = value.indexOf("\n"); i !== -1; i = value.indexOf("\n", start)) {
        parts.push(value.slice(start, i));
        const line = parts.join("");
        parts = [];
        start = i + 1;
        if (line.trim()) yield line;
      }
      if (start < value.length) parts.push(value.slice(start));
    }
    const rest = parts.join("");
    if (rest.trim()) yield rest;
  } finally {
    await reader.cancel().catch(() => {});
  }
}
