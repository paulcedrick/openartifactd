import { useEffect, useRef, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { BotIcon, FolderIcon, HashIcon, KeyRoundIcon, LayersIcon, MoonIcon, SearchIcon, SunIcon } from "lucide-react";
import { CommandDialog, Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { pageVars, projectVars } from "@/lib/colors";
import { applyTheme } from "@/lib/theme";
import { pageHref, projectHref, query } from "@/lib/urls";
import { plural } from "@/lib/format";

type Hit = { id: string; title: string; project: string | null; version: number; agent: string | null };
type Proj = { name: string | null; pages: number };

/** ⌘K: pages from the server's search, projects, and places to go. Enter opens; ⌘ Enter opens in a new tab. */
export function CommandMenu({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [projects, setProjects] = useState<Proj[]>([]);
  const newTab = useRef(false);
  const router = useRouter();

  // Each opening starts from an empty search.
  useEffect(() => {
    if (!open) setQ("");
  }, [open]);

  useEffect(() => {
    if (!open || projects.length) return;
    fetch("/api/projects", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : { projects: [] }))
      .then((d: { projects: Proj[] }) => setProjects(d.projects))
      .catch(() => {});
  }, [open, projects.length]);

  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/artifacts${query({ q: q.trim(), limit: 8, sort: "relevance" })}`, { credentials: "same-origin", signal: ctl.signal })
        .then((r) => (r.ok ? r.json() : { artifacts: [] }))
        .then((d: { artifacts: Hit[] }) => setHits(d.artifacts))
        .catch(() => {});
    }, 120);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q, open]);

  const go = (href: string) => {
    onOpenChange(false);
    if (newTab.current) window.open(href, "_blank", "noopener");
    else void router.navigate({ href });
  };
  const needle = q.trim().toLowerCase();
  const projectHits = projects.filter((p) => (p.name ?? "no project").toLowerCase().includes(needle)).slice(0, 4);
  const dark = typeof document !== "undefined" && document.documentElement.classList.contains("dark");
  // Results arrive after typing, so keep the first one highlighted: Enter always opens something.
  const first = hits[0] ? `page-${hits[0].id}` : projectHits[0] ? `project-${projectHits[0].name ?? "~none"}` : needle ? "everything-q" : "go-everything";
  const [selected, setSelected] = useState(first);
  useEffect(() => setSelected(first), [first]);

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Search" description="Search pages, projects and agents" className="sm:max-w-xl">
      <Command shouldFilter={false} value={selected} onValueChange={setSelected} onKeyDownCapture={(e) => (newTab.current = e.metaKey || e.ctrlKey)}>
        <CommandInput value={q} onValueChange={setQ} placeholder="Search pages, projects and agents" />
        <CommandList className="max-h-[min(60vh,440px)]">
          <CommandEmpty>Nothing matches “{q}”.</CommandEmpty>
          {hits.length > 0 && (
            <CommandGroup heading="Pages">
              {hits.map((h) => (
                <CommandItem key={h.id} value={`page-${h.id}`} onSelect={() => go(pageHref(h.id))} className="gap-3">
                  <span style={pageVars(h.id)} className="h-7 w-9 shrink-0 rounded-[5px] bg-(--tint) p-1 dark:bg-(--tint-d)" aria-hidden="true">
                    <span className="block h-1 w-3/5 rounded-full bg-(--ac)" />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium">{h.title}</span>
                    <span className="truncate text-xs text-muted-foreground">{[h.project ?? "No project", h.agent].filter(Boolean).join(" · ")}</span>
                  </span>
                  <CommandShortcut className="font-mono">v{h.version}</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {projectHits.length > 0 && (
            <CommandGroup heading="Projects">
              {projectHits.map((p) => (
                <CommandItem key={p.name ?? "~none"} value={`project-${p.name ?? "~none"}`} onSelect={() => go(projectHref(p.name))} className="gap-3">
                  <span style={projectVars(p.name)} className="grid h-7 w-9 shrink-0 place-items-center rounded-[5px] bg-(--field) dark:bg-(--field-d)" aria-hidden="true">
                    <FolderIcon className="size-3.5 text-(--ink) dark:text-(--ink-d)" />
                  </span>
                  <span className="flex-1 truncate font-medium">{p.name ?? "No project"}</span>
                  <CommandShortcut>{plural(p.pages, "page")}</CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          <CommandGroup heading="Go to">
            {needle && (
              <CommandItem value="everything-q" onSelect={() => go(`/everything${query({ q: q.trim() })}`)}>
                <SearchIcon />
                Everything matching “{q.trim()}”
              </CommandItem>
            )}
            <CommandItem value="go-tags" onSelect={() => go("/tags")}>
              <HashIcon />
              Tags
            </CommandItem>
            <CommandItem value="go-everything" onSelect={() => go("/everything")}>
              <LayersIcon />
              Everything
            </CommandItem>
            <CommandItem value="go-agents" onSelect={() => go("/agents")}>
              <BotIcon />
              Agents
            </CommandItem>
            <CommandItem value="go-keys" onSelect={() => go("/settings/keys")}>
              <KeyRoundIcon />
              API keys
            </CommandItem>
            <CommandItem
              value="theme"
              onSelect={() => {
                applyTheme(dark ? "light" : "dark");
                onOpenChange(false);
              }}
            >
              {dark ? <SunIcon /> : <MoonIcon />}
              Switch to {dark ? "light" : "dark"} theme
            </CommandItem>
          </CommandGroup>
        </CommandList>
        <div className="flex gap-4 border-t px-3 py-2 text-xs text-muted-foreground max-sm:hidden">
          <span>
            <kbd className="font-mono">↑ ↓</kbd> move
          </span>
          <span>
            <kbd className="font-mono">↵</kbd> open
          </span>
          <span>
            <kbd className="font-mono">⌘ ↵</kbd> open in a new tab
          </span>
        </div>
      </Command>
    </CommandDialog>
  );
}
