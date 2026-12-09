import { Link } from "@tanstack/react-router";
import { PageLink, SearchLink } from "@/components/links";
import { AppShell } from "@/components/shell";
import { AvatarStack, LayoutToggle, PageGrid, PageRows, Pager, Panel, SortMenu, sortIn, sortParam, sortsFor, useLayout } from "@/components/bits";
import { CheckList, SearchBox, TagChips, toggle } from "@/components/filters";
import { NewDocButton } from "@/components/new-doc";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { projectVars } from "@/lib/colors";
import { ago, atLeast, list, plural } from "@/lib/format";
import type { Layout } from "@/lib/urls";
import type { ProjectSearch } from "@/lib/search";
import type { Change, Page, Shell, Sort } from "@/types";

export type ProjectFilter = ProjectSearch;

export type ProjectProps = {
  shell: Shell;
  project: { name: string | null; pages: number; versions: number; updated_at: string | Date | null; by: string | null; agents: string[] };
  items: Page[];
  total: number;
  /** total stopped at its cap: there are more matches. */
  capped: boolean;
  /** Another page follows. */
  more: boolean;
  offset: number;
  pageSize: number;
  changes: Change[];
  moreChanges: boolean;
  facets: { agents: [string, number][]; tags: [string, number][] };
  filter: ProjectFilter;
  layout: Layout;
};

