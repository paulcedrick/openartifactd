import { useState, type FormEvent, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { DownloadIcon, EyeOffIcon, SearchIcon } from "lucide-react";
import { AppShell, type ServerNav, type ServerScreen } from "@/components/shell";
import { Pager, PageHead } from "@/components/bits";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ago, bytes, day, initials, plural, type When } from "@/lib/format";
import { cn } from "@/lib/utils";
import { openServerWorkspace } from "@/server/data";
import type { Shell } from "@/types";
import type { AdminCell, AdminStat } from "../../extension.ts";
import type { AuditRow, Paged, ServerOverview, ServerPerson, ServerWorkspace, WorkspaceRecord } from "../../server-admin.ts";

type Frame = { shell: Shell; nav: ServerNav };

const PAGE = 50;
const HOW: Record<string, string> = { local: "Email", github: "GitHub", oidc: "Single sign-on", dev: "Dev sign-in" };
const ROLE: Record<string, string> = { owner: "owner", admin: "admin", member: "member" };
const DID: Record<string, string> = { "workspace.open": "Opened workspace record", export: "Exported CSV" };
const TONE = {
  good: "bg-primary/10 text-primary",
  warn: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  bad: "bg-destructive/10 text-destructive",
  muted: "bg-muted text-muted-foreground",
} as const;

/** A value the extension gave: text, or a coloured label, maybe a link. */
export function Cell({ value }: { value: AdminCell }) {
  if (typeof value === "string") return <>{value}</>;
  const inner = value.tone ? <span className={cn("inline-flex h-5 items-center rounded-full px-2 text-xs font-medium whitespace-nowrap", TONE[value.tone])}>{value.text}</span> : value.text;
  return value.href ? (
    <a href={value.href} target="_blank" rel="noreferrer" className="hover:underline">
      {inner}
    </a>
  ) : (
    inner
  );
}

/** The frame every Server screen shares: the Server sidebar, the "Server / …" line and the search box. */
function ServerFrame({ shell, nav, screen, crumb, children, search }: Frame & { screen: ServerScreen; crumb: string; children: ReactNode; search?: { q: string | null; placeholder: string } }) {
  return (
    <AppShell shell={shell} active="server" server={{ nav, screen }}>
      <div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 border-b bg-card px-4 py-2 sm:px-8">
        <p className="text-sm text-muted-foreground">
          Server / <span className="font-medium text-foreground">{crumb}</span>
        </p>
        <Badge variant="secondary" className="bg-primary/10 text-primary">
          superadmin
        </Badge>
        {search && <SearchBox q={search.q} placeholder={search.placeholder} />}
      </div>
      <main className="mx-auto flex max-w-[1200px] flex-col gap-6 px-4 pt-6 pb-14 sm:px-8">{children}</main>
    </AppShell>
  );
}

function SearchBox({ q, placeholder }: { q: string | null; placeholder: string }) {
  const navigate = useNavigate();
  const [value, setValue] = useState(q ?? "");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void navigate({ to: ".", search: { q: value.trim() || undefined } as never });
  };
  return (
    <form role="search" onSubmit={submit} className="ml-auto w-full sm:w-72">
      <label className="relative block">
        <span className="sr-only">{placeholder}</span>
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input value={value} onChange={(e) => setValue(e.target.value)} placeholder={placeholder} className="h-8 pl-8" />
      </label>
    </form>
  );
}

const exportHref = (what: string, q: string | null) => `/server/export/${what}${q ? `?q=${encodeURIComponent(q)}` : ""}`;
function ExportButton({ what, q }: { what: string; q: string | null }) {
  return (
    // A plain link: the browser downloads the file. The server writes the export to the audit log.
    <a href={exportHref(what, q)} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "bg-card")}>
      <DownloadIcon />
      Export CSV
    </a>
  );
}

const pages = (total: number, offset: number, q: string | null) => ({
  prev: offset > 0 ? { q: q ?? undefined, offset: offset - PAGE || undefined } : undefined,
  next: offset + PAGE < total ? { q: q ?? undefined, offset: offset + PAGE } : undefined,
});

