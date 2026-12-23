import { useState, type ReactNode } from "react";
import { useHydrated } from "@tanstack/react-router";
import { ArrowDownWideNarrowIcon, BookOpenTextIcon, CheckIcon, FileIcon, FileTextIcon, ChevronDownIcon, ChevronRightIcon, LayoutGridIcon, ListIcon, PresentationIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { bars, swatchColor } from "@/lib/colors";
import { ago, atLeast, initials } from "@/lib/format";
import { readLayout, saveLayout, type Layout } from "@/lib/urls";
import { PageLink, SearchLink } from "./links";
import type { Kind, Page, Sort } from "@/types";

/** An agent's mark: its initials on a quiet square, the same for every agent so names do the work. */
export function AgentAvatar({ name, size = 22, ring, className }: { name: string; size?: number; ring?: string; className?: string }) {
  return (
    <span
      title={name}
      className={cn("grid shrink-0 place-items-center rounded-[5px] bg-secondary font-mono font-medium text-foreground/80", ring ?? "ring-2 ring-card", className)}
      style={{ width: size, height: size, fontSize: Math.max(8, Math.round(size * 0.4)) }}
      aria-hidden="true"
    >
      {initials(name)}
    </span>
  );
}

export function AvatarStack({ names, size = 22, ring }: { names: string[]; size?: number; ring?: string }) {
  return (
    <span className="flex shrink-0 gap-[3px]">
      {names.slice(0, 4).map((n) => (
        <AgentAvatar key={n} name={n} size={size} ring={ring ?? ""} />
      ))}
    </span>
  );
}

/** A project's marker: a small solid square in the project's colour (grey for no project). */
export function ProjectSwatch({ name, className }: { name: string | null; className?: string }) {
  return <span aria-hidden="true" className={cn("inline-block size-2 shrink-0 rounded-[2px]", className)} style={{ background: swatchColor(name) }} />;
}

const KIND_ICON = { page: FileIcon, doc: FileTextIcon, deck: PresentationIcon, markdown: BookOpenTextIcon } as const;

function VersionBadge({ version }: { version?: number }) {
  if (version === undefined) return null;
  return <span className="absolute top-2 right-2 rounded-[4px] border bg-card px-1.5 py-px font-mono text-[11px] font-medium text-muted-foreground">v{version}</span>;
}

/**
 * A page's preview card: its title on a blank sheet, with a few quiet lines for text. Pages are not
 * captured as pictures, so the card says what the page is rather than drawing something it isn't.
 */
export function PageThumb({ id, version, className, compact, kind = "page", title }: { id: string; version?: number; className?: string; compact?: boolean; kind?: Kind; title?: string }) {
  const [a, b] = bars(id).map((h) => 45 + (h % 45));
  const Icon = KIND_ICON[kind] ?? FileIcon;
  if (kind === "deck")
    return (
      <span className={cn("relative grid place-items-center bg-well", compact ? "p-1.5" : "p-4", className)} aria-hidden="true">
        <span className={cn("flex aspect-video h-full max-w-full min-w-0 flex-col justify-center overflow-hidden bg-[#0f2622] text-white", compact ? "gap-1 rounded-[3px] px-2" : "gap-2 rounded-[5px] px-[9%] shadow-sm")}>
          {title && !compact ? (
            <span className="line-clamp-2 text-[13px] leading-tight font-semibold">{title}</span>
          ) : (
            <span className={cn("block w-3/5 rounded-[2px] bg-white/85", compact ? "h-1" : "h-2")} />
          )}
          <span className={cn("block rounded-[2px] bg-white/30", compact ? "h-[3px]" : "h-1.5")} style={{ width: `${a}%` }} />
          <span className={cn("block bg-[#2aa898]", compact ? "mt-0.5 h-px w-3" : "mt-1 h-[3px] w-8")} />
        </span>
        <VersionBadge version={version} />
      </span>
    );
  return (
    <span className={cn("relative flex flex-col bg-well", compact ? "px-2 pt-2" : "px-4 pt-4", className)} aria-hidden="true">
      <span className={cn("flex flex-1 flex-col border border-b-0 bg-card", compact ? "gap-[3px] rounded-t-[3px] p-1.5" : "gap-2 rounded-t-[5px] px-3.5 pt-3")}>
        <span className={cn("flex min-w-0 items-start text-muted-foreground", compact ? "gap-1" : "gap-1.5")}>
          <Icon className={cn("shrink-0", compact ? "size-2" : "mt-px size-3.5")} />
          {title && !compact ? (
            <span className="line-clamp-2 text-[12.5px] leading-snug font-semibold text-foreground">{title}</span>
          ) : (
            <span className={cn("block w-1/2 rounded-[2px] bg-foreground/70", compact ? "h-1" : "h-2")} />
          )}
        </span>
        <span className={cn("block rounded-[2px] bg-border", compact ? "h-[3px]" : "h-1.5")} style={{ width: `${a}%` }} />
        <span className={cn("block rounded-[2px] bg-border", compact ? "h-[3px]" : "h-1.5")} style={{ width: `${b}%` }} />
        {!compact && <span className="block h-1.5 w-[62%] rounded-[2px] bg-border" />}
      </span>
      {kind === "markdown" && !compact && <span className="absolute bottom-2 left-2 rounded-[4px] border bg-card px-1.5 py-px font-mono text-[11px] font-medium text-muted-foreground">.md</span>}
      <VersionBadge version={version} />
    </span>
  );
}

/** Grid/List switch. Remembers the choice per screen; the server reads it back from the cookie. */
export function useLayout(screen: string, initial: Layout): [Layout, (v: Layout) => void] {
  // The cookie has the latest choice: the data may come from the router's cache, and the whole page from the
  // browser's (Back, or a browser reopened). The first render still has to match the server's HTML, so the cookie
  // is read right after it.
  const hydrated = useHydrated();
  const [chosen, setChosen] = useState<Layout | null>(null);
  return [
    chosen ?? (hydrated ? readLayout(screen) : null) ?? initial,
    (x: Layout) => {
      setChosen(x);
      saveLayout(screen, x);
    },
  ];
}

export function LayoutToggle({ value, onChange }: { value: Layout; onChange: (v: Layout) => void }) {
  return (
    <ToggleGroup
      aria-label="Layout"
      value={[value]}
      onValueChange={(v) => v[0] && onChange(v[0] as Layout)}
      spacing={0}
      className="rounded-md border bg-card p-0.5"
    >
      {(
        [
          ["grid", "Grid", LayoutGridIcon],
          ["list", "List", ListIcon],
        ] as const
      ).map(([id, label, Icon]) => (
        <ToggleGroupItem
          key={id}
          value={id}
          aria-label={`${label} view`}
          className="h-7 gap-1.5 rounded-[4px]! border-0 px-2.5 text-[13px] font-medium text-muted-foreground hover:bg-transparent hover:text-foreground data-pressed:bg-secondary data-pressed:text-foreground"
        >
          <Icon className="size-3.5" />
          {label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

export const SORTS: Partial<Record<Sort, string>> = { updated: "Recently updated", created: "Newest first", oldest: "Oldest first", title: "Title A–Z" };

/** With a search, results come best match first unless another order is picked; without one, newest change first. */
export const defaultSort = (searching: boolean): Sort => (searching ? "relevance" : "updated");
export const sortsFor = (searching: boolean): Partial<Record<Sort, string>> => (searching ? { relevance: "Best match", ...SORTS } : SORTS);
/** The sort in effect for a filter (a best-match sort left over from a cleared search falls back). */
export const sortIn = (f: { q?: string; sort?: Sort }): Sort => (f.sort && (f.sort !== "relevance" || f.q) ? f.sort : defaultSort(!!f.q));
/** The URL value for a picked sort: none for the default. */
export const sortParam = (s: string, searching: boolean): Sort | undefined => (s === defaultSort(searching) ? undefined : (s as Sort));

/** Sort menu; each choice is a link to the same screen with another sort. */
export function SortMenu({ value, searchFor, options = SORTS }: { value: string; searchFor: (s: string) => Record<string, unknown>; options?: Partial<Record<string, string>> }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn(buttonVariants({ variant: "outline" }), "h-8 bg-card")}>
        <ArrowDownWideNarrowIcon className="text-muted-foreground" />
        {options[value]}
        <ChevronDownIcon className="text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {Object.entries(options).map(([k, label]) => (
          <DropdownMenuItem key={k} render={<SearchLink search={searchFor(k)} />}>
            <span className="flex-1">{label}</span>
            {k === value && <CheckIcon />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A passage of page text with the words found marked. The text is plain: matches come between ⟦ and ⟧. */
export function Snippet({ text, className }: { text: string; className?: string }) {
  const parts = text.split(/(\u27e6[^\u27e7]*\u27e7)/);
  return (
    <span className={className}>
      {parts.map((p, i) =>
        p.startsWith("\u27e6") ? (
          <mark key={i} className="rounded-[3px] bg-primary/15 px-0.5 text-foreground">
            {p.slice(1, -1)}
          </mark>
        ) : (
          p
        ),
      )}
    </span>
  );
}

export function PageGrid({ items, now, showProject }: { items: Page[]; now: number; showProject?: boolean }) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,230px),1fr))] gap-4">
      {items.map((it) => (
        <li key={it.id}>
          <PageLink id={it.id} className="group flex h-full flex-col overflow-hidden rounded-lg border bg-card transition-colors hover:border-foreground/30">
            <PageThumb id={it.id} kind={it.kind} title={it.title} version={it.latest_version} className="h-32 border-b" />
            <span className="flex flex-1 flex-col gap-1.5 px-3.5 pt-3 pb-3.5">
              <h3 className="text-[14px] leading-snug font-semibold">{it.title}</h3>
              {it.snippet && <Snippet text={it.snippet} className="line-clamp-3 text-[13px] text-muted-foreground" />}
              <span className="mt-auto flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground">
                {showProject && <ProjectSwatch name={it.project} />}
                <span className="truncate">{[showProject ? (it.project ?? "No project") : null, it.by, ago(it.updated_at, now)].filter(Boolean).join(" · ")}</span>
              </span>
            </span>
          </PageLink>
        </li>
      ))}
    </ul>
  );
}

export function PageRows({ items, now, showProject }: { items: Page[]; now: number; showProject?: boolean }) {
  return (
    <ul className="overflow-hidden rounded-lg border bg-card">
      {items.map((it) => (
        <li key={it.id} className="border-b last:border-0">
          <PageLink id={it.id} className="grid grid-cols-[64px_minmax(0,1fr)_auto] items-center gap-4 px-4 py-3 transition-colors hover:bg-accent sm:grid-cols-[76px_minmax(0,1fr)_auto]">
            <PageThumb id={it.id} kind={it.kind} compact className="h-11 overflow-hidden rounded-[4px] border sm:h-12" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <h3 className="truncate font-semibold">{it.title}</h3>
              {it.snippet ? (
                <Snippet text={it.snippet} className="line-clamp-2 text-[13px] text-muted-foreground" />
              ) : (
                it.summary && <span className="truncate text-[13px] text-muted-foreground">{it.summary}</span>
              )}
              <span className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground">
                {showProject && <ProjectSwatch name={it.project} />}
                <span className="truncate">
                  {[showProject ? (it.project ?? "No project") : null, it.by].filter(Boolean).join(" · ")}
                  {it.tags.length > 0 && <span className="text-muted-foreground/80"> · {it.tags.map((t) => `#${t}`).join(" ")}</span>}
                </span>
              </span>
            </span>
            <span className="flex flex-col items-end gap-1 text-[13px] whitespace-nowrap text-muted-foreground">
              <span className="rounded-[4px] border px-1.5 py-px font-mono text-[11px]">v{it.latest_version}</span>
              <span>{ago(it.updated_at, now)}</span>
            </span>
          </PageLink>
        </li>
      ))}
    </ul>
  );
}

export function Pager({
  shown,
  total,
  capped,
  offset,
  prev,
  next,
}: {
  shown: number;
  total: number;
  capped?: boolean;
  offset: number;
  prev?: Record<string, unknown>;
  next?: Record<string, unknown>;
}) {
  if (total === 0) return null;
  return (
    <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
      <span>
        Showing {shown === total && !capped ? shown : `${offset + 1}–${offset + shown}`} of {atLeast(total, capped)}
      </span>
      {(prev || next) && (
        <span className="flex gap-2">
          <SearchLink aria-disabled={!prev} search={prev ?? {}} disabled={!prev} className={cn(buttonVariants({ variant: "outline" }), "bg-card", !prev && "pointer-events-none opacity-50")}>
            Previous
          </SearchLink>
          <SearchLink aria-disabled={!next} search={next ?? {}} disabled={!next} className={cn(buttonVariants({ variant: "outline" }), "bg-card", !next && "pointer-events-none opacity-50")}>
            Next
          </SearchLink>
        </span>
      )}
    </div>
  );
}

export function Chevron() {
  return <ChevronRightIcon className="size-4 text-muted-foreground/70" aria-hidden="true" />;
}

export function Panel({ children, className, ...rest }: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLElement>) {
  return (
    <section className={cn("flex flex-col gap-4 rounded-lg border bg-card p-4", className)} {...rest}>
      {children}
    </section>
  );
}

/** Placeholder lines while a doc loads. */
export function DocLines() {
  return (
    <div className="flex animate-pulse flex-col gap-3 px-[54px] py-1" aria-label="Loading the doc" role="status">
      <span className="h-8 w-2/3 rounded-md bg-muted" />
      <span className="h-4 w-full rounded bg-muted" />
      <span className="h-4 w-11/12 rounded bg-muted" />
      <span className="h-4 w-4/5 rounded bg-muted" />
    </div>
  );
}

/** A screen's heading row: title and a short line of counts, with the screen's controls on the right. */
export function PageHead({ title, sub, children, icon }: { title: ReactNode; sub?: ReactNode; children?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
      <div className="min-w-0">
        <h1 className="flex items-center gap-2 text-[22px] leading-tight font-semibold tracking-[-0.01em]">
          {icon}
          <span className="min-w-0 truncate">{title}</span>
        </h1>
        {sub && <p className="mt-1 text-muted-foreground">{sub}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** The version number of a page, as a small mono badge. */
export function Ver({ v, className }: { v: number; className?: string }) {
  return <span className={cn("shrink-0 rounded-[4px] border px-1.5 py-px font-mono text-[11px] font-medium text-muted-foreground", className)}>v{v}</span>;
}
