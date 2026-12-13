import { useState, type ReactNode } from "react";
import { ArrowDownWideNarrowIcon, CheckIcon, FileTextIcon, ChevronDownIcon, ChevronRightIcon, LayoutGridIcon, ListIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { avatarColor, bars, pageVars, projectVars } from "@/lib/colors";
import { ago, atLeast, initials } from "@/lib/format";
import { readLayout, saveLayout, type Layout } from "@/lib/urls";
import { PageLink, SearchLink } from "./links";
import type { Kind, Page, Sort } from "@/types";

export function AgentAvatar({ name, size = 22, ring, className }: { name: string; size?: number; ring?: string; className?: string }) {
  return (
    <span
      title={name}
      className={cn("grid shrink-0 place-items-center rounded-full font-semibold text-stone-900", ring ?? "border-2 border-card", className)}
      style={{ width: size, height: size, background: avatarColor(name), fontSize: Math.max(8, Math.round(size * 0.38)) }}
      aria-hidden="true"
    >
      {initials(name)}
    </span>
  );
}

export function AvatarStack({ names, size = 22, ring }: { names: string[]; size?: number; ring?: string }) {
  return (
    <span className="flex shrink-0">
      {names.slice(0, 4).map((n, i) => (
        <AgentAvatar key={n} name={n} size={size} ring={ring} className={i ? "-ml-1.5" : undefined} />
      ))}
    </span>
  );
}

/** The abstract page preview used on cards and rows, tinted per page. */
export function PageThumb({ id, version, className, compact, kind }: { id: string; version?: number; className?: string; compact?: boolean; kind?: Kind }) {
  const [a, b, c] = bars(id);
  if (kind === "doc") return <DocThumb id={id} version={version} className={className} compact={compact} />;
  if (kind === "deck") return <DeckThumb id={id} version={version} className={className} compact={compact} />;
  return (
    <span style={pageVars(id)} className={cn("relative flex flex-col gap-2 bg-(--tint) dark:bg-(--tint-d)", compact ? "gap-1 p-2" : "p-4", className)} aria-hidden="true">
      <span className={cn("block w-1/2 rounded-[3px] bg-(--ink) dark:bg-(--ink-d)", compact ? "h-1.5" : "h-2.5")} />
      <span className={cn("block w-[85%] rounded-[3px] bg-white/90 dark:bg-white/15", compact ? "h-1" : "h-1.5")} />
      <span className={cn("flex flex-1 items-end gap-2 rounded-lg bg-white dark:bg-white/10", compact ? "gap-1 rounded-[4px] p-1" : "p-2.5")}>
        {[a, b, c].map((h, i) => (
          <span key={i} className="block flex-1 rounded-[3px] bg-(--ac)" style={{ height: `${h}%` }} />
        ))}
      </span>
      {version !== undefined && (
        <span className="absolute top-2.5 right-2.5 rounded-md bg-white px-1.5 py-0.5 font-mono text-xs font-medium text-stone-900 dark:bg-stone-900 dark:text-stone-100">v{version}</span>
      )}
    </span>
  );
}

/** A doc's preview: a sheet of text lines with a heading, tinted per doc. */
function DocThumb({ id, version, className, compact }: { id: string; version?: number; className?: string; compact?: boolean }) {
  const widths = bars(id + "doc").map((h) => 55 + (h % 40));
  return (
    <span style={pageVars(id)} className={cn("relative flex flex-col bg-(--tint) dark:bg-(--tint-d)", compact ? "px-2 pt-1.5" : "px-5 pt-4", className)} aria-hidden="true">
      <span className={cn("flex flex-1 flex-col rounded-t-md bg-white shadow-[0_1px_2px_rgba(0,0,0,.06)] dark:bg-white/10", compact ? "gap-[3px] rounded-t-[3px] p-1.5" : "gap-2 p-3.5")}>
        <span className={cn("flex items-center gap-1.5", compact && "gap-1")}>
          <FileTextIcon className={cn("shrink-0 text-(--ac)", compact ? "size-2" : "size-3.5")} />
          <span className={cn("block w-1/2 rounded-[3px] bg-(--ink) dark:bg-(--ink-d)", compact ? "h-1" : "h-2.5")} />
        </span>
        {widths.map((w, i) => (
          <span key={i} className={cn("block rounded-[2px] bg-stone-200 dark:bg-white/20", compact ? "h-[3px]" : "h-1.5")} style={{ width: `${w}%` }} />
        ))}
        {!compact && <span className="block h-1.5 w-[70%] rounded-[2px] bg-stone-200 dark:bg-white/20" />}
      </span>
      {version !== undefined && (
        <span className="absolute top-2.5 right-2.5 rounded-md bg-white px-1.5 py-0.5 font-mono text-xs font-medium text-stone-900 dark:bg-stone-900 dark:text-stone-100">v{version}</span>
      )}
    </span>
  );
}

/** A deck's preview: a 16:9 slide with a heading and a bar or two, over the next slide's edge, tinted per deck. */
function DeckThumb({ id, version, className, compact }: { id: string; version?: number; className?: string; compact?: boolean }) {
  const [a, b] = bars(id + "deck");
  return (
    <span style={pageVars(id)} className={cn("relative grid place-items-center bg-(--tint) dark:bg-(--tint-d)", compact ? "p-1.5" : "p-4", className)} aria-hidden="true">
      <span className="relative aspect-video max-h-full w-[86%]">
        <span className={cn("absolute inset-0 translate-x-[5%] translate-y-[7%] bg-white/60 dark:bg-white/10", compact ? "rounded-[3px]" : "rounded-md")} />
        <span className={cn("absolute inset-0 flex flex-col justify-center bg-white shadow-[0_1px_3px_rgba(0,0,0,.08)] dark:bg-stone-800", compact ? "gap-[3px] rounded-[3px] px-1.5" : "gap-2 rounded-md px-[9%]")}>
          <span className={cn("block w-3/5 rounded-[2px] bg-(--ink) dark:bg-(--ink-d)", compact ? "h-1" : "h-2.5")} />
          <span className={cn("block rounded-[2px] bg-stone-200 dark:bg-white/20", compact ? "h-[3px]" : "h-1.5")} style={{ width: `${40 + (a! % 35)}%` }} />
          <span className={cn("flex items-end gap-[6%]", compact ? "mt-0.5 h-2" : "mt-1 h-[28%]")}>
            <span className="block w-[14%] rounded-[2px] bg-(--ac)" style={{ height: `${a}%` }} />
            <span className="block w-[14%] rounded-[2px] bg-stone-200 dark:bg-white/20" style={{ height: `${b}%` }} />
            <span className="block w-[14%] rounded-[2px] bg-stone-200 dark:bg-white/20" style={{ height: `${Math.max(20, (a! + b!) / 2)}%` }} />
          </span>
        </span>
      </span>
      {version !== undefined && (
        <span className="absolute top-2.5 right-2.5 rounded-md bg-white px-1.5 py-0.5 font-mono text-xs font-medium text-stone-900 dark:bg-stone-900 dark:text-stone-100">v{version}</span>
      )}
    </span>
  );
}

/** Two tilted sheets on the project's colour field. */
export function ProjectArt({ name, className, small }: { name: string | null; className?: string; small?: boolean }) {
  const [a, b, c] = bars(name ?? "none");
  return (
    <span style={projectVars(name)} className={cn("relative block overflow-hidden bg-(--field) dark:bg-(--field-d)", className)} aria-hidden="true">
      <span
        className={cn(
          "absolute flex -rotate-6 flex-col rounded-[10px] bg-white shadow-[0_6px_16px_rgba(0,0,0,.08)] dark:bg-stone-800",
          small ? "top-3.5 left-4 h-16 w-14 gap-1 rounded-md p-2" : "top-[42px] left-[14%] h-[170px] w-[54%] gap-[7px] p-3.5",
        )}
      >
        <span className={cn("block w-3/5 rounded-[3px] bg-(--ink) dark:bg-(--ink-d)", small ? "h-1" : "h-2")} />
        {!small && <span className="block h-[5px] w-[85%] rounded-[3px] bg-stone-200 dark:bg-stone-700" />}
        {!small && <span className="block h-[5px] w-[70%] rounded-[3px] bg-stone-200 dark:bg-stone-700" />}
      </span>
      <span
        className={cn(
          "absolute flex rotate-[4deg] flex-col rounded-[10px] bg-white shadow-[0_8px_20px_rgba(0,0,0,.10)] dark:bg-stone-800",
          small ? "top-2.5 left-[38px] h-[68px] w-[60px] gap-1 rounded-md p-2" : "top-[30px] left-[30%] h-[180px] w-[56%] gap-2 p-4",
        )}
      >
        <span className={cn("block w-[55%] rounded-[3px] bg-(--ink) dark:bg-(--ink-d)", small ? "h-[5px]" : "h-2.5")} />
        {!small && <span className="block h-[5px] w-[90%] rounded-[3px] bg-stone-200 dark:bg-stone-700" />}
        <span className={cn("flex flex-1 items-end", small ? "gap-[3px]" : "gap-1.5 pt-2")}>
          {[a, b, c, small ? null : 90].map((h, i) =>
            h === null ? null : <span key={i} className="block flex-1 rounded-[3px] bg-(--ac)" style={{ height: `${h}%` }} />,
          )}
        </span>
      </span>
    </span>
  );
}

/** Grid/List switch. Remembers the choice per screen; the server reads it back from the cookie. */
export function useLayout(screen: string, initial: Layout): [Layout, (v: Layout) => void] {
  // On a page the browser opened, the cookie and the server agree. After an in-app navigation the
  // data may come from the router's cache, so the cookie has the latest choice.
  const [v, setV] = useState<Layout>(() => (typeof document === "undefined" ? initial : (readLayout(screen) ?? initial)));
  return [
    v,
    (x: Layout) => {
      setV(x);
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
      className="rounded-lg bg-secondary p-0.5"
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
          className="h-8 gap-1.5 rounded-md! border-0 px-3 text-[13px] font-medium text-muted-foreground hover:bg-transparent hover:text-foreground data-pressed:bg-card data-pressed:text-foreground data-pressed:shadow-xs"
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
      <DropdownMenuTrigger className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-9 bg-card")}>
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
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))] gap-4">
      {items.map((it) => (
        <li key={it.id}>
          <PageLink id={it.id} className="group flex h-full flex-col overflow-hidden rounded-2xl bg-card ring-1 ring-transparent transition-shadow hover:ring-2 hover:ring-primary">
            <PageThumb id={it.id} kind={it.kind} version={it.latest_version} className="h-36" />
            <span className="flex flex-1 flex-col gap-1.5 px-3.5 pt-3 pb-3.5">
              <h3 className="text-[15px] leading-snug font-semibold">{it.title}</h3>
              {it.snippet && <Snippet text={it.snippet} className="line-clamp-3 text-[13px] text-muted-foreground" />}
              <span className="mt-auto flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground">
                {it.by && <AgentAvatar name={it.by} size={18} ring="" />}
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
    <ul className="overflow-hidden rounded-2xl bg-card">
      {items.map((it) => (
        <li key={it.id} className="border-b border-border/60 last:border-0">
          <PageLink id={it.id} className="grid grid-cols-[72px_minmax(0,1fr)_auto] items-center gap-4 px-4 py-3 transition-colors hover:bg-accent sm:grid-cols-[88px_minmax(0,1fr)_auto]">
            <PageThumb id={it.id} kind={it.kind} compact className="h-14 rounded-lg sm:h-16" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <h3 className="truncate font-semibold">{it.title}</h3>
              {it.snippet ? (
                <Snippet text={it.snippet} className="line-clamp-2 text-[13px] text-muted-foreground" />
              ) : (
                it.summary && <span className="truncate text-[13px] text-muted-foreground">{it.summary}</span>
              )}
              <span className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground">
                {it.by && <AgentAvatar name={it.by} size={16} ring="" />}
                <span className="truncate">
                  {[showProject ? (it.project ?? "No project") : null, it.by].filter(Boolean).join(" · ")}
                  {it.tags.length > 0 && <span className="text-muted-foreground/80"> · {it.tags.map((t) => `#${t}`).join(" ")}</span>}
                </span>
              </span>
            </span>
            <span className="flex flex-col items-end gap-1 text-[13px] whitespace-nowrap text-muted-foreground">
              <span className="font-mono text-xs text-primary">v{it.latest_version}</span>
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
    <section className={cn("flex flex-col gap-4 rounded-2xl bg-card p-4", className)} {...rest}>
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
