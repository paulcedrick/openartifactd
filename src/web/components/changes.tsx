import { PageLink, SearchLink } from "@/components/links";
import { Panel } from "@/components/bits";
import { ago, plural } from "@/lib/format";
import type { Change } from "@/types";

/** Recent versions as a timeline: what changed, by whom, when. `more` is the search that shows more of them. */
export function RecentChanges({ changes, now, more, showProject }: { changes: Change[]; now: number; more?: Record<string, unknown>; showProject?: boolean }) {
  return (
    <Panel className="gap-1">
      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="text-[13px] font-semibold">Recent changes</h2>
        <span className="text-xs text-muted-foreground">{plural(changes.length, "version")}</span>
      </div>
      <ol>
        {changes.map((c, i) => (
          <li key={`${c.id}-${c.version}`}>
            <PageLink id={c.id} version={c.version} className="group grid grid-cols-[14px_minmax(0,1fr)] gap-2.5">
              <span className="flex flex-col items-center pt-[5px]" aria-hidden="true">
                <span className={i < 2 ? "size-2 shrink-0 rounded-full bg-primary" : "size-2 shrink-0 rounded-full bg-input"} />
                {i < changes.length - 1 && <span className="mt-1 w-0.5 flex-1 bg-border" />}
              </span>
              <span className="flex min-w-0 flex-col gap-0.5 pb-3.5">
                <span>
                  <b className="font-semibold group-hover:text-primary">{c.title}</b> <span className="font-mono text-[11px] font-medium text-muted-foreground">v{c.version}</span>
                </span>
                <span className="text-[13px] text-foreground/80">{c.note ?? (c.version === 1 ? "First version" : "No note")}</span>
                <span className="text-xs text-muted-foreground">{[showProject ? (c.project ?? "No project") : null, c.by, ago(c.created_at, now)].filter(Boolean).join(" · ")}</span>
              </span>
            </PageLink>
          </li>
        ))}
      </ol>
      {more && (
        <SearchLink search={more} resetScroll={false} className="self-start text-[13px] font-medium text-primary hover:underline" id="activity">
          Show more activity
        </SearchLink>
      )}
    </Panel>
  );
}
