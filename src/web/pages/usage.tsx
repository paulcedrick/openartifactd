import { PageLink } from "@/components/links";
import { AppShell } from "@/components/shell";
import { PageThumb } from "@/components/bits";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { bytes, plural } from "@/lib/format";
import type { Shell } from "@/types";
import type { Usage as UsageNumbers } from "../../artifacts.ts";
import type { LimitLine, LimitSummary } from "../../extension.ts";

export type UsageProps = {
  shell: Shell;
  usage: UsageNumbers;
  /** Bytes the pages domain served for the workspace this month. */
  traffic: number;
  workspace: string | null;
  /** From the server's extension, when it sets limits: what is used of what is allowed. */
  limits?: LimitSummary | null;
  upgrade?: string | null;
  billing?: string | null;
};

const amount = (n: number, unit?: LimitLine["unit"]) => (unit === "bytes" ? bytes(n) : n.toLocaleString("en-US"));

/** What the workspace holds, counted now: people, agents, pages and the storage they take. */
export default function Usage({ shell, usage: u, traffic, workspace, limits, upgrade, billing }: UsageProps) {
  const tiles: [string, string, string?][] = [
    ["People", String(u.people)],
    ["Agents", String(u.agents), "connected, not revoked"],
    ["Pages", String(u.pages)],
    ["Docs", String(u.docs)],
    ["Versions", String(u.versions)],
    ["Storage", bytes(u.bytes), u.imageBytes ? `${bytes(u.imageBytes)} of it doc images` : "every version's files"],
    ["Project memory", bytes(u.memoryBytes), "notebooks and their changes, in storage"],
    ["Page traffic", bytes(traffic), "pages served this month"],
  ];
  return (
    <AppShell shell={shell} active="usage">
      <main className="mx-auto flex max-w-[880px] flex-col gap-7 px-4 pt-7 pb-14 sm:px-8">
        <div>
          <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.01em]">Usage</h1>
          <p className="mt-2 text-base text-muted-foreground">{workspace ? `What ${workspace} holds right now.` : "What this server holds right now."}</p>
        </div>
        {(limits || upgrade || billing) && (
          <section aria-labelledby="limits" className="flex flex-col gap-3 rounded-lg border bg-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="limits" className="text-lg font-semibold">
                {limits?.title ? `Limits: ${limits.title}` : "Limits"}
              </h2>
              <div className="flex gap-2">
                {billing && (
                  <a href={billing} className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
                    Billing
                  </a>
                )}
                {upgrade && (
                  <a href={upgrade} className={cn(buttonVariants({ size: "sm" }))}>
                    Upgrade
                  </a>
                )}
              </div>
            </div>
            {limits && limits.lines.length > 0 && (
              <ul className="flex flex-col gap-3">
                {limits.lines.map((l) => {
                  const share = l.limit ? Math.min(1, l.used / l.limit) : 0;
                  return (
                    <li key={l.label} className="flex flex-col gap-1.5">
                      <div className="flex justify-between text-sm">
                        <span>{l.label}</span>
                        <span className="text-muted-foreground tabular-nums">{l.limit === null ? `${amount(l.used, l.unit)}, no limit` : `${amount(l.used, l.unit)} of ${amount(l.limit, l.unit)}`}</span>
                      </div>
                      {l.limit !== null && (
                        <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="presentation">
                          <div className={cn("h-full rounded-full", share >= 1 ? "bg-destructive" : "bg-primary")} style={{ width: `${share * 100}%` }} />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {tiles.map(([label, value, note]) => (
            <div key={label} className="flex flex-col gap-1 rounded-lg border bg-card p-4">
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className="font-mono text-2xl leading-none font-medium tabular-nums">{value}</dd>
              {note && <dd className="text-xs text-muted-foreground">{note}</dd>}
            </div>
          ))}
        </dl>
        {u.largest.length > 0 && (
          <section aria-labelledby="largest" className="flex flex-col gap-3">
            <div>
              <h2 id="largest" className="text-lg font-semibold">
                Largest pages
              </h2>
              <p className="text-sm text-muted-foreground">All versions and images together. Open one to delete it, or its old versions.</p>
            </div>
            <div className="overflow-hidden rounded-lg border bg-card">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-5">Page</TableHead>
                    <TableHead className="text-right">Versions</TableHead>
                    <TableHead className="pr-5 text-right">Size</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {u.largest.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell className="pl-5">
                        <PageLink id={p.id} className="flex items-center gap-2.5 font-medium hover:underline">
                          <PageThumb id={p.id} kind={p.kind} compact className="h-7 w-10 shrink-0 overflow-hidden rounded-[4px] border px-1! pt-1! [&>span]:p-1!" />
                          <span className="truncate">{p.title}</span>
                        </PageLink>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{plural(p.versions, "version")}</TableCell>
                      <TableCell className="pr-5 text-right tabular-nums">{bytes(p.bytes)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </section>
        )}
      </main>
    </AppShell>
  );
}
