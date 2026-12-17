import { Link } from "@tanstack/react-router";
import { AppShell } from "@/components/shell";
import { LayoutToggle, PageGrid, PageHead, PageRows, Pager, SortMenu, sortIn, sortParam, sortsFor, useLayout } from "@/components/bits";
import { ActiveFilter, CheckList, SearchBox, TagChips, toggle } from "@/components/filters";
import { NewDocButton } from "@/components/new-doc";
import { NoMatches, NothingPublished, clearClass } from "@/components/empty-states";
import { atLeast, list, plural } from "@/lib/format";
import type { Layout } from "@/lib/urls";
import type { EverythingSearch } from "@/lib/search";
import type { Facets, Kind, Page, Shell, Sort } from "@/types";

export type EverythingFilter = EverythingSearch;

export type EverythingProps = {
  shell: Shell;
  items: Page[];
  total: number;
  /** total stopped at its cap: there are more matches. */
  capped: boolean;
  /** Another page follows. */
  more: boolean;
  offset: number;
  pageSize: number;
  facets: Facets;
  filter: EverythingFilter;
  layout: Layout;
};

const NONE = "\u0000none";
const KIND_LABEL = { page: "Pages", doc: "Docs", deck: "Decks", markdown: "Markdown" } as const;

export default function Everything(props: EverythingProps) {
  const { shell, items, total, capped, more, offset, pageSize, facets, filter: f } = props;
  const [layout, setLayout] = useLayout("everything", props.layout);
  const projects = f.project ?? [];
  const agents = f.agent ?? [];
  const tags = f.tag ?? [];
  const kinds = f.kind ?? [];
  const sort = sortIn(f);
  /** The search with some filters changed; any change goes back to the first page. */
  const search = (over: EverythingSearch): EverythingSearch => ({ ...f, offset: undefined, ...over });
  const projectsOn = [...projects, ...(f.none ? [NONE] : [])];
  const toggleProject = (v: string) => (v === NONE ? search({ none: !f.none || undefined }) : search({ project: toggle(projects, v) }));
  const projectLabels = [...projects, ...(f.none ? ["No project"] : [])];
  const filtered = !!(f.q || kinds.length || projectsOn.length || agents.length || tags.length);
  /** Nothing published anywhere: no search, filters or sort to offer, only the way to start. */
  const blank = facets.total === 0;

  return (
    <AppShell shell={shell} active="everything">
      <div className="mx-auto flex max-w-[1200px] flex-col gap-5 px-4 pt-6 pb-14 sm:px-8">
        <PageHead
          title="Everything"
          sub={`${plural(facets.total, "page")} across projects, ${sort === "title" ? "by title" : sort === "created" ? "newest first" : sort === "relevance" ? "best match first" : "most recently updated first"}`}
        >
          {!blank && (
            <>
              <LayoutToggle value={layout} onChange={setLayout} />
              <SortMenu value={sort} options={sortsFor(!!f.q)} searchFor={(s) => search({ sort: sortParam(s, !!f.q) })} />
            </>
          )}
          {!blank && <NewDocButton />}
        </PageHead>
        {blank ? (
          <NothingPublished />
        ) : (
        <div className="flex flex-wrap items-start gap-6">
        <aside aria-label="Filters" className="flex w-full flex-col gap-5 max-lg:order-last max-lg:rounded-lg max-lg:border max-lg:bg-card max-lg:p-4 lg:sticky lg:top-6 lg:w-52 lg:shrink-0">
          {facets.kinds.some(([k]) => k !== "page") && (
            <CheckList
              title="Type"
              items={facets.kinds.map(([k, n]) => ({ value: k, label: KIND_LABEL[k], count: n }))}
              checked={kinds}
              searchFor={(k) => search({ kind: toggle(kinds, k) as Kind[] })}
            />
          )}
          <CheckList
            title="Project"
            items={[
              ...facets.projects.map(([p, n]) => ({ value: p, label: p, count: n })),
              ...(facets.noProject ? [{ value: NONE, label: "No project", count: facets.noProject }] : []),
            ]}
            checked={projectsOn}
            searchFor={toggleProject}
          />
          <CheckList title="Agent" avatars items={facets.agents.map(([a, n]) => ({ value: a, label: a, count: n }))} checked={agents} searchFor={(a) => search({ agent: toggle(agents, a) })} />
          <TagChips tags={facets.tags} selected={tags} searchFor={(t) => search({ tag: toggle(tags, t) })} allSearch={search({ tag: undefined })} />
        </aside>

        <main className="flex min-w-0 flex-[999_1_560px] flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-[240px] flex-1">
              <SearchBox
                value={f.q}
                label="Search all pages"
                placeholder="Search titles and text"
                base={search({ q: undefined })}
              />
            </div>
            {kinds.length > 0 && <ActiveFilter label={`Type: ${list(kinds.map((k) => KIND_LABEL[k]))}`} clear={search({ kind: undefined })} />}
            {projectLabels.length > 0 && <ActiveFilter label={`Project: ${list(projectLabels)}`} clear={search({ project: undefined, none: undefined })} />}
            {agents.length > 0 && <ActiveFilter label={`Agent: ${list(agents)}`} clear={search({ agent: undefined })} />}
            {tags.length > 0 && <ActiveFilter label={`Tags: ${tags.map((t) => `#${t}`).join(" ")}`} clear={search({ tag: undefined })} />}
          </div>
          {items.length === 0 ? (
            <NoMatches
              q={f.q}
              clear={
                filtered && (
                  <Link to="/everything" className={clearClass}>
                    Clear filters
                  </Link>
                )
              }
            />
          ) : layout === "grid" ? (
            <PageGrid items={items} now={shell.now} showProject />
          ) : (
            <PageRows items={items} now={shell.now} showProject />
          )}
          <Pager
            shown={items.length}
            total={total}
            capped={capped}
            offset={offset}
            prev={offset > 0 ? search({ offset: Math.max(0, offset - pageSize) || undefined }) : undefined}
            next={more ? search({ offset: offset + pageSize }) : undefined}
          />
          {filtered && items.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {atLeast(total, capped)} of {facets.total} pages ·{" "}
              <Link to="/everything" className="text-primary hover:underline">
                clear filters
              </Link>
            </p>
          )}
        </main>
        </div>
        )}
      </div>
    </AppShell>
  );
}
