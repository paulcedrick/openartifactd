import { Link } from "@tanstack/react-router";
import { AppShell } from "@/components/shell";
import { LayoutToggle, PageHead, SortMenu, useLayout } from "@/components/bits";
import { SearchBox } from "@/components/filters";
import { SearchLink } from "@/components/links";
import { TagIcon } from "lucide-react";
import { EmptyCard, NoMatches, NothingPublished, clearClass, nothingPublished } from "@/components/empty-states";
import { ago, plural } from "@/lib/format";
import type { Layout } from "@/lib/urls";
import type { TagsSearch, TagsSort } from "@/lib/search";
import type { Shell } from "@/types";
import type { When } from "@/lib/format";

export type TagRow = { tag: string; artifacts: number; projects: string[]; updated_at: When };

export type TagsProps = { shell: Shell; tags: TagRow[]; total: number; filter: TagsSearch; layout: Layout };

const SORTS: Record<TagsSort, string> = { used: "Most used", recent: "Recently updated", name: "Name A–Z" };

/** "infra, metrics and 2 more" */
const someProjects = (ps: string[]) => (ps.length === 0 ? "No project" : ps.length <= 2 ? ps.join(", ") : `${ps.slice(0, 2).join(", ")} and ${ps.length - 2} more`);

/** Every tag in the workspace, with how many artifacts carry it and where. */
export default function TagsPage({ shell, tags, total, filter: f, layout: initial }: TagsProps) {
  const [layout, setLayout] = useLayout("tags", initial);
  const now = shell.now;
  const sort: TagsSort = f.sort ?? "used";

  return (
    <AppShell shell={shell} active="tags">
      <div className="mx-auto flex max-w-[1200px] flex-col gap-5 px-4 pt-6 pb-14 sm:px-8">
        <PageHead title="Tags" sub="Every tag, across projects. Open one to see everything made for it.">
          {total > 0 && (
            <div className="w-full sm:w-64">
              <SearchBox value={f.q} label="Find a tag" placeholder="Find a tag" base={{ sort: f.sort }} />
            </div>
          )}
        </PageHead>

        {total === 0 ? (
          nothingPublished(shell) ? (
            <NothingPublished />
          ) : (
            <EmptyCard icon={<TagIcon />} title="No tags yet">
              Tags show up here when an agent or a person publishes with them.
            </EmptyCard>
          )
        ) : (
        <>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
          <span className="font-semibold">{f.q ? `${tags.length} of ${plural(total, "tag")}` : plural(total, "tag")}</span>
          {f.q && <span className="text-muted-foreground">· matching “{f.q}”</span>}
          <div className="ml-auto flex items-center gap-2">
            <SortMenu value={sort} options={SORTS} searchFor={(s) => ({ q: f.q, sort: s === "used" ? undefined : s })} />
            <LayoutToggle value={layout} onChange={setLayout} />
          </div>
        </div>

        {tags.length === 0 ? (
          <NoMatches
            q={f.q}
            clear={
              <SearchLink search={{ sort: f.sort }} className={clearClass}>
                Show all tags
              </SearchLink>
            }
          />
        ) : layout === "grid" ? (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))] gap-3">
            {tags.map((t) => (
              <li key={t.tag}>
                <Link
                  to="/t/$tag"
                  params={{ tag: t.tag }}
                  className="flex h-full flex-col gap-1 rounded-lg border bg-card px-3.5 py-3 transition-colors hover:border-foreground/30"
                >
                  <span className="flex items-baseline justify-between gap-2">
                    <b className="truncate font-semibold">#{t.tag}</b>
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">{t.artifacts}</span>
                  </span>
                  <span className="truncate text-[13px] text-muted-foreground">{someProjects(t.projects)}</span>
                  <span className="text-xs text-muted-foreground">{ago(t.updated_at, now)}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <ul className="overflow-hidden rounded-lg border bg-card">
            {tags.map((t) => (
              <li key={t.tag} className="border-b last:border-0">
                <Link
                  to="/t/$tag"
                  params={{ tag: t.tag }}
                  className="grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 px-4 py-2 transition-colors hover:bg-accent sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_6rem_7rem]"
                >
                  <b className="truncate font-semibold">#{t.tag}</b>
                  <span className="text-right text-muted-foreground tabular-nums sm:order-last sm:text-[13px]">{ago(t.updated_at, now)}</span>
                  <span className="truncate text-[13px] text-muted-foreground sm:text-sm">{someProjects(t.projects)}</span>
                  <span className="text-right text-[13px] text-muted-foreground tabular-nums sm:text-sm">{plural(t.artifacts, "page")}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        </>
        )}
      </div>
    </AppShell>
  );
}
