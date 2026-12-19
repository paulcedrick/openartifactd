import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { SearchIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Checkbox } from "@/components/ui/checkbox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { AgentAvatar } from "./bits";
import { SearchLink } from "./links";

/** Filters live in the URL's search params. Each control says what the next search is, and the router goes there. */
export type Search = Record<string, unknown>;

export function toggle(list: string[] | undefined, v: string): string[] {
  const xs = list ?? [];
  return xs.includes(v) ? xs.filter((x) => x !== v) : [...xs, v];
}

/** How long typing pauses before the results follow. */
const TYPING_MS = 250;

/**
 * Search box. Results follow as you type, after a short pause; Enter searches at once. Other filters (`base`) stay,
 * and any new search starts from the first page. Typing replaces the history entry rather than adding one per word.
 */
export function SearchBox({ value, label, placeholder, base }: { value?: string; label: string; placeholder: string; base: Search }) {
  const [v, setV] = useState(value ?? "");
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const navigate = useNavigate();
  const go = (text: string, replace: boolean) => {
    clearTimeout(timer.current);
    const q = text.trim() || undefined;
    if (q === (value || undefined)) return;
    void navigate({ to: ".", search: { ...base, q, offset: undefined } as never, replace, resetScroll: false });
  };
  // Follow the URL when the search changes from elsewhere (a "clear" link, Back), but never under someone typing.
  useEffect(() => {
    if (document.activeElement !== input.current) setV(value ?? "");
  }, [value]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <form
      role="search"
      className="contents"
      onSubmit={(e) => {
        e.preventDefault();
        go(v, false);
      }}
    >
      <InputGroup className="h-9 bg-card">
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          ref={input}
          name="q"
          value={v}
          onChange={(e) => {
            const next = e.target.value;
            setV(next);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => go(next, true), TYPING_MS);
          }}
          aria-label={label}
          placeholder={placeholder}
          type="search"
          autoComplete="off"
          className="text-base sm:text-sm"
        />
      </InputGroup>
    </form>
  );
}

export function CheckList({
  title,
  items,
  checked,
  searchFor,
  avatars,
}: {
  title: string;
  items: { value: string; label: string; count: number }[];
  checked: string[];
  searchFor: (value: string) => Search;
  avatars?: boolean;
}) {
  const navigate = useNavigate();
  if (!items.length) return null;
  return (
    // min-w-0: a fieldset is otherwise as wide as its longest name, and spills out of the filter column.
    <fieldset className="flex min-w-0 flex-col">
      <legend className="mb-1.5 text-xs font-semibold text-muted-foreground">{title}</legend>
      {items.map((it) => (
        <label key={it.value} className="flex min-h-8 cursor-pointer items-center gap-2.5 rounded-md py-1 text-[13px] leading-snug hover:text-foreground/70">
          <Checkbox checked={checked.includes(it.value)} onCheckedChange={() => void navigate({ to: ".", search: searchFor(it.value) as never })} aria-label={it.label} />
          {avatars && <AgentAvatar name={it.value} size={18} ring="" />}
          {/* Agent names often share a long start (claude-paulcedrick, claude-paulcedrick.artigo-gmail.com): a long name
              wraps onto more lines, whole, so the part that tells them apart stays visible. */}
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            {it.label}
          </span>
          <span className="font-mono text-xs text-muted-foreground tabular-nums">{it.count}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function TagChips({
  tags,
  selected,
  searchFor,
  allSearch,
  title = "Tags",
  allTags = true,
}: {
  tags: [string, number][];
  selected: string[];
  searchFor: (t: string) => Search;
  allSearch: Search;
  title?: string;
  /** A link to the tags index beside the title. */
  allTags?: boolean;
}) {
  if (!tags.length) return null;
  // One line each, never wider than the column: a long tag ends in an ellipsis (its full name is the tooltip).
  const chip = "inline-flex h-6 max-w-full items-center gap-1 rounded-[5px] border bg-card px-2 text-xs whitespace-nowrap transition-colors hover:border-foreground/40";
  return (
    <div className="flex flex-col gap-2">
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-semibold text-muted-foreground">{title}</span>
        {allTags && (
          <Link to="/tags" className="text-xs text-primary hover:underline">
            All tags
          </Link>
        )}
      </span>
      <div className="flex flex-wrap gap-1.5">
        <SearchLink search={allSearch} aria-current={!selected.length ? "true" : undefined} className={cn(chip, !selected.length && "border-primary bg-primary text-primary-foreground")}>
          All
        </SearchLink>
        {tags.map(([t, n]) => {
          const on = selected.includes(t);
          return (
            <SearchLink key={t} search={searchFor(t)} title={`#${t}`} aria-current={on ? "true" : undefined} className={cn(chip, on && "border-primary bg-primary text-primary-foreground")}>
              <span className="min-w-0 truncate">#{t}</span> <span className={on ? "opacity-70" : "text-muted-foreground/70"}>{n}</span>
            </SearchLink>
          );
        })}
      </div>
    </div>
  );
}

export function ActiveFilter({ label, clear }: { label: string; clear: Search }) {
  return (
    <span className="inline-flex h-7 items-center gap-1 rounded-md border bg-card pr-1 pl-2.5 text-[13px]">
      {label}
      <SearchLink search={clear} aria-label={`Clear: ${label}`} className="grid size-5 place-items-center rounded-[4px] text-muted-foreground hover:bg-secondary hover:text-foreground">
        <XIcon className="size-3.5" />
      </SearchLink>
    </span>
  );
}
