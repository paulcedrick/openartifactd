import { useEffect, useState, type ReactNode } from "react";
import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { ArrowUpCircleIcon, CheckIcon, ChevronsUpDownIcon, CreditCardIcon, DownloadIcon, GaugeIcon, KeyRoundIcon, ListChecksIcon, LogOutIcon, MonitorIcon, MoonIcon, PlusIcon, SearchIcon, Settings2Icon, SunIcon, UsersIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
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
import type { Shell } from "@/types";
import { CommandMenu } from "./command-menu";
import { switchWorkspace } from "@/server/data";

export type Section = "projects" | "tags" | "everything" | "agents" | "keys" | "updates" | "people" | "setup" | "workspace" | "usage" | null;

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("grid size-7 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground", className)} aria-hidden="true">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
        <path d="M6 20V4h8a5 5 0 010 10H6" />
      </svg>
    </span>
  );
}

const NAV: { id: Section; href: "/" | "/tags" | "/everything" | "/agents"; label: string }[] = [
  { id: "projects", href: "/", label: "Projects" },
  { id: "tags", href: "/tags", label: "Tags" },
  { id: "everything", href: "/everything", label: "Everything" },
  { id: "agents", href: "/agents", label: "Agents" },
];

function MainNav({ active, className }: { active: Section; className?: string }) {
  return (
    <nav aria-label="Main" className={cn("flex gap-0.5 rounded-[10px] bg-secondary p-[3px]", className)}>
      {NAV.map((n) => (
        <Link
          key={n.href}
          to={n.href}
          aria-current={active === n.id ? "page" : undefined}
          className={cn(
            "flex-1 rounded-lg px-3.5 py-1.5 text-center text-sm text-muted-foreground transition-colors hover:text-foreground sm:flex-none",
            active === n.id && "bg-card font-medium text-foreground shadow-xs",
          )}
        >
          {n.label}
        </Link>
      ))}
    </nav>
  );
}

function AccountMenu({ user, version, billing }: { user: NonNullable<Shell["user"]>; version: string; billing?: string | null }) {
  const [theme, setTheme] = useState<ThemeChoice>("system");
  useEffect(() => setTheme(getChoice()), []);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Account menu: ${user.login}`}
        className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-full bg-primary text-xs font-semibold text-primary-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {user.avatar_url ? <img src={user.avatar_url} alt="" className="size-full object-cover" /> : initials(user.name ?? user.login)}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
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
          <DropdownMenuItem render={<Link to="/settings/people" />}>
            <UsersIcon />
            People
          </DropdownMenuItem>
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
        className="flex h-8 max-w-[220px] items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span className="truncate">{workspace.current ?? "No workspace"}</span>
        <ChevronsUpDownIcon className="size-3.5 shrink-0" />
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

export function TopBar({ shell, active }: { shell: Shell; active: Section }) {
  const [open, setOpen] = useCommandMenu();
  // Someone in no workspace yet has nowhere to go but making one: no sections, search or keys.
  const away = shell.workspace?.current === null;
  return (
    <header className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3.5 sm:px-8">
      <Link to="/" className="flex items-center gap-2.5 text-[15px] font-semibold">
        <Logo />
        {shell.site.name}
      </Link>
      {shell.workspace && <WorkspaceMenu workspace={shell.workspace} />}
      {!away && <MainNav active={active} className="order-last w-full sm:order-none sm:w-auto" />}
      <div className="ml-auto flex items-center gap-2.5">
        {!away && (
          <>
            <button
              type="button"
              onClick={() => setOpen(true)}
              aria-label="Search pages"
              className="flex h-9 items-center gap-2 rounded-lg border border-input bg-card px-2.5 text-muted-foreground transition-colors hover:text-foreground max-md:w-9 max-md:justify-center md:w-60"
            >
              <SearchIcon className="size-4 shrink-0" />
              <span className="flex-1 text-left max-md:hidden">Search pages…</span>
              <Kbd className="max-md:hidden">⌘K</Kbd>
            </button>
            <Link
              to="/settings/keys"
              aria-current={active === "keys" ? "page" : undefined}
              className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-9 bg-card px-3 max-sm:hidden", active === "keys" && "border-primary text-primary")}
            >
              API keys
            </Link>
          </>
        )}
        {shell.update && (
          // Admins only: opens the update screen, with the notes and the Update button.
          <Link
            to="/settings/updates"
            aria-current={active === "updates" ? "page" : undefined}
            title={`openartifactd ${shell.update.version} is out. You run ${shell.site.version}.`}
            className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-9 gap-1.5 border-primary/40 bg-card px-3 text-primary")}
          >
            <ArrowUpCircleIcon className="size-4" />
            <span className="max-sm:hidden">{`${shell.update.version} available`}</span>
          </Link>
        )}
        {shell.user && <AccountMenu user={shell.user} version={shell.site.version} billing={shell.billing} />}
      </div>
      <CommandMenu open={open} onOpenChange={setOpen} />
      <form method="post" action="/logout" id="oa-logout" hidden />
    </header>
  );
}

/** Top bar, the screen, and the toast area. */
export function AppShell({ shell, active, children, bare }: { shell: Shell; active: Section; children: ReactNode; bare?: boolean }) {
  return (
    <TooltipProvider>
      <div className="min-h-svh">
        {!bare && <TopBar shell={shell} active={active} />}
        {children}
      </div>
      <Toaster position="bottom-center" />
    </TooltipProvider>
  );
}