function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-dashed bg-card px-6 py-10 text-center text-muted-foreground">{children}</div>;
}

// ----- Overview -----

export function ServerOverviewScreen({ shell, nav, overview: o }: Frame & { overview: ServerOverview }) {
  const tiles: AdminStat[] = [
    { label: "People", value: o.people.toLocaleString("en-US"), note: `+${o.peopleThisMonth} this month` },
    { label: "Workspaces", value: o.workspaces.toLocaleString("en-US"), note: `+${o.workspacesThisMonth} this month` },
    ...o.extra,
    { label: "Pages, docs and decks", value: o.items.toLocaleString("en-US"), note: `${plural(o.agents, "agent")} connected` },
    { label: "Storage", value: bytes(o.storage), note: "every version and image" },
    { label: "Page traffic", value: bytes(o.traffic), note: "served this month" },
  ];
  return (
    <ServerFrame shell={shell} nav={nav} screen="overview" crumb="Overview">
      <PageHead title="Overview" sub="Everyone and everything on this server. Months and days are in UTC." />
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(190px,1fr))]">
        {tiles.map((t) => (
          <div key={t.label} className="flex flex-col gap-1 rounded-lg border bg-card p-4">
            <dt className="text-sm text-muted-foreground">{t.label}</dt>
            <dd className="font-mono text-2xl leading-none font-medium tabular-nums">{t.value}</dd>
            {t.note && <dd className="text-xs text-muted-foreground">{t.note}</dd>}
          </div>
        ))}
      </dl>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section aria-labelledby="per-day" className="flex flex-col gap-3 rounded-lg border bg-card p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="per-day" className="font-semibold">
              New people per day
            </h2>
            <span className="text-sm text-muted-foreground">last 30 days</span>
          </div>
          <DayBars days={o.days} />
        </section>
        <section aria-labelledby="newest" className="flex flex-col gap-2 rounded-lg border bg-card p-4">
          <h2 id="newest" className="font-semibold">
            Newest workspaces
          </h2>
          {o.newest.length === 0 ? (
            <p className="text-sm text-muted-foreground">No workspaces yet.</p>
          ) : (
            <ul className="flex flex-col divide-y">
              {o.newest.map((w) => (
                <li key={w.id} className="flex items-baseline gap-3 py-2 text-sm">
                  <span className="w-14 shrink-0 font-mono text-xs text-muted-foreground">{shortDay(w.created_at)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{w.name}</span>
                    {w.owner && <span className="block truncate text-muted-foreground">{w.owner}</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </ServerFrame>
  );
}

const shortDay = (d: When) => day(d).replace(/, \d{4}$/, "");

/** One bar per day: new people. Hover or focus a bar for that day's people and workspaces; a table follows for screen readers. */
function DayBars({ days }: { days: ServerOverview["days"] }) {
  const max = Math.max(1, ...days.map((d) => d.people));
  const [hover, setHover] = useState<number | null>(null);
  const h = hover === null ? null : days[hover];
  return (
    <div className="flex flex-col gap-2">
      <p className="h-5 text-sm text-muted-foreground" aria-live="polite">
        {h ? `${shortDay(h.day)}: ${plural(h.people, "new person", "new people")}, ${plural(h.workspaces, "new workspace")}` : `${days.reduce((n, d) => n + d.people, 0)} people joined in 30 days`}
      </p>
      <div className="flex h-36 items-end gap-[2px] border-b" onMouseLeave={() => setHover(null)} aria-hidden="true">
        {days.map((d, i) => (
          <div key={d.day} className="group flex h-full flex-1 items-end" onMouseEnter={() => setHover(i)}>
            <div
              className={cn("w-full rounded-t-[4px] bg-primary transition-opacity", hover !== null && hover !== i && "opacity-40", d.people === 0 && "bg-border")}
              style={{ height: d.people === 0 ? 2 : `${Math.max(4, (d.people / max) * 100)}%` }}
            />
          </div>
        ))}
      </div>
      <div className="flex justify-between font-mono text-xs text-muted-foreground" aria-hidden="true">
        <span>{shortDay(days[0]!.day)}</span>
        <span>{shortDay(days[days.length - 1]!.day)}</span>
      </div>
      {/* sr-only on the wrapper, not the table: a table grows past height: 1px to fit its rows, so its 30 hidden
          rows made the page taller than the window and the sidebar scrolled up off the bottom. */}
      <div className="sr-only">
        <table>
          <caption>New people and workspaces per day</caption>
          <thead>
            <tr>
              <th>Day</th>
              <th>People</th>
              <th>Workspaces</th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.day}>
                <td>{d.day}</td>
                <td>{d.people}</td>
                <td>{d.workspaces}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ----- Workspaces -----

export function ServerWorkspacesScreen({ shell, nav, list, columns, q, offset }: Frame & { list: Paged<ServerWorkspace>; columns: string[]; q: string | null; offset: number }) {
  const open = useServerFn(openServerWorkspace);
  const [record, setRecord] = useState<{ name: string; data: WorkspaceRecord | null; error?: string } | null>(null);
  const show = async (w: { id: number; name: string }) => {
    setRecord({ name: w.name, data: null });
    const r = await open({ data: { id: w.id } });
    setRecord(r.record ? { name: w.name, data: r.record } : { name: w.name, data: null, error: r.error ?? "That workspace doesn't exist." });
  };
  return (
    <ServerFrame shell={shell} nav={nav} screen="workspaces" crumb="Workspaces" search={{ q, placeholder: "Find a workspace or owner…" }}>
      <PageHead title="Workspaces" sub={q ? `${plural(list.total, "workspace")} matching “${q}”` : `${plural(list.total, "workspace")}, newest first`}>
        <ExportButton what="workspaces" q={q} />
      </PageHead>
      {list.rows.length === 0 ? (
        <Empty>{q ? `No workspace matches “${q}”.` : "No workspaces yet."}</Empty>
      ) : (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Workspace</TableHead>
                <TableHead>Owner</TableHead>
                {columns.map((c) => (
                  <TableHead key={c}>{c}</TableHead>
                ))}
                <TableHead className="text-right">People</TableHead>
                <TableHead className="text-right">Storage</TableHead>
                <TableHead className="text-right">Traffic this month</TableHead>
                <TableHead className="text-right">Items</TableHead>
                <TableHead className="pr-4">Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.rows.map((w) => (
                <TableRow key={w.id} className="cursor-pointer" onClick={() => void show(w)}>
                  <TableCell className="pl-4">
                    <button type="button" onClick={(e) => (e.stopPropagation(), void show(w))} className="text-left font-medium outline-none hover:underline focus-visible:underline">
                      {w.name}
                    </button>
                    <span className="block font-mono text-xs text-muted-foreground">
                      {w.slug} · #{w.id}
                    </span>
                  </TableCell>
                  <TableCell className="max-w-56 truncate">{w.owner ?? <span className="text-muted-foreground">no owner</span>}</TableCell>
                  {columns.map((c, i) => (
                    <TableCell key={c}>
                      <Cell value={w.extra[i] ?? ""} />
                    </TableCell>
                  ))}
                  <TableCell className="text-right tabular-nums">{w.people}</TableCell>
                  <TableCell className="text-right tabular-nums">{bytes(w.storage)}</TableCell>
                  <TableCell className="text-right tabular-nums">{bytes(w.traffic)}</TableCell>
                  <TableCell className="text-right tabular-nums">{w.items}</TableCell>
                  <TableCell className="pr-4 whitespace-nowrap">{day(w.created_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <Pager shown={list.rows.length} total={list.total} offset={offset} {...pages(list.total, offset, q)} />
      <WorkspaceSheet record={record} onClose={() => setRecord(null)} />
    </ServerFrame>
  );
}

function WorkspaceSheet({ record, onClose }: { record: { name: string; data: WorkspaceRecord | null; error?: string } | null; onClose: () => void }) {
  const r = record?.data;
  return (
    <Sheet open={!!record} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader className="border-b">
          <SheetTitle className="text-lg">{record?.name}</SheetTitle>
          <SheetDescription>{r ? `Workspace #${r.id} · ${r.slug} · made ${day(r.created_at)}${r.created_by ? ` by ${r.created_by}` : ""}` : record?.error ?? "Opening…"}</SheetDescription>
        </SheetHeader>
        {r && (
          <div className="flex flex-col gap-6 px-4 pb-8">
            <dl className="grid grid-cols-3 gap-2">
              {(
                [
                  ["People", String(r.people.length)],
                  ["Pages", String(r.usage.pages)],
                  ["Docs", String(r.usage.docs)],
                  ["Storage", bytes(r.usage.storage)],
                  ["Traffic", bytes(r.usage.traffic)],
                  ["Agents", String(r.usage.agents)],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="rounded-md border bg-card px-3 py-2">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="font-mono text-lg tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
            {r.panels.map((p) => (
              <section key={p.title} className="flex flex-col gap-2">
                <h3 className="font-semibold">{p.title}</h3>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
                  {p.lines.map((l) => (
                    <div key={l.label} className="contents">
                      <dt className="text-muted-foreground">{l.label}</dt>
                      <dd>
                        <Cell value={l.value} />
                      </dd>
                    </div>
                  ))}
                </dl>
                {p.links && p.links.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {p.links.map((l) => (
                      <a key={l.href} href={l.href} target="_blank" rel="noreferrer" className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>
                        {l.label}
                      </a>
                    ))}
                  </div>
                )}
              </section>
            ))}
            <section className="flex flex-col gap-2">
              <h3 className="font-semibold">People</h3>
              <ul className="flex flex-col divide-y rounded-md border">
                {r.people.map((p) => (
                  <li key={p.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <span className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-[11px] font-semibold">{initials(p.name ?? p.login)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{p.name ?? p.login}</span>
                      <span className="block truncate text-muted-foreground">{p.email ?? p.login}</span>
                    </span>
                    <Badge variant={p.role === "member" ? "secondary" : "default"}>{ROLE[p.role]}</Badge>
                  </li>
                ))}
              </ul>
            </section>
            <section className="flex flex-col gap-2">
              <h3 className="font-semibold">Its pages</h3>
              <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                <EyeOffIcon className="size-3.5" />
                Titles and addresses only. What a page says stays with the workspace.
              </p>
              {r.pages.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nothing published yet.</p>
              ) : (
                <ul className="flex flex-col divide-y rounded-md border text-sm">
                  {r.pages.map((p) => (
                    <li key={p.id} className="flex items-baseline gap-3 px-3 py-2">
                      <span className="min-w-0 flex-1 truncate">{p.title}</span>
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">
                        {p.kind} · {p.id}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

// ----- People -----

export function ServerPeopleScreen({ shell, nav, list, q, offset }: Frame & { list: Paged<ServerPerson>; q: string | null; offset: number }) {
  return (
    <ServerFrame shell={shell} nav={nav} screen="people" crumb="People" search={{ q, placeholder: "Find a person by name or email…" }}>
      <PageHead title="People" sub={q ? `${plural(list.total, "person", "people")} matching “${q}”` : `${plural(list.total, "person", "people")}, newest first`}>
        <ExportButton what="people" q={q} />
      </PageHead>
      {list.rows.length === 0 ? (
        <Empty>{q ? `Nobody matches “${q}”.` : "Nobody has signed in yet."}</Empty>
      ) : (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Person</TableHead>
                <TableHead>Signs in with</TableHead>
                <TableHead>Workspaces</TableHead>
                <TableHead className="text-right">Agents</TableHead>
                <TableHead>Joined</TableHead>
                <TableHead className="pr-4">Last seen</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.rows.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="pl-4">
                    <div className="flex items-center gap-2.5">
                      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-[11px] font-semibold">{initials(p.name ?? p.login)}</span>
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5 font-medium">
                          {p.name ?? p.login}
                          {p.superadmin && <Badge className="h-4 px-1.5 text-[10px]">superadmin</Badge>}
                        </span>
                        <span className="block max-w-64 truncate text-muted-foreground">{p.email ?? p.login}</span>
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>{HOW[p.provider] ?? p.provider}</TableCell>
                  <TableCell className="max-w-72">
                    {p.workspaces.length === 0 ? (
                      <span className={cn("inline-flex h-5 items-center rounded-full px-2 text-xs font-medium", p.removedFrom ? TONE.bad : TONE.muted)}>{p.removedFrom ? "Removed" : "No workspace"}</span>
                    ) : (
                      <span className="block truncate">
                        {p.workspaces.map((w, i) => (
                          <span key={w.id}>
                            {i > 0 && ", "}
                            {w.name}
                            {w.role !== "member" && <span className="text-muted-foreground"> ({ROLE[w.role]})</span>}
                          </span>
                        ))}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{p.agents}</TableCell>
                  <TableCell className="whitespace-nowrap">{day(p.created_at)}</TableCell>
                  <TableCell className="pr-4 whitespace-nowrap">
                    <LastSeen at={p.last_login_at} now={shell.now} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <Pager shown={list.rows.length} total={list.total} offset={offset} {...pages(list.total, offset, q)} />
    </ServerFrame>
  );
}

function LastSeen({ at, now }: { at: When; now: number }) {
  return <span title={new Date(at).toISOString()}>{ago(at, now)}</span>;
}

// ----- Audit log -----

export function ServerAuditScreen({ shell, nav, list, offset }: Frame & { list: Paged<AuditRow>; offset: number }) {
  return (
    <ServerFrame shell={shell} nav={nav} screen="audit" crumb="Audit log">
      <PageHead title="Audit log" sub="Every record opened and every export, kept for good.">
        <ExportButton what="audit" q={null} />
      </PageHead>
      {list.rows.length === 0 ? (
        <Empty>Nothing yet. Opening a workspace's record or exporting a list is written here.</Empty>
      ) : (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">When (UTC)</TableHead>
                <TableHead>Who</TableHead>
                <TableHead>Did</TableHead>
                <TableHead className="pr-4">To</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.rows.map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="pl-4 font-mono text-xs whitespace-nowrap">{new Date(a.at).toISOString().slice(0, 16).replace("T", " ")}</TableCell>
                  <TableCell>{a.who}</TableCell>
                  <TableCell>{DID[a.action] ?? a.action}</TableCell>
                  <TableCell className="pr-4">{a.target ?? ""}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <Pager shown={list.rows.length} total={list.total} offset={offset} {...pages(list.total, offset, null)} />
    </ServerFrame>
  );
}

// ----- an extension's list -----

export function ServerListScreen({
  shell,
  nav,
  id,
  label,
  description,
  page,
  q,
  offset,
}: Frame & { id: string; label: string; description: string | null; page: { total: number; columns: string[]; rows: AdminCell[][] }; q: string | null; offset: number }) {
  return (
    <ServerFrame shell={shell} nav={nav} screen={{ list: id }} crumb={label} search={{ q, placeholder: `Find in ${label.toLowerCase()}…` }}>
      <PageHead title={label} sub={description ?? (q ? `${page.total} matching “${q}”` : `${page.total.toLocaleString("en-US")} in all`)}>
        <ExportButton what={id} q={q} />
      </PageHead>
      {page.rows.length === 0 ? (
        <Empty>{q ? `Nothing matches “${q}”.` : "Nothing here yet."}</Empty>
      ) : (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                {page.columns.map((c, i) => (
                  <TableHead key={c} className={cn(i === 0 && "pl-4", i === page.columns.length - 1 && "pr-4")}>
                    {c}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {page.rows.map((r, j) => (
                <TableRow key={j}>
                  {r.map((v, i) => (
                    <TableCell key={i} className={cn(i === 0 && "pl-4", i === r.length - 1 && "pr-4")}>
                      <Cell value={v} />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <Pager shown={page.rows.length} total={page.total} offset={offset} {...pages(page.total, offset, q)} />
    </ServerFrame>
  );
}
