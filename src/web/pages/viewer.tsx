import { Link } from "@tanstack/react-router";
import { PageLink, ProjectLink } from "@/components/links";
import { useState } from "react";
import { CheckIcon, ChevronDownIcon, ChevronLeftIcon, ExternalLinkIcon, HomeIcon, LinkIcon, MonitorIcon, PanelRightIcon, SearchIcon, SmartphoneIcon, TabletIcon } from "lucide-react";
import { AppShell, useCommandMenu } from "@/components/shell";
import { CommandMenu } from "@/components/command-menu";
import { AgentAvatar, PageThumb } from "@/components/bits";
import { copyText } from "@/components/copy-button";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { projectVars } from "@/lib/colors";
import { ago, bytes, day, type When } from "@/lib/format";
import type { Shell } from "@/types";

type Version = { version: number; entry: string; files: { path: string; size: number }[]; total_bytes: number; note: string | null; agent: string | null; user_login: string | null; created_at: When };

export type ViewerProps = {
  shell: Shell;
  artifact: { id: string; title: string; project: string | null; tags: string[]; latest_version: number; agent: string | null; created_at: When; updated_at: When; versions: Version[] };
  version: number;
  frameUrl: string;
  link: string;
  more: { id: string; title: string; updated_at: When }[];
};

type Width = "full" | "tablet" | "phone";
const WIDTHS: Record<Width, string> = { full: "100%", tablet: "820px", phone: "390px" };
const SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

