import { PageLink, ProjectLink } from "@/components/links";
import { AppShell } from "@/components/shell";
import { AvatarStack, Chevron, LayoutToggle, PageThumb, ProjectArt, SortMenu, useLayout } from "@/components/bits";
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
  const now = shell.now;

  if (totals.pages === 0)
    return (
      <AppShell shell={shell} active="projects">
        <FirstRun appUrl={shell.site.appUrl} />
      </AppShell>
    );

  return (
    <AppShell shell={shell} active="projects">
      <main className="mx-auto flex max-w-[1280px] flex-col gap-8 px-4 pt-7 pb-14 sm:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[34px] leading-[1.05] font-semibold tracking-[-0.02em] sm:text-[40px]">Projects</h1>
            <p className="mt-2 text-base text-muted-foreground">
              {plural(named.length, "project")} · {plural(totals.pages, "page")} from {plural(totals.agents, "agent")}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <LayoutToggle value={layout} onChange={setLayout} />
            <SortMenu value={sort} options={SORTS} searchFor={(s) => ({ sort: s === "activity" ? undefined : s })} />
          </div>
        </div>

        <section aria-labelledby="recent-h" className="flex flex-col gap-3">
          <h2 id="recent-h" className="text-[15px] font-semibold text-foreground/80">
            Recently updated
          </h2>
          <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] gap-4">
            {recent.map((r) => (
              <li key={r.id}>
                <PageLink id={r.id} className="flex items-center gap-3 rounded-xl border bg-card p-2.5 transition-colors hover:border-primary">
                  <PageThumb id={r.id} kind={r.kind} compact className="h-[50px] w-[72px] shrink-0 rounded-[7px]" />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate font-semibold">{r.title}</span>
                    <span className="truncate text-[13px] text-muted-foreground">
                      {r.project ?? "No project"} · v{r.latest_version} · {ago(r.updated_at, now)}
                    </span>
                  </span>
                </PageLink>
              </li>
            ))}
          </ul>
        </section>

        {layout === "grid" ? (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,380px),1fr))] gap-6" aria-label="Projects">
            {sorted.map((p) => (
              <li key={p.name}>
                <ProjectLink name={p.name} className="flex h-full flex-col overflow-hidden rounded-[18px] bg-card ring-primary transition-shadow hover:ring-2">
                  <ProjectArt name={p.name} className="h-[190px]" />
                  <span className="flex flex-1 flex-col gap-3 px-5 pt-[18px] pb-5">
                    <span className="flex items-baseline justify-between gap-3">
                      <h2 className="text-[22px] font-semibold tracking-[-0.01em]">{p.name}</h2>
                      <span className="whitespace-nowrap text-muted-foreground">
                        {plural(p.pages, "page")} · {ago(p.updated_at, now)}
                      </span>
                    </span>
                    <span className="flex flex-col border-t border-border/60">
                      {p.recent.map((r) => (
                        <span key={r.id} className="flex justify-between gap-3 border-b border-border/60 py-2">
                          <span className="truncate font-medium">{r.title}</span>
                          <span className="font-mono text-xs whitespace-nowrap text-muted-foreground">v{r.latest_version}</span>
                        </span>
                      ))}
                    </span>
                    <span className="mt-auto flex items-center gap-2 text-[13px] text-muted-foreground">
                      <AvatarStack names={p.agents} />
                      <span className="ml-1 truncate">{list(p.agents)}</span>
                    </span>
                  </span>
                </ProjectLink>
              </li>
            ))}
            {loose && (
              <li>
                <ProjectLink name={null} className="flex h-full min-h-[220px] flex-col justify-between gap-4 rounded-[18px] border-2 border-dashed border-input p-6 ring-primary transition-shadow hover:ring-2">
                  <span className="flex flex-col gap-1.5">
                    <h2 className="text-[22px] font-semibold tracking-[-0.01em]">No project</h2>
                    <span className="text-muted-foreground">Pages published without a project land here. {plural(loose.pages, "page")}.</span>
                  </span>
                  {loose.recent[0] && (
                    <span className="flex items-center gap-3 rounded-xl bg-card p-3">
                      <PageThumb id={loose.recent[0].id} compact className="h-10 w-14 shrink-0 rounded-md" />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <b className="truncate font-semibold">{loose.recent[0].title}</b>
                        <span className="text-[13px] text-muted-foreground">{[loose.recent[0].by, ago(loose.recent[0].updated_at, now)].filter(Boolean).join(" · ")}</span>
                      </span>
                      <span className="font-mono text-xs text-muted-foreground">v{loose.recent[0].latest_version}</span>
                    </span>
                  )}
                </ProjectLink>
              </li>
            )}
          </ul>
        ) : (
          <div className="overflow-hidden rounded-[18px] bg-card" role="table" aria-label="Projects">
            <div role="row" className="hidden grid-cols-[120px_minmax(0,1.2fr)_minmax(0,1.6fr)_minmax(0,1fr)_110px_16px] items-center gap-5 border-b border-border/60 px-5 py-3 text-[13px] text-muted-foreground md:grid">
              <span role="columnheader" aria-label="Preview" />
              <span role="columnheader">Project</span>
              <span role="columnheader">Latest page</span>
              <span role="columnheader">Agents</span>
              <span role="columnheader">Updated</span>
              <span />
            </div>
            {[...sorted, ...(loose ? [loose] : [])].map((p) => (
              <ProjectLink
                role="row"
                key={p.name ?? "~none"}
                name={p.name}
                className="grid grid-cols-[88px_minmax(0,1fr)_16px] items-center gap-4 border-b border-border/60 px-4 py-3.5 transition-colors last:border-0 hover:bg-accent md:grid-cols-[120px_minmax(0,1.2fr)_minmax(0,1.6fr)_minmax(0,1fr)_110px_16px] md:gap-5 md:px-5"
              >
                {p.name === null ? (
                  <span role="cell" className="h-[72px] rounded-[10px] border-2 border-dashed border-input" />
                ) : (
                  <span role="cell">
                    <ProjectArt name={p.name} small className="h-[72px] rounded-[10px]" />
                  </span>
                )}
                <span role="cell" className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate text-lg font-semibold">{p.name ?? "No project"}</span>
                  <span className="text-muted-foreground">
                    {plural(p.pages, "page")}
                    <span className="md:hidden"> · {ago(p.updated_at, now)}</span>
                  </span>
                </span>
                <span role="cell" className="hidden min-w-0 flex-col gap-0.5 md:flex">
                  <span className="truncate font-medium">{p.recent[0]?.title}</span>
                  <span className="font-mono text-xs text-muted-foreground">v{p.recent[0]?.latest_version}</span>
                </span>
                <span role="cell" className="hidden min-w-0 items-center gap-2 md:flex">
                  <AvatarStack names={p.agents} size={24} />
                  <span className="ml-1 truncate text-foreground/75">{p.agents.join(", ")}</span>
                </span>
                <span role="cell" className="hidden whitespace-nowrap text-foreground/75 md:block">
                  {ago(p.updated_at, now)}
                </span>
                <Chevron />
              </ProjectLink>
            ))}
          </div>
        )}
      </main>
    </AppShell>
  );
}
