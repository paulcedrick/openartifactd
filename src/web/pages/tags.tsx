import { Link } from "@tanstack/react-router";
import { AppShell } from "@/components/shell";
import { LayoutToggle, SortMenu, useLayout } from "@/components/bits";
import { SearchBox } from "@/components/filters";
import { SearchLink } from "@/components/links";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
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
      <div className="mx-auto flex max-w-[1280px] flex-col gap-5 px-4 pt-8 pb-14 sm:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <h1 className="text-[32px] leading-tight font-semibold tracking-[-0.01em]">Tags</h1>
            <p className="text-muted-foreground">Every tag, across projects. Open one to see everything made for it.</p>
          </div>
          <div className="w-full sm:w-72">
            <SearchBox value={f.q} label="Find a tag" placeholder="Find a tag" base={{ sort: f.sort }} />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
          <span className="text-lg font-semibold">{f.q ? `${tags.length} of ${plural(total, "tag")}` : plural(total, "tag")}</span>
          {f.q && <span className="text-muted-foreground">· matching “{f.q}”</span>}
          <div className="ml-auto flex items-center gap-2">
            <SortMenu value={sort} options={SORTS} searchFor={(s) => ({ q: f.q, sort: s === "used" ? undefined : s })} />
            <LayoutToggle value={layout} onChange={setLayout} />
          </div>
        </div>

        {tags.length === 0 ? (
          <Empty className="rounded-2xl bg-card">
            <EmptyHeader>
              <EmptyTitle>{total ? "No tags match" : "No tags yet"}</EmptyTitle>
              <EmptyDescription>
                {total ? (
                  <SearchLink search={{ sort: f.sort }} className="text-primary underline">
                    Show all tags
                  </SearchLink>
                ) : (
                  "Tags show up here when an agent or a person publishes with them."
                )}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : layout === "grid" ? (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))] gap-3">
            {tags.map((t) => (
              <li key={t.tag}>
                <Link
                  to="/t/$tag"
                  params={{ tag: t.tag }}
                  className="flex h-full flex-col gap-1 rounded-2xl bg-card px-4 py-3.5 ring-1 ring-transparent transition-shadow hover:ring-2 hover:ring-primary"
                >
                  <span className="flex items-baseline justify-between gap-2">
                    <b className="truncate text-[15px] font-semibold">#{t.tag}</b>
                    <span className="text-muted-foreground tabular-nums">{t.artifacts}</span>
                  </span>
                  <span className="truncate text-[13px] text-muted-foreground">{someProjects(t.projects)}</span>
                  <span className="text-[13px] text-muted-foreground">{ago(t.updated_at, now)}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <ul className="overflow-hidden rounded-2xl bg-card">
            {tags.map((t) => (
              <li key={t.tag} className="border-b border-border/60 last:border-0">
                <Link
                  to="/t/$tag"
                  params={{ tag: t.tag }}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 px-4 py-3 transition-colors hover:bg-accent sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_6rem_7rem]"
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
      </div>
    </AppShell>
  );
}
