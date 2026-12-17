import { Link } from "@tanstack/react-router";
import { SearchLink } from "@/components/links";
import { RecentChanges } from "@/components/changes";
import { AppShell } from "@/components/shell";
import { AvatarStack, LayoutToggle, PageGrid, PageHead, PageRows, Pager, ProjectSwatch, SortMenu, sortIn, sortParam, sortsFor, useLayout } from "@/components/bits";
import { CheckList, SearchBox, TagChips, toggle } from "@/components/filters";
import { NewDocButton } from "@/components/new-doc";
import { ProjectTabs } from "@/components/project-tabs";
import { EmptyProject, NoMatches, clearClass } from "@/components/empty-states";
import { ago, atLeast, list, plural } from "@/lib/format";
import type { Layout } from "@/lib/urls";
import type { ProjectSearch } from "@/lib/search";
import type { Change, Page, Shell, Sort } from "@/types";

export type ProjectFilter = ProjectSearch;

export type ProjectProps = {
  shell: Shell;
  project: { name: string | null; pages: number; versions: number; updated_at: string | Date | null; by: string | null; agents: string[]; notebooks: number };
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
  /** Nothing in it at all: no search, filters or changes to show, only the way to start. */
  const blank = p.pages === 0;
  const scope = [tags.length ? tags.map((t) => `#${t}`).join(", ") : "all tags", agents.length ? list(agents) : "any agent"].join(", ");

  return (
    <AppShell shell={shell} active="projects" project={p.name}>
      <div className="mx-auto flex max-w-[1200px] flex-col gap-5 px-4 pt-5 pb-14 sm:px-8">
        <div className="flex flex-col gap-2">
          <nav aria-label="Breadcrumb" className="text-[13px] text-muted-foreground">
            <Link to="/" className="hover:text-foreground">
              Projects
            </Link>{" "}
            <span className="text-input">/</span> <span className="text-foreground">{label}</span>
          </nav>
          <PageHead
            icon={<ProjectSwatch name={p.name} className="size-2.5" />}
            title={label}
            sub={`${plural(p.pages, "page")} · ${plural(p.versions, "version")}${p.updated_at ? ` · last update ${ago(p.updated_at, now)}${p.by ? ` by ${p.by}` : ""}` : ""}`}
          >
            {p.agents.length > 0 && (
              <span className="mr-2 flex items-center gap-2 text-[13px] text-muted-foreground">
                <AvatarStack names={p.agents} size={20} />
                <span className="max-w-60 truncate">{p.agents.join(", ")}</span>
              </span>
            )}
            {!blank && <NewDocButton project={p.name} />}
          </PageHead>
        </div>
        {p.name !== null && <ProjectTabs project={p.name} pages={p.pages} notebooks={p.notebooks} active="pages" />}

        {blank ? (
          <EmptyProject name={p.name} />
        ) : (
        <div className="flex flex-wrap items-start gap-6">
        <aside aria-label="Filters and recent changes" className="flex w-full flex-col gap-5 max-lg:order-last lg:w-72 lg:shrink-0">
          <div className="flex flex-col gap-5 max-lg:rounded-lg max-lg:border max-lg:bg-card max-lg:p-4">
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
          </div>

          <RecentChanges changes={changes} now={now} more={props.moreChanges ? search({ changes: Math.min((f.changes ?? 8) * 3, 200), offset: offset || undefined }) : undefined} />
        </aside>

        <main className="flex min-w-0 flex-[999_1_560px] flex-col gap-3">
          <div className="lg:hidden">
            <SearchBox value={f.q} label={`Search in ${label}`} placeholder={`Search in ${label}`} base={search({ q: undefined })} />
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
            <span className="font-semibold">{capped ? `${atLeast(total, true)} pages` : plural(total, "page")}</span>
            <span className="text-muted-foreground">· {f.q ? `matching “${f.q}”, ` : ""}{scope}</span>
            <div className="ml-auto flex items-center gap-2">
              <SortMenu value={sort} options={sortsFor(!!f.q)} searchFor={(s) => search({ sort: sortParam(s, !!f.q) })} />
              <LayoutToggle value={layout} onChange={setLayout} />
            </div>
          </div>
          {items.length === 0 ? (
            <NoMatches
              q={f.q}
              clear={
                filtered && (
                  <SearchLink search={{ sort: f.sort }} className={clearClass}>
                    Clear filters
                  </SearchLink>
                )
              }
            />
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
        )}
      </div>
    </AppShell>
  );
}