export default function Viewer(props: ViewerProps) {
  const { shell, artifact: a, frameUrl, link, more } = props;
  const now = shell.now;
  const v = a.versions.find((x) => x.version === props.version) ?? a.versions[0]!;
  const by = (x: Version) => x.agent ?? x.user_login ?? "unknown";
  const [width, setWidth] = useState<Width>("full");
  const [details, setDetails] = useState(true);
  const [cmd, setCmd] = useCommandMenu();
  const copy = () => copyText(link, `Link to v${v.version} copied`);
  const versionLabel = (x: Version) => (x.version === a.latest_version ? "latest" : ago(x.created_at, now));

  return (
    <AppShell shell={shell} active={null} bare>
      <div className="flex h-svh flex-col max-lg:h-auto max-lg:min-h-svh">
        <header className="flex items-center gap-2 border-b bg-card px-2 py-1.5 sm:gap-3 sm:px-4">
          <ProjectLink name={a.project} aria-label={`Back to ${a.project ?? "No project"}`} className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-muted lg:hidden">
            <ChevronLeftIcon className="size-5" />
          </ProjectLink>
          <Link to="/" aria-label="All projects" className="hidden size-9 shrink-0 place-items-center rounded-lg hover:bg-muted lg:grid">
            <HomeIcon className="size-[18px]" />
          </Link>
          <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
            <ol className="flex min-w-0 items-center gap-2 max-lg:flex-col max-lg:items-start max-lg:gap-0">
              <li className="hidden text-muted-foreground lg:block">
                <Link to="/" className="hover:text-foreground">
                  Projects
                </Link>
              </li>
              <li aria-hidden="true" className="hidden text-muted-foreground/60 lg:block">
                /
              </li>
              <li className="max-lg:text-xs">
                <ProjectLink name={a.project} className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
                  <span style={projectVars(a.project)} className="size-2.5 rounded-full bg-(--ac) max-lg:hidden" aria-hidden="true" />
                  {a.project ?? "No project"}
                </ProjectLink>
              </li>
              <li aria-hidden="true" className="hidden text-muted-foreground/60 lg:block">
                /
              </li>
              <li className="min-w-0 max-lg:w-full">
                <strong className="block truncate font-semibold" aria-current="page">
                  {a.title}
                </strong>
              </li>
            </ol>
          </nav>
          <DropdownMenu>
            <DropdownMenuTrigger aria-label="Version" className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-9 shrink-0 gap-2 font-mono")}>
              v{v.version}
              <span className="font-sans text-muted-foreground max-sm:hidden">{versionLabel(v)}</span>
              <ChevronDownIcon className="text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
              {a.versions.map((x) => (
                <DropdownMenuItem key={x.version} render={<PageLink id={a.id} version={x.version === a.latest_version ? undefined : x.version} />} className="items-start">
                  <span className="w-8 font-mono font-semibold text-primary">v{x.version}</span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{x.note ?? (x.version === 1 ? "First version" : "No note")}</span>
                    <span className="text-xs text-muted-foreground">
                      {by(x)} · {ago(x.created_at, now)}
                    </span>
                  </span>
                  {x.version === v.version && <CheckIcon />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <div className="hidden items-center gap-2 lg:flex">
            <ToggleGroup aria-label="Frame width" value={[width]} onValueChange={(x) => x[0] && setWidth(x[0] as Width)} spacing={0} className="rounded-lg bg-secondary p-0.5">
              {(
                [
                  ["full", "Desktop width", MonitorIcon],
                  ["tablet", "Tablet width", TabletIcon],
                  ["phone", "Phone width", SmartphoneIcon],
                ] as const
              ).map(([id, label, Icon]) => (
                <ToggleGroupItem key={id} value={id} aria-label={label} className="size-8 rounded-md! border-0 text-muted-foreground hover:bg-transparent data-pressed:bg-card data-pressed:text-foreground data-pressed:shadow-xs">
                  <Icon className="size-4" />
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <IconButton label="Search (⌘K)" onClick={() => setCmd(true)}>
              <SearchIcon />
            </IconButton>
            <IconButton label="Copy link" onClick={copy}>
              <LinkIcon />
            </IconButton>
            <a href={frameUrl} target="_blank" rel="noopener" className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-9")}>
              Open full page
              <ExternalLinkIcon />
            </a>
            <IconButton label={details ? "Hide details" : "Show details"} onClick={() => setDetails((d) => !d)} pressed={details}>
              <PanelRightIcon />
            </IconButton>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 max-lg:flex-col">
          <div className="flex min-w-0 flex-1 justify-center overflow-auto bg-muted/60 p-2.5 max-lg:h-[72svh] max-lg:flex-none lg:p-4">
            <iframe
              src={frameUrl}
              title={a.title}
              sandbox={SANDBOX}
              referrerPolicy="no-referrer"
              allow="clipboard-write; fullscreen"
              style={{ width: WIDTHS[width] }}
              className="h-full max-w-full rounded-[10px] border-0 bg-white shadow-[0_1px_3px_rgba(0,0,0,.08)] transition-[width] duration-200"
            />
          </div>
          <aside
            aria-label="Details"
            className={cn(
              "flex flex-col gap-6 overflow-y-auto bg-card p-5 max-lg:rounded-t-[20px] max-lg:shadow-[0_-10px_30px_rgba(0,0,0,.08)] lg:w-[340px] lg:shrink-0 lg:border-l",
              !details && "lg:hidden",
            )}
          >
            <div className="grid grid-cols-2 gap-2 lg:hidden">
              <Button variant="outline" size="lg" className="h-11" onClick={copy}>
                <LinkIcon />
                Copy link
              </Button>
              <a href={frameUrl} target="_blank" rel="noopener" className={cn(buttonVariants({ size: "lg" }), "h-11")}>
                Open full page
              </a>
            </div>
            <section className="flex flex-col gap-3">
              <h2 className="font-semibold">About</h2>
              <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-2.5 text-[13px]">
                <dt className="text-muted-foreground">Published by</dt>
                <dd className="flex min-w-0 items-center gap-1.5">
                  <AgentAvatar name={by(v)} size={18} ring="" />
                  <span className="truncate">{by(v)}</span>
                </dd>
                <dt className="text-muted-foreground">Created</dt>
                <dd>{day(a.created_at)}</dd>
                <dt className="text-muted-foreground">Project</dt>
                <dd>
                  <ProjectLink name={a.project} className="text-primary hover:underline">
                    {a.project ?? "No project"}
                  </ProjectLink>
                </dd>
                <dt className="text-muted-foreground">Files</dt>
                <dd>
                  {v.files.length} · {bytes(v.total_bytes)}
                </dd>
                <dt className="text-muted-foreground">ID</dt>
                <dd className="font-mono">{a.id}</dd>
              </dl>
              {a.tags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {a.tags.map((t) => (
                    <Link key={t} to="/everything" search={{ tag: [t] }} className="inline-flex h-7 items-center rounded-full border px-2.5 text-[13px] hover:border-primary">
                      #{t}
                    </Link>
                  ))}
                </div>
              )}
            </section>
            <section className="flex flex-col gap-2">
              <h2 className="font-semibold">Versions · {a.versions.length}</h2>
              <ol className="flex flex-col gap-1.5">
                {a.versions.map((x) => {
                  const on = x.version === v.version;
                  return (
                    <li key={x.version}>
                      <PageLink
                        id={a.id} version={x.version === a.latest_version ? undefined : x.version}
                        aria-current={on ? "page" : undefined}
                        className={cn(
                          "grid grid-cols-[34px_minmax(0,1fr)] gap-2 rounded-[10px] border p-2.5 transition-colors hover:border-primary",
                          on && "border-primary bg-primary/5 dark:bg-primary/10",
                        )}
                      >
                        <span className="font-mono text-[13px] font-semibold text-primary">v{x.version}</span>
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate">{x.note ?? (x.version === 1 ? "First version" : "No note")}</span>
                          <span className="text-[13px] text-muted-foreground">
                            {by(x)} · {ago(x.created_at, now)}
                          </span>
                        </span>
                      </PageLink>
                    </li>
                  );
                })}
              </ol>
            </section>
            {more.length > 0 && (
              <section className="flex flex-col gap-1">
                <h2 className="mb-1 font-semibold">More in {a.project ?? "No project"}</h2>
                {more.map((m) => (
                  <PageLink key={m.id} id={m.id} className="flex items-center gap-2.5 rounded-lg py-1.5 hover:text-primary">
                    <PageThumb id={m.id} compact className="h-8 w-11 shrink-0 rounded-[5px] p-1!" />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate font-medium">{m.title}</span>
                      <span className="text-[13px] text-muted-foreground">{ago(m.updated_at, now)}</span>
                    </span>
                  </PageLink>
                ))}
                <ProjectLink name={a.project} className="mt-1 self-start text-[13px] font-medium text-primary hover:underline">
                  See everything in {a.project ?? "No project"}
                </ProjectLink>
              </section>
            )}
          </aside>
        </div>
      </div>
      <CommandMenu open={cmd} onOpenChange={setCmd} />
    </AppShell>
  );
}

function IconButton({ label, onClick, children, pressed }: { label: string; onClick: () => void; children: React.ReactNode; pressed?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="outline" size="icon-lg" aria-label={label} aria-pressed={pressed} onClick={onClick} />}>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
