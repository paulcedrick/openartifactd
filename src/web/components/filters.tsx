import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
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

/** Search box; submitting keeps the other filters (`base`) and starts from the first page. */
export function SearchBox({ value, label, placeholder, base }: { value?: string; label: string; placeholder: string; base: Search }) {
  const [v, setV] = useState(value ?? "");
  const navigate = useNavigate();
  return (
    <form
      role="search"
      className="contents"
      onSubmit={(e) => {
        e.preventDefault();
        void navigate({ to: ".", search: { ...base, q: v.trim() || undefined, offset: undefined } as never });
      }}
    >
      <InputGroup className="h-10 bg-card">
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput name="q" value={v} onChange={(e) => setV(e.target.value)} aria-label={label} placeholder={placeholder} type="search" className="text-base sm:text-sm" />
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
    <fieldset className="flex flex-col gap-0.5">
      <legend className="mb-1 font-semibold">{title}</legend>
      {items.map((it) => (
        <label key={it.value} className="flex cursor-pointer items-center gap-2.5 rounded-md py-1.5 hover:text-primary">
          <Checkbox checked={checked.includes(it.value)} onCheckedChange={() => void navigate({ to: ".", search: searchFor(it.value) as never })} aria-label={it.label} />
          {avatars && <AgentAvatar name={it.value} size={20} ring="" />}
          <span className="min-w-0 flex-1 truncate">{it.label}</span>
          <span className="text-muted-foreground/70 tabular-nums">{it.count}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function TagChips({ tags, selected, searchFor, allSearch }: { tags: [string, number][]; selected: string[]; searchFor: (t: string) => Search; allSearch: Search }) {
  if (!tags.length) return null;
  const chip = "inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[13px] transition-colors hover:border-primary";
  return (
    <div className="flex flex-col gap-2">
      <span className="font-semibold">Tags</span>
      <div className="flex flex-wrap gap-1.5">
        <SearchLink search={allSearch} aria-current={!selected.length ? "true" : undefined} className={cn(chip, !selected.length && "border-foreground bg-foreground text-background")}>
          All
        </SearchLink>
        {tags.map(([t, n]) => {
          const on = selected.includes(t);
          return (
            <SearchLink key={t} search={searchFor(t)} aria-current={on ? "true" : undefined} className={cn(chip, on && "border-foreground bg-foreground text-background")}>
              #{t} <span className={on ? "opacity-70" : "text-muted-foreground/70"}>{n}</span>
            </SearchLink>
          );
        })}
      </div>
    </div>
  );
}

export function ActiveFilter({ label, clear }: { label: string; clear: Search }) {
  return (
    <span className="inline-flex h-8 items-center gap-1 rounded-full bg-secondary pr-1 pl-3 text-[13px]">
      {label}
      <SearchLink search={clear} aria-label={`Clear: ${label}`} className="grid size-6 place-items-center rounded-full hover:bg-background">
        <XIcon className="size-3.5" />
      </SearchLink>
    </span>
  );
}
