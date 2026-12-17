import { useEffect, useState, type ReactNode } from "react";
import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { ArrowLeftRightIcon, ArrowUpCircleIcon, BotIcon, BuildingIcon, ChartColumnIcon, ExternalLinkIcon, ScrollTextIcon, ServerIcon, TableIcon, CheckIcon, ChevronsUpDownIcon, CreditCardIcon, DownloadIcon, FolderIcon, GaugeIcon, KeyRoundIcon, LayersIcon, ListChecksIcon, LogOutIcon, MenuIcon, MonitorIcon, MoonIcon, PlusIcon, SearchIcon, Settings2Icon, SunIcon, TagIcon, UsersIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Kbd } from "@/components/ui/kbd";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { applyTheme, getChoice, type ThemeChoice } from "@/lib/theme";
import { initials } from "@/lib/format";
import { ProjectSwatch } from "./bits";
import { ProjectLink } from "./links";
import type { Shell } from "@/types";
import { CommandMenu } from "./command-menu";
import { switchWorkspace } from "@/server/data";

export type Section = "projects" | "tags" | "everything" | "agents" | "keys" | "updates" | "people" | "setup" | "workspace" | "usage" | "transfer" | "server" | null;

/** The Server area's own sidebar: its screens with their counts, the extension's lists and links. */
export type ServerNav = {
  workspaces: number;
  people: number;
  lists: { id: string; label: string; count: number | null }[];
  links: { label: string; href: string }[];
};
/** Which Server screen is open: one of the app's, or an extension list's id. */
export type ServerScreen = "overview" | "workspaces" | "people" | "audit" | { list: string };

/** The logo: a lowercase a and a terminal's block cursor. The a takes the text colour, the cursor is teal. */
export function Logo({ className, cursor = "fill-primary", blink = false }: { className?: string; cursor?: string; blink?: boolean }) {
  return (
    <svg viewBox="3.3 8.3 25.9 15.4" className={cn("h-4 w-auto shrink-0", className)} aria-hidden="true">
      <path fill="currentColor" fillRule="evenodd" d="M11 8.3a7.7 7.7 0 1 0 0 15.4a7.7 7.7 0 1 0 0-15.4zm0 3.4a4.3 4.3 0 1 1 0 8.6a4.3 4.3 0 1 1 0-8.6z" />
      <rect x="15.3" y="8.3" width="3.4" height="15.4" fill="currentColor" />
      <rect x="20.6" y="8.3" width="8.6" height="15.4" className={cn(cursor, blink && "oa-blink")} />
    </svg>
  );
}

const NAV: { id: Section; href: "/" | "/tags" | "/everything" | "/agents"; label: string; icon: typeof FolderIcon }[] = [
  { id: "projects", href: "/", label: "Projects", icon: FolderIcon },
  { id: "everything", href: "/everything", label: "Everything", icon: LayersIcon },
  { id: "tags", href: "/tags", label: "Tags", icon: TagIcon },
  { id: "agents", href: "/agents", label: "Agents", icon: BotIcon },
];

