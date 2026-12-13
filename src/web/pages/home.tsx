import { PageLink, ProjectLink } from "@/components/links";
import { AppShell } from "@/components/shell";
import { AvatarStack, Chevron, LayoutToggle, PageHead, PageThumb, ProjectSwatch, SortMenu, Ver, useLayout } from "@/components/bits";
import { FirstRun } from "@/components/first-run";
import { ago, list, plural } from "@/lib/format";
import type { Layout } from "@/lib/urls";
import type { Page, ProjectInfo, Shell } from "@/types";

export type HomeSort = "activity" | "name" | "pages";
const SORTS: Record<HomeSort, string> = { activity: "Latest activity", name: "Name A–Z", pages: "Most pages" };

export type HomeProps = {
  shell: Shell;
  projects: ProjectInfo[];
  recent: Page[];
  totals: { pages: number; agents: number };
  layout: Layout;
  sort: HomeSort;
};

export default function Home(props: HomeProps) {
  const { shell, projects, recent, totals, sort } = props;
  const [layout, setLayout] = useLayout("home", props.layout);
  const named = projects.filter((p) => p.name !== null);
  const loose = projects.find((p) => p.name === null);
  const sorted = [...named].sort((a, b) =>
    sort === "name" ? a.name!.localeCompare(b.name!) : sort === "pages" ? b.pages - a.pages : +new Date(b.updated_at) - +new Date(a.updated_at),
  );
  const all = [...sorted, ...(loose ? [loose] : [])];
  const now = shell.now;

  if (totals.pages === 0)
    return (
      <AppShell shell={shell} active="projects">
        <FirstRun appUrl={shell.site.appUrl} />
      </AppShell>
    );

  return (
    <AppShell shell={shell} active="projects">
      <main className="mx-auto flex max-w-[1200px] flex-col gap-7 px-4 pt-6 pb-14 sm:px-8">
        <PageHead title="Projects" sub={`${plural(named.length, "project")} · ${plural(totals.pages, "page")} · ${plural(totals.agents, "agent")}`}>
          <LayoutToggle value={layout} onChange={setLayout} />
          <SortMenu value={sort} options={SORTS} searchFor={(s) => ({ sort: s === "activity" ? undefined : s })} />
        </PageHead>

        <section aria-labelledby="recent-h" className="flex flex-col gap-2.5">
          <h2 id="recent-h" className="text-[13px] font-semibold">
            Recently updated
          </h2>
          <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-3">
            {recent.map((r) => (
              <li key={r.id}>
                <PageLink id={r.id} className="flex items-center gap-2.5 rounded-lg border bg-card p-2 transition-colors hover:border-foreground/30">
                  <PageThumb id={r.id} kind={r.kind} compact className="h-9 w-14 shrink-0 overflow-hidden rounded-[4px] border" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-semibold">{r.title}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {r.project ?? "No project"} · {ago(r.updated_at, now)}
                    </span>
                  </span>
                  <Ver v={r.latest_version} />
                </PageLink>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="all-h" className="flex flex-col gap-2.5">
          <h2 id="all-h" className="text-[13px] font-semibold">
            All projects
          </h2>
          {layout === "grid" ? (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,340px),1fr))] gap-4" aria-label="Projects">
              {all.map((p) => (
                <li key={p.name ?? "~none"}>
                  <ProjectLink name={p.name} className="flex h-full flex-col overflow-hidden rounded-lg border bg-card shadow-xs transition-colors hover:border-foreground/30">
                    <span className="grid grid-cols-3 gap-2 border-b bg-well p-3">
                      {[0, 1, 2].map((i) => {
                        const r = p.recent[i];
                        return r ? (
                          <PageThumb key={r.id} id={r.id} kind={r.kind} title={r.title} className="aspect-[16/10] overflow-hidden rounded-[4px] border px-2! pt-2! [&>span]:gap-1.5! [&>span]:px-2.5! [&>span]:pt-2!" />
                        ) : (
                          <span key={i} className="aspect-[16/10] rounded-[4px] border border-dashed" />
                        );
                      })}
                    </span>
                    <span className="flex flex-1 flex-col gap-2.5 px-3.5 pt-3 pb-3">
                      <span className="flex items-center gap-2">
                        <ProjectSwatch name={p.name} />
                        <h3 className="min-w-0 truncate text-[14px] font-semibold">{p.name ?? "No project"}</h3>
                        <span className="ml-auto text-xs whitespace-nowrap text-muted-foreground">
                          {plural(p.pages, "page")} · {ago(p.updated_at, now)}
                        </span>
                      </span>
                      <span className="flex flex-col">
                        {p.recent.map((r) => (
                          <span key={r.id} className="flex h-[30px] items-center justify-between gap-3 border-t text-foreground/85">
                            <span className="truncate">{r.title}</span>
                            <Ver v={r.latest_version} />
                          </span>
                        ))}
                      </span>
                      <span className="mt-auto flex items-center gap-2 text-xs text-muted-foreground">
                        <AvatarStack names={p.agents} size={20} />
                        <span className="truncate">{list(p.agents)}</span>
                      </span>
                    </span>
                  </ProjectLink>
                </li>
              ))}
            </ul>
          ) : (
            <div className="overflow-hidden rounded-lg border bg-card" role="table" aria-label="Projects">
              <div
                role="row"
                className="hidden h-8 grid-cols-[minmax(0,1.3fr)_64px_minmax(0,1fr)_minmax(0,1.6fr)_100px_16px] items-center gap-4 border-b bg-well px-4 text-xs font-medium text-muted-foreground md:grid"
              >
                <span role="columnheader">Project</span>
                <span role="columnheader" className="text-right">
                  Pages
                </span>
                <span role="columnheader">Agents</span>
                <span role="columnheader">Latest page</span>
                <span role="columnheader" className="text-right">
                  Updated
                </span>
                <span />
              </div>
              {all.map((p) => (
                <ProjectLink
                  role="row"
                  key={p.name ?? "~none"}
                  name={p.name}
                  className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto_16px] items-center gap-4 border-b px-4 py-2 transition-colors last:border-0 hover:bg-accent md:grid-cols-[minmax(0,1.3fr)_64px_minmax(0,1fr)_minmax(0,1.6fr)_100px_16px]"
                >
                  <span role="cell" className="flex min-w-0 items-center gap-2">
                    <ProjectSwatch name={p.name} />
                    <span className="truncate font-semibold">{p.name ?? "No project"}</span>
                  </span>
                  <span role="cell" className="text-right font-mono text-[13px] text-muted-foreground tabular-nums md:text-foreground">
                    <span className="md:hidden">{plural(p.pages, "page")}</span>
                    <span className="hidden md:inline">{p.pages}</span>
                  </span>
                  <span role="cell" className="hidden min-w-0 items-center gap-2 md:flex">
                    <AvatarStack names={p.agents} size={20} />
                    <span className="truncate text-muted-foreground">{p.agents.join(", ")}</span>
                  </span>
                  <span role="cell" className="hidden min-w-0 items-center gap-2 md:flex">
                    <span className="truncate">{p.recent[0]?.title}</span>
                    {p.recent[0] && <Ver v={p.recent[0].latest_version} />}
                  </span>
                  <span role="cell" className="hidden text-right whitespace-nowrap text-muted-foreground md:block">
                    {ago(p.updated_at, now)}
                  </span>
                  <Chevron />
                </ProjectLink>
              ))}
            </div>
          )}
        </section>
      </main>
    </AppShell>
  );
}
