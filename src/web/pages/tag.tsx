import { Link } from "@tanstack/react-router";
import { SearchLink } from "@/components/links";
import { AppShell } from "@/components/shell";
import { AvatarStack, LayoutToggle, PageGrid, PageRows, Pager, Panel, SortMenu, sortIn, sortParam, sortsFor, useLayout } from "@/components/bits";
import { RecentChanges } from "@/components/changes";
import { CheckList, SearchBox, TagChips, toggle } from "@/components/filters";
import { MergeTag, RenameTag } from "@/components/rename-tag";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { projectVars } from "@/lib/colors";
import { ago, atLeast, list, plural } from "@/lib/format";
import type { Layout } from "@/lib/urls";
import type { TagSearch } from "@/lib/search";
import type { Change, Page, Shell } from "@/types";
import type { When } from "@/lib/format";

export type TagProps = {
  shell: Shell;
  tag: {
    name: string;
    artifacts: number;
    versions: number;
    updated_at: When;
    by: string | null;
    agents: string[];
    projects: [string | null, number][];
    related: [string, number][];
  };
  /** Other tags that look like the same one, with their counts. */
  similar: [string, number][];
  /** Owners and admins may rename and merge tags. */
  manage: boolean;
  items: Page[];
  total: number;
  capped: boolean;
  more: boolean;
  offset: number;
  pageSize: number;
  changes: Change[];
  moreChanges: boolean;
  filter: TagSearch;
  layout: Layout;
};

/** Every artifact with one tag, across projects: a feature's plans, options and walkthroughs in one place. */
export default function TagPage(props: TagProps) {
  const { shell, tag: t, similar, manage, items, total, capped, more, offset, pageSize, changes, filter: f } = props;
  const [layout, setLayout] = useLayout("tag", props.layout);
  const now = shell.now;
  const also = f.tag ?? [];
  const projects = f.project ?? [];
  const named = t.projects.filter((p): p is [string, number] => p[0] !== null);
  const sort = sortIn(f);
  const search = (over: TagSearch): TagSearch => ({ ...f, offset: undefined, ...over });
  const filtered = !!(f.q || also.length || projects.length);
  const scope = [also.length ? `also ${also.map((x) => `#${x}`).join(", ")}` : null, projects.length ? `in ${list(projects)}` : "all projects"].filter(Boolean).join(", ");

  return (
    <AppShell shell={shell} active="tags">
      <section style={projectVars(`#${t.name}`)} className="bg-(--field) px-4 pt-4 pb-8 text-(--ink) sm:px-8 dark:bg-(--field-d) dark:text-(--ink-d)">
        <div className="mx-auto flex max-w-[1216px] flex-wrap items-end justify-between gap-6">
          <div className="flex min-w-0 flex-col gap-2.5">
            <nav aria-label="Breadcrumb" className="opacity-80">
              <Link to="/tags" className="hover:underline">
                Tags
              </Link>{" "}
              <span className="opacity-50">/</span> #{t.name}
            </nav>
            <h1 className="text-[40px] leading-[1.05] font-semibold tracking-[-0.02em] break-words sm:text-[52px]">#{t.name}</h1>
            <p className="text-base opacity-85">
              {plural(t.artifacts, "page")} · {named.length ? plural(named.length, "project") : "no project"}
              {` · last update ${ago(t.updated_at, now)}${t.by ? ` by ${t.by}` : ""}`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            {t.agents.length > 0 && (
              <div className="flex items-center gap-2.5">
                <AvatarStack names={t.agents} size={32} ring="border-2 border-(--field) dark:border-(--field-d)" />
                <span>{t.agents.join(", ")}</span>
              </div>
            )}
            {manage && <RenameTag tag={t.name} className="h-10 border-transparent bg-card/90 px-4 text-foreground hover:bg-card" />}
          </div>
        </div>
      </section>

      <div className="mx-auto flex max-w-[1280px] flex-wrap items-start gap-7 px-4 pt-6 pb-14 sm:px-8">
        <aside aria-label="Filters and recent changes" className="flex w-full flex-col gap-4 max-lg:order-last lg:w-80 lg:shrink-0">
          <Panel>
            <div className="max-lg:hidden">
              <SearchBox value={f.q} label={`Search in #${t.name}`} placeholder={`Search in #${t.name}`} base={search({ q: undefined })} />
            </div>
            <TagChips title="Also tagged" allTags={false} tags={t.related} selected={also} searchFor={(x) => search({ tag: toggle(also, x) })} allSearch={search({ tag: undefined })} />
            {named.length > 1 && (
              <CheckList
                title="Project"
                items={named.map(([p, n]) => ({ value: p, label: p, count: n }))}
                checked={projects}
                searchFor={(p) => search({ project: toggle(projects, p) })}
              />
            )}
          </Panel>

          {similar.length > 0 && (
            <Panel aria-label="Similar tags" className="gap-2">
              <h2 className="text-base font-semibold">Similar tags</h2>
              <p className="text-[13px] text-muted-foreground">These look like another spelling of #{t.name}.</p>
              <ul className="flex flex-col gap-1.5">
                {similar.map(([s, n]) => (
                  <li key={s} className="flex items-center justify-between gap-2">
                    <Link to="/t/$tag" params={{ tag: s }} className="truncate hover:text-primary">
                      #{s} <span className="text-muted-foreground/70 tabular-nums">{n}</span>
                    </Link>
                    {manage && <MergeTag from={s} into={t.name} count={n} />}
                  </li>
                ))}
              </ul>
            </Panel>
          )}

          <RecentChanges
            changes={changes}
            now={now}
            showProject
            more={props.moreChanges ? search({ changes: Math.min((f.changes ?? 8) * 3, 200), offset: offset || undefined }) : undefined}
          />
        </aside>

        <main className="flex min-w-0 flex-[999_1_560px] flex-col gap-4">
          <div className="lg:hidden">
            <SearchBox value={f.q} label={`Search in #${t.name}`} placeholder={`Search in #${t.name}`} base={search({ q: undefined })} />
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
                    "No pages with this tag."
                  )}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : layout === "grid" ? (
            <PageGrid items={items} now={now} showProject />
          ) : (
            <PageRows items={items} now={now} showProject />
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