function AccountMenu({ user, version, billing }: { user: NonNullable<Shell["user"]>; version: string; billing?: string | null }) {
  const [theme, setTheme] = useState<ThemeChoice>("system");
  useEffect(() => setTheme(getChoice()), []);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={`Account menu: ${user.login}`} className={cn(navItem, "h-9 w-full text-left")}>
        <span className="grid size-6 shrink-0 place-items-center overflow-hidden rounded-full bg-sidebar-accent text-[10px] font-semibold text-sidebar-accent-foreground">
          {user.avatar_url ? <img src={user.avatar_url} alt="" className="size-full object-cover" /> : initials(user.name ?? user.login)}
        </span>
        <span className="min-w-0 flex-1 truncate">{user.name ?? user.login}</span>
        <ChevronsUpDownIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            <span className="block font-medium text-foreground">{user.name ?? user.login}</span>
            <span className="block text-xs font-normal">{user.login}</span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem render={<Link to="/settings/keys" />}>
          <KeyRoundIcon />
          API keys
        </DropdownMenuItem>
        <DropdownMenuItem render={<Link to="/settings/usage" />}>
          <GaugeIcon />
          Usage
        </DropdownMenuItem>
        {billing && (
          <DropdownMenuItem render={<a href={billing} />}>
            <CreditCardIcon />
            Billing
          </DropdownMenuItem>
        )}
        {user.manage && (
          <>
            <DropdownMenuItem render={<Link to="/settings/people" />}>
              <UsersIcon />
              People
            </DropdownMenuItem>
            <DropdownMenuItem render={<Link to="/settings/transfer" />}>
              <ArrowLeftRightIcon />
              Export and import
            </DropdownMenuItem>
          </>
        )}
        {user.admin && (
          <>
            <DropdownMenuItem render={<Link to="/settings/setup" />}>
              <ListChecksIcon />
              Setup check
            </DropdownMenuItem>
            <DropdownMenuItem render={<Link to="/settings/updates" />}>
              <DownloadIcon />
              Updates
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Theme</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={theme}
            onValueChange={(v) => {
              setTheme(v as ThemeChoice);
              applyTheme(v as ThemeChoice);
            }}
          >
            <DropdownMenuRadioItem value="light">
              <SunIcon />
              Light
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="dark">
              <MoonIcon />
              Dark
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="system">
              <MonitorIcon />
              Same as device
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => (document.getElementById("oa-logout") as HTMLFormElement | null)?.requestSubmit()}>
          <LogOutIcon />
          Sign out
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel className="text-xs font-normal tabular-nums">openartifactd {version}</DropdownMenuLabel>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** With many workspaces: the one in use, and a menu to switch, make a new one or change this one. */
function WorkspaceMenu({ workspace }: { workspace: NonNullable<Shell["workspace"]> }) {
  const router = useRouter();
  const go = useServerFn(switchWorkspace);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Switch workspace"
        className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-sm font-semibold text-sidebar-accent-foreground outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring"
      >
        <span className="flex-1 truncate text-left">{workspace.current ?? "No workspace"}</span>
        <ChevronsUpDownIcon className="size-3.5 shrink-0 text-sidebar-muted" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
          {workspace.list.map((w) => (
            <DropdownMenuItem
              key={w.id}
              onClick={async () => {
                if (w.name === workspace.current) return;
                await go({ data: { id: w.id } });
                await router.navigate({ to: "/" });
                await router.invalidate();
              }}
            >
              <span className="flex-1 truncate">{w.name}</span>
              {w.name === workspace.current && <CheckIcon />}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem render={<Link to="/workspaces/new" />}>
          <PlusIcon />
          New workspace
        </DropdownMenuItem>
        {workspace.current && (
          <DropdownMenuItem render={<Link to="/settings/workspace" />}>
            <Settings2Icon />
            Workspace settings
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** ⌘K / Ctrl+K opens the search palette from anywhere. */
export function useCommandMenu(): [boolean, (o: boolean) => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  return [open, setOpen];
}


const navItem =
  "flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] font-medium text-sidebar-foreground outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-sidebar-accent-foreground [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-sidebar-muted aria-[current=page]:[&_svg]:text-sidebar-primary";

/** Everything the sidebar holds: workspace, search, sections, the workspace's projects, keys and account. */
function SidebarBody({ shell, active, project, onSearch, server }: { shell: Shell; active: Section; project?: string | null; onSearch: () => void; server?: { nav: ServerNav; screen: ServerScreen } }) {
  // Someone in no workspace yet has nowhere to go but making one: no sections, search, projects or keys.
  const away = shell.workspace?.current === null;
  const named = shell.projects.filter((p) => p.name !== null).slice(0, 12);
  const loose = shell.projects.find((p) => p.name === null);
  return (
    <div className="flex h-full flex-col gap-0.5 p-2.5">
      <div className="mb-2 flex h-9 items-center gap-2 px-1">
        <Link to="/" className="flex min-w-0 items-center gap-2 rounded-md text-sm font-semibold text-sidebar-accent-foreground outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring">
          <Logo className="h-3.5" cursor="fill-sidebar-primary" />
          {!shell.workspace && <span className="truncate">{shell.site.name}</span>}
        </Link>
        {shell.workspace && <WorkspaceMenu workspace={shell.workspace} />}
      </div>
      {!away && (
        <>
          <button
            type="button"
            onClick={onSearch}
            aria-label="Search pages"
            className="mb-3 flex h-8 items-center gap-2 rounded-md border border-sidebar-border bg-sidebar-field px-2 text-[13px] text-sidebar-muted outline-none transition-colors hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
          >
            <SearchIcon className="size-3.5 shrink-0" />
            <span className="flex-1 text-left">Search</span>
            <Kbd className="border border-sidebar-border bg-transparent text-sidebar-muted">⌘K</Kbd>
          </button>
          <nav aria-label="Main" className="flex flex-col gap-0.5">
            {NAV.map((n) => (
              <Link key={n.href} to={n.href} aria-current={active === n.id && project === undefined ? "page" : undefined} className={navItem}>
                <n.icon />
                {n.label}
              </Link>
            ))}
            {shell.user?.superadmin && (
              <Link to="/server" aria-current={active === "server" && !server ? "page" : undefined} className={navItem}>
                <ServerIcon />
                Server
              </Link>
            )}
          </nav>
          {server ? (
            <ServerSidebar nav={server.nav} screen={server.screen} />
          ) : (named.length > 0 || loose) && (
            <nav aria-label="Projects" className="mt-5 flex min-h-0 flex-col gap-0.5">
              <h2 className="px-2 pb-1 text-xs font-medium text-sidebar-muted">Projects</h2>
              <div className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
                {[...named, ...(loose ? [loose] : [])].map((p) => (
                  <ProjectLink key={p.name ?? "~none"} name={p.name} aria-current={project !== undefined && project === p.name ? "page" : undefined} className={navItem}>
                    <ProjectSwatch name={p.name} />
                    <span className="min-w-0 flex-1 truncate font-normal">{p.name ?? "No project"}</span>
                    <span className="text-xs font-normal tabular-nums text-sidebar-muted">{p.pages}</span>
                  </ProjectLink>
                ))}
              </div>
            </nav>
          )}
        </>
      )}
      <div className="mt-auto flex flex-col gap-0.5 border-t border-sidebar-border pt-2">
        {shell.update && (
          // Admins only: opens the update screen, with the notes and the Update button.
          <Link
            to="/settings/updates"
            aria-current={active === "updates" ? "page" : undefined}
            title={`openartifactd ${shell.update.version} is out. You run ${shell.site.version}.`}
            className={cn(navItem, "text-sidebar-primary [&_svg]:text-sidebar-primary")}
          >
            <ArrowUpCircleIcon />
            {`${shell.update.version} available`}
          </Link>
        )}
        {!away && (
          <Link to="/settings/keys" aria-current={active === "keys" ? "page" : undefined} className={navItem}>
            <KeyRoundIcon />
            API keys
          </Link>
        )}
        {shell.user && <AccountMenu user={shell.user} version={shell.site.version} billing={shell.billing} />}
      </div>
    </div>
  );
}

const count = (n: number | null) => (n === null ? null : <span className="ml-auto text-xs font-normal tabular-nums text-sidebar-muted">{n.toLocaleString("en-US")}</span>);

/** The Server area's sections, in place of the workspace's projects while one of its screens is open. */
function ServerSidebar({ nav, screen }: { nav: ServerNav; screen: ServerScreen }) {
  const on = (s: ServerScreen) => (typeof s === "string" ? screen === s : typeof screen === "object" && screen.list === s.list) ? ("page" as const) : undefined;
  return (
    <>
      <nav aria-label="Server" className="mt-5 flex flex-col gap-0.5">
        <h2 className="px-2 pb-1 text-xs font-medium text-sidebar-muted">Server</h2>
        <Link to="/server" aria-current={on("overview")} className={navItem}>
          <ChartColumnIcon />
          Overview
        </Link>
        <Link to="/server/workspaces" aria-current={on("workspaces")} className={navItem}>
          <BuildingIcon />
          Workspaces
          {count(nav.workspaces)}
        </Link>
        <Link to="/server/people" aria-current={on("people")} className={navItem}>
          <UsersIcon />
          People
          {count(nav.people)}
        </Link>
        {nav.lists.map((l) => (
          <Link key={l.id} to="/server/$list" params={{ list: l.id }} aria-current={on({ list: l.id })} className={navItem}>
            <TableIcon />
            <span className="min-w-0 truncate">{l.label}</span>
            {count(l.count)}
          </Link>
        ))}
        <Link to="/server/audit" aria-current={on("audit")} className={navItem}>
          <ScrollTextIcon />
          Audit log
        </Link>
      </nav>
      {nav.links.length > 0 && (
        <nav aria-label="Elsewhere" className="mt-5 flex flex-col gap-0.5">
          <h2 className="px-2 pb-1 text-xs font-medium text-sidebar-muted">Elsewhere</h2>
          {nav.links.map((l) => (
            <a key={l.href} href={l.href} target="_blank" rel="noreferrer" className={navItem}>
              <ExternalLinkIcon />
              <span className="min-w-0 truncate">{l.label}</span>
            </a>
          ))}
        </nav>
      )}
    </>
  );
}

/**
 * The app frame: a pine sidebar beside the screen on wide screens; on phones, a slim bar whose menu button opens
 * the same sidebar as a drawer. `project` marks the open project in the sidebar (undefined: none).
 */
export function AppShell({
  shell,
  active,
  project,
  children,
  bare,
  server,
}: {
  shell: Shell;
  active: Section;
  project?: string | null;
  children: ReactNode;
  bare?: boolean;
  /** On the Server area's screens: its sidebar, and which screen is open. */
  server?: { nav: ServerNav; screen: ServerScreen };
}) {
  const [open, setOpen] = useCommandMenu();
  const [drawer, setDrawer] = useState(false);
  const search = () => {
    setDrawer(false);
    setOpen(true);
  };
  return (
    <TooltipProvider>
      {bare ? (
        <div className="min-h-svh">{children}</div>
      ) : (
        <div className="flex min-h-svh">
          <aside aria-label="Sidebar" className="sticky top-0 hidden h-svh w-60 shrink-0 bg-sidebar text-sidebar-foreground md:block">
            <SidebarBody shell={shell} active={active} project={project} onSearch={search} server={server} />
          </aside>
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="sticky top-0 z-30 flex h-12 items-center gap-2 bg-sidebar px-2 text-sidebar-foreground md:hidden">
              <Sheet open={drawer} onOpenChange={setDrawer}>
                <SheetTrigger aria-label="Open menu" className="grid size-10 place-items-center rounded-md outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring">
                  <MenuIcon className="size-5" />
                </SheetTrigger>
                <SheetContent side="left" showCloseButton={false} className="w-72 border-sidebar-border bg-sidebar p-0 text-sidebar-foreground">
                  <SheetTitle className="sr-only">Menu</SheetTitle>
                  <SidebarBody shell={shell} active={active} project={project} onSearch={search} server={server} />
                </SheetContent>
              </Sheet>
              <Link to="/" className="flex items-center gap-2 text-sm font-semibold text-sidebar-accent-foreground">
                <Logo className="h-3.5" cursor="fill-sidebar-primary" />
                {shell.workspace?.current ?? shell.site.name}
              </Link>
              {shell.workspace?.current !== null && (
                <button type="button" onClick={search} aria-label="Search pages" className="ml-auto grid size-10 place-items-center rounded-md outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring">
                  <SearchIcon className="size-5" />
                </button>
              )}
            </div>
            <div className="min-w-0 flex-1">{children}</div>
          </div>
        </div>
      )}
      {!bare && shell.workspace?.current !== null && <CommandMenu open={open} onOpenChange={setOpen} />}
      <form method="post" action="/logout" id="oa-logout" hidden />
      <Toaster position="bottom-center" />
    </TooltipProvider>
  );
}
