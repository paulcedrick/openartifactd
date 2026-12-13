import { PageLink } from "@/components/links";
import { AppShell } from "@/components/shell";
import { PageThumb } from "@/components/bits";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { bytes, plural } from "@/lib/format";
import type { Shell } from "@/types";
import type { Usage as UsageNumbers } from "../../artifacts.ts";

export type UsageProps = { shell: Shell; usage: UsageNumbers; workspace: string | null };

/** What the workspace holds, counted now: people, agents, pages and the storage they take. */
export default function Usage({ shell, usage: u, workspace }: UsageProps) {
  const tiles: [string, string, string?][] = [
    ["People", String(u.people)],
    ["Agents", String(u.agents), "connected, not revoked"],
    ["Pages", String(u.pages)],
    ["Docs", String(u.docs)],
    ["Versions", String(u.versions)],
    ["Storage", bytes(u.bytes), u.imageBytes ? `${bytes(u.imageBytes)} of it doc images` : "every version's files"],
  ];
  return (
    <AppShell shell={shell} active="usage">
      <main className="mx-auto flex max-w-[880px] flex-col gap-7 px-4 pt-7 pb-14 sm:px-8">
        <div>
          <h1 className="text-[34px] leading-[1.05] font-semibold tracking-[-0.02em] sm:text-[40px]">Usage</h1>
          <p className="mt-2 text-base text-muted-foreground">{workspace ? `What ${workspace} holds right now.` : "What this server holds right now."}</p>
        </div>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {tiles.map(([label, value, note]) => (
            <div key={label} className="flex flex-col gap-1 rounded-2xl bg-card p-4">
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className="text-[28px] leading-none font-semibold tabular-nums">{value}</dd>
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
            <div className="overflow-hidden rounded-2xl bg-card">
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
                          <PageThumb id={p.id} kind={p.kind} compact className="h-7 w-10 shrink-0 rounded-[5px] p-1!" />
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