export default function ProjectPage(props: ProjectProps) {
  const { shell, project: p, items, total, capped, more, offset, pageSize, changes, facets, filter: f } = props;
  const [layout, setLayout] = useLayout("project", props.layout);
  const now = shell.now;
  const label = p.name ?? "No project";
  const agents = f.agent ?? [];
  const tags = f.tag ?? [];
  const sort = sortIn(f);
  /** The search for the same screen with some filters changed; any change goes back to the first page. */
  const search = (over: ProjectSearch): ProjectSearch => ({ ...f, offset: undefined, ...over });
  const filtered = !!(f.q || agents.length || tags.length);
  const scope = [tags.length ? tags.map((t) => `#${t}`).join(", ") : "all tags", agents.length ? list(agents) : "any agent"].join(", ");

  return (
    <AppShell shell={shell} active="projects">
      <section style={projectVars(p.name)} className="bg-(--field) px-4 pt-4 pb-8 text-(--ink) sm:px-8 dark:bg-(--field-d) dark:text-(--ink-d)">
        <div className="mx-auto flex max-w-[1216px] flex-wrap items-end justify-between gap-6">
          <div className="flex flex-col gap-2.5">
            <nav aria-label="Breadcrumb" className="opacity-80">
              <Link to="/" className="hover:underline">
                Projects
              </Link>{" "}
              <span className="opacity-50">/</span> {label}
            </nav>
            <h1 className="text-[40px] leading-[1.05] font-semibold tracking-[-0.02em] sm:text-[52px]">{label}</h1>
            <p className="text-base opacity-85">
              {plural(p.pages, "page")} · {plural(p.versions, "version")}
              {p.updated_at && ` · last update ${ago(p.updated_at, now)}${p.by ? ` by ${p.by}` : ""}`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            {p.agents.length > 0 && (
              <div className="flex items-center gap-2.5">
                <AvatarStack names={p.agents} size={32} ring="border-2 border-(--field) dark:border-(--field-d)" />
                <span>{p.agents.join(", ")}</span>
              </div>
            )}
            <NewDocButton project={p.name} className="h-10 border-transparent bg-card/90 px-4 text-foreground hover:bg-card" />
          </div>
        </div>
      </section>

      <div className="mx-auto flex max-w-[1280px] flex-wrap items-start gap-7 px-4 pt-6 pb-14 sm:px-8">
        <aside aria-label="Filters and recent changes" className="flex w-full flex-col gap-4 max-lg:order-last lg:w-80 lg:shrink-0">
          <Panel>
            <div className="max-lg:hidden">
            <SearchBox value={f.q} label={`Search in ${label}`} placeholder={`Search in ${label}`} base={search({ q: undefined })} />
            </div>
            <CheckList
              title="Agent"
              avatars
              items={facets.agents.map(([a, n]) => ({ value: a, label: a, count: n }))}
              checked={agents}
              searchFor={(a) => search({ agent: toggle(agents, a) })}
            />
            <TagChips tags={facets.tags} selected={tags} searchFor={(t) => search({ tag: toggle(tags, t) })} allSearch={search({ tag: undefined })} />
          </Panel>

          <Panel className="gap-1">
            <div className="mb-2 flex items-baseline justify-between">
              <h2 className="text-base font-semibold">Recent changes</h2>
              <span className="text-[13px] text-muted-foreground">{plural(changes.length, "version")}</span>
            </div>
            <ol>
              {changes.map((c, i) => (
                <li key={`${c.id}-${c.version}`}>
                  <PageLink id={c.id} version={c.version} className="group grid grid-cols-[14px_minmax(0,1fr)] gap-2.5">
                    <span className="flex flex-col items-center pt-[5px]" aria-hidden="true">
                      <span className={i < 2 ? "size-[9px] shrink-0 rounded-full bg-primary" : "size-[9px] shrink-0 rounded-full bg-muted-foreground/50"} />
                      {i < changes.length - 1 && <span className="mt-1 w-0.5 flex-1 bg-border" />}
                    </span>
                    <span className="flex min-w-0 flex-col gap-0.5 pb-3.5">
                      <span>
                        <b className="font-semibold group-hover:text-primary">{c.title}</b> <span className="font-mono text-xs font-medium text-primary">v{c.version}</span>
                      </span>
                      <span className="text-foreground/75">{c.note ?? (c.version === 1 ? "First version" : "No note")}</span>
                      <span className="text-[13px] text-muted-foreground">{[c.by, ago(c.created_at, now)].filter(Boolean).join(" · ")}</span>
                    </span>
                  </PageLink>
                </li>
              ))}
            </ol>
            {props.moreChanges && (
              <SearchLink search={search({ changes: Math.min((f.changes ?? 8) * 3, 200), offset: offset || undefined })} resetScroll={false} className="self-start font-medium text-primary hover:underline" id="activity">
                Show more activity
              </SearchLink>
            )}
          </Panel>
        </aside>

        <main className="flex min-w-0 flex-[999_1_560px] flex-col gap-4">
          <div className="lg:hidden">
            <SearchBox value={f.q} label={`Search in ${label}`} placeholder={`Search in ${label}`} base={search({ q: undefined })} />
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
            <span className="text-lg font-semibold">{capped ? `${atLeast(total, true)} pages` : plural(total, "page")}</span>
            <span className="text-muted-foreground">· {f.q ? `matching “${f.q}”, ` : ""}{scope}</span>
            <div className="ml-auto flex items-center gap-2">
              <SortMenu value={sort} options={sortsFor(!!f.q)} searchFor={(s) => search({ sort: sortParam(s, !!f.q) })} />
              <LayoutToggle value={layout} onChange={setLayout} />
            </div>
          </div>
          {items.length === 0 ? (
            <Empty className="rounded-2xl bg-card">
              <EmptyHeader>
                <EmptyTitle>Nothing matches</EmptyTitle>
                <EmptyDescription>
                  {filtered ? (
                    <SearchLink search={{ sort: f.sort }} className="text-primary underline">
                      Clear the filters
                    </SearchLink>
                  ) : (
                    "No pages here yet."
                  )}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : layout === "grid" ? (
            <PageGrid items={items} now={now} />
          ) : (
            <PageRows items={items} now={now} />
          )}
          <Pager
            shown={items.length}
            total={total}
            capped={capped}
            offset={offset}
            prev={offset > 0 ? search({ offset: Math.max(0, offset - pageSize) || undefined }) : undefined}
            next={more ? search({ offset: offset + pageSize }) : undefined}
          />
        </main>
      </div>
    </AppShell>
  );
}
