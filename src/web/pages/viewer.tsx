import { ClientOnly, Link, useRouter } from "@tanstack/react-router";
import { PageLink, ProjectLink } from "@/components/links";
import { lazy, Suspense, useCallback, useState } from "react";
import { CheckIcon, ChevronDownIcon, ChevronLeftIcon, DownloadIcon, ExternalLinkIcon, FileDownIcon, FileTextIcon, MessageSquareIcon, PrinterIcon, HomeIcon, LinkIcon, MonitorIcon, PanelRightIcon, SearchIcon, SmartphoneIcon, TabletIcon } from "lucide-react";
import { DocLines } from "@/components/bits";
import { RestoreVersion, SaveVersion } from "@/components/save-version";
import type { Presence, Status } from "@/components/doc-editor";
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
  artifact: { id: string; kind: "page" | "doc"; title: string; project: string | null; tags: string[]; latest_version: number; agent: string | null; created_at: When; updated_at: When; versions: Version[] };
  version: number;
  /** For a doc: whether this is the live doc, or the saved blocks of an older version. */
  doc: { live: boolean; blocks: string | null; prev: string | null } | null;
  frameUrl: string;
  /** Single-host mode: pages run in an opaque origin (the content host also says so in its CSP). */
  sealed?: boolean;
  link: string;
  more: { id: string; kind: "page" | "doc"; title: string; updated_at: When }[];
};

type Width = "full" | "tablet" | "phone";
const WIDTHS: Record<Width, string> = { full: "100%", tablet: "820px", phone: "390px" };
// The editor is only downloaded on a doc's screen, and only in the browser.
const LiveDoc = lazy(() => import("@/components/doc-editor").then((m) => ({ default: m.LiveDoc })));
const SavedDoc = lazy(() => import("@/components/doc-editor").then((m) => ({ default: m.SavedDoc })));

// With wildcard pages each page has its own origin, so it may keep it (and its storage). Sealed pages may not.
const SANDBOX_OWN_ORIGIN = "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";
const SANDBOX = SANDBOX_OWN_ORIGIN.replace(" allow-same-origin", "");

export default function Viewer(props: ViewerProps) {
  const { shell, artifact: a, frameUrl, link, more, doc } = props;
  const now = shell.now;
  const v = a.versions.find((x) => x.version === props.version) ?? a.versions[0]!;
  const by = (x: Version) => x.agent ?? x.user_login ?? "unknown";
  const [width, setWidth] = useState<Width>("full");
  const [details, setDetails] = useState(true);
  const [cmd, setCmd] = useCommandMenu();
  const copy = () => copyText(link, `Link to v${v.version} copied`);
  const versionLabel = (x: Version) => (x.version === a.latest_version ? "latest" : ago(x.created_at, now));
  const [status, setStatus] = useState<Status>("connecting");
  const [people, setPeople] = useState<Presence>([]);
  const [liveTitle, setLiveTitle] = useState<string | null>(null);
  const onTitle = useCallback((t: string | null) => setLiveTitle(t), []);
  const router = useRouter();
  // A version made elsewhere (an agent's edit, a quiet spell, someone's Save version): reload the version list.
  const onVersion = useCallback((n: number) => void (n > a.latest_version && router.invalidate()), [a.latest_version, router]);
  const title = (doc?.live && liveTitle) || a.title;
  const [showChanges, setShowChanges] = useState(true);
  const [commentsEl, setCommentsEl] = useState<HTMLElement | null>(null);
  const [commentFilter, setCommentFilter] = useState<"open" | "resolved">("open");
  const exportUrl = `/api/docs/${a.id}/export.md${doc?.live ? "" : `?v=${v.version}`}`;

  return (
    <AppShell shell={shell} active={null} bare>
      <div className="flex h-svh flex-col max-lg:h-auto max-lg:min-h-svh print:h-auto">
        <header className="flex items-center gap-2 border-b bg-card px-2 py-1.5 sm:gap-3 sm:px-4 print:hidden">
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
                <strong className="flex min-w-0 items-center gap-1.5 font-semibold" aria-current="page">
                  {doc && <FileTextIcon className="size-4 shrink-0 text-primary" aria-label="Doc" />}
                  <span className="truncate">{title}</span>
                </strong>
              </li>
            </ol>
          </nav>
          {doc?.live && <LiveState status={status} people={people} />}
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
                    <span className="truncate">{noteOf(x)}</span>
                    <span className="text-xs text-muted-foreground">
                      {by(x)} · {ago(x.created_at, now)}
                    </span>
                  </span>
                  {x.version === v.version && <CheckIcon />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          {doc && (
            <DropdownMenu>
              <DropdownMenuTrigger aria-label="Export" className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-9 shrink-0 max-sm:hidden")}>
                <DownloadIcon />
                Export
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem render={<a href={exportUrl} download />}>
                  <FileDownIcon />
                  Markdown (.md)
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => window.print()}>
                  <PrinterIcon />
                  Print or save as PDF
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {doc?.live && <SaveVersion id={a.id} className="max-sm:hidden" />}
          <div className="hidden items-center gap-2 lg:flex">
            {!doc && (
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
            )}
            <IconButton label="Search (⌘K)" onClick={() => setCmd(true)}>
              <SearchIcon />
            </IconButton>
            <IconButton label="Copy link" onClick={copy}>
              <LinkIcon />
            </IconButton>
            {!doc && (
              <a href={frameUrl} target="_blank" rel="noopener" className={cn(buttonVariants({ variant: "outline", size: "lg" }), "h-9")}>
                Open full page
                <ExternalLinkIcon />
              </a>
            )}
            <IconButton label={details ? "Hide details" : "Show details"} onClick={() => setDetails((d) => !d)} pressed={details}>
              <PanelRightIcon />
            </IconButton>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 max-lg:flex-col">
          {doc ? (
            <div className="min-w-0 flex-1 overflow-auto bg-card max-lg:min-h-[72svh] max-lg:flex-none print:overflow-visible">
              {!doc.live && (
                <div role="status" className="sticky top-0 z-10 flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 border-b bg-amber-50 px-4 py-2 text-[13px] text-amber-950 print:hidden dark:bg-amber-950/60 dark:text-amber-100">
                  <span>
                    You're reading v{v.version}, saved {ago(v.created_at, now)} by {by(v)}. Old versions can't be edited.
                  </span>
                  {doc.prev && (
                    <label className="flex items-center gap-1.5">
                      <input type="checkbox" checked={showChanges} onChange={(e) => setShowChanges(e.target.checked)} className="accent-amber-700" />
                      Show changes from v{v.version - 1}
                    </label>
                  )}
                  {doc.prev && showChanges && (
                    <span className="flex items-center gap-2" aria-label="Key">
                      <i className="size-2.5 rounded-sm bg-green-600" aria-hidden="true" />
                      added
                      <i className="size-2.5 rounded-sm bg-amber-600" aria-hidden="true" />
                      changed
                      <i className="size-2.5 rounded-sm bg-red-600" aria-hidden="true" />
                      removed
                    </span>
                  )}
                  <RestoreVersion id={a.id} version={v.version} />
                  <PageLink id={a.id} className="font-medium underline underline-offset-2">
                    Go to the live doc
                  </PageLink>
                </div>
              )}
              <article className="mx-auto w-full max-w-[860px] px-1 pt-10 pb-[30vh] sm:px-6 lg:pt-14 print:p-0">
                <ClientOnly fallback={<DocLines />}>
                  <Suspense fallback={<DocLines />}>
                    {doc.live ? (
                      <LiveDoc
                        key={a.id}
                        id={a.id}
                        login={shell.user?.login ?? "guest"}
                        onStatus={setStatus}
                        onPresence={setPeople}
                        onTitle={onTitle}
                        onVersion={onVersion}
                        comments={details ? commentsEl : null}
                        commentFilter={commentFilter}
                      />
                    ) : (
                      <SavedDoc key={v.version} blocks={savedBlocks(doc.blocks)} prev={showChanges && doc.prev ? (JSON.parse(doc.prev) as unknown[]) : null} />
                    )}
                  </Suspense>
                </ClientOnly>
              </article>
            </div>
          ) : (
          <div className="flex min-w-0 flex-1 justify-center overflow-auto bg-muted/60 p-2.5 max-lg:h-[72svh] max-lg:flex-none lg:p-4">
            <iframe
              src={frameUrl}
              title={a.title}
              sandbox={props.sealed ? SANDBOX : SANDBOX_OWN_ORIGIN}
              referrerPolicy="no-referrer"
              allow="clipboard-write; fullscreen"
              style={{ width: WIDTHS[width] }}
              className="h-full max-w-full rounded-[10px] border-0 bg-white shadow-[0_1px_3px_rgba(0,0,0,.08)] transition-[width] duration-200"
            />
          </div>
          )}
          <aside
            aria-label="Details"
            className={cn(
              "flex flex-col gap-6 overflow-y-auto bg-card p-5 print:hidden max-lg:rounded-t-[20px] max-lg:shadow-[0_-10px_30px_rgba(0,0,0,.08)] lg:w-[340px] lg:shrink-0 lg:border-l",
              !details && "lg:hidden",
            )}
          >
            <div className="grid grid-cols-2 gap-2 lg:hidden">
              <Button variant="outline" size="lg" className="h-11" onClick={copy}>
                <LinkIcon />
                Copy link
              </Button>
              {doc ? (
                doc.live && <SaveVersion id={a.id} className="h-11" />
              ) : (
                <a href={frameUrl} target="_blank" rel="noopener" className={cn(buttonVariants({ size: "lg" }), "h-11")}>
                  Open full page
                </a>
              )}
            </div>
            {doc?.live && (
              <section className="flex flex-col gap-2 print:hidden" aria-labelledby="comments-h">
                <div className="flex items-center justify-between">
                  <h2 id="comments-h" className="flex items-center gap-1.5 font-semibold">
                    <MessageSquareIcon className="size-4 text-primary" />
                    Comments
                  </h2>
                  <ToggleGroup aria-label="Which comments" value={[commentFilter]} onValueChange={(x) => x[0] && setCommentFilter(x[0] as "open" | "resolved")} spacing={0} className="rounded-lg bg-secondary p-0.5">
                    {(["open", "resolved"] as const).map((f) => (
                      <ToggleGroupItem key={f} value={f} className="h-7 rounded-md! border-0 px-2.5 text-xs text-muted-foreground capitalize hover:bg-transparent data-pressed:bg-card data-pressed:text-foreground data-pressed:shadow-xs">
                        {f}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </div>
                <div ref={setCommentsEl} className="doc-comments" />
                <p className="text-[13px] text-muted-foreground">Select text and press the comment button to start a thread. Agents comment with add_comment.</p>
              </section>
            )}
            <section className="flex flex-col gap-3">
              <h2 className="font-semibold">About</h2>
              <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-2.5 text-[13px]">
                <dt className="text-muted-foreground">{doc ? "Saved by" : "Published by"}</dt>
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
                <dt className="text-muted-foreground">{doc ? "Type" : "Files"}</dt>
                <dd>{doc ? `Doc · ${bytes(v.total_bytes)}` : `${v.files.length} · ${bytes(v.total_bytes)}`}</dd>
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
                          <span className="truncate">{noteOf(x)}</span>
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
                    <PageThumb id={m.id} kind={m.kind} compact className="h-8 w-11 shrink-0 rounded-[5px] p-1!" />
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

/** An old version's blocks; one that was empty says so instead of showing nothing. */
const savedBlocks = (json: string | null): unknown[] => {
  const blocks = JSON.parse(json ?? "[]") as { content?: unknown; children?: unknown[] }[];
  const empty = blocks.every((b) => Array.isArray(b.content) && !b.content.length && !b.children?.length);
  return empty ? [{ type: "paragraph", content: [{ type: "text", text: "This version was empty.", styles: { italic: true } }] }] : blocks;
};

const noteOf = (x: Version) => x.note ?? (x.version === 1 ? "First version" : "No note");

/** Who has the doc open, and whether edits are reaching the server. */
function LiveState({ status, people }: { status: Status; people: Presence }) {
  const label = status === "live" ? "Live" : status === "connecting" ? "Connecting" : "Offline";
  const tip =
    status === "live"
      ? "Changes save as you type. A version is kept after 10 quiet minutes, or when you save one."
      : status === "connecting"
        ? "Connecting to the doc"
        : "Offline. Keep typing: your changes sync when the connection is back.";
  return (
    <div className="flex shrink-0 items-center gap-2">
      <span className="flex max-sm:hidden" aria-label={`${people.length} here: ${people.map((p) => p.name).join(", ")}`}>
        {people.slice(0, 4).map((p, i) => (
          <span key={p.name} title={p.self ? `${p.name} (you)` : p.name} className={cn("rounded-full ring-2", i && "-ml-1.5")} style={{ ["--tw-ring-color" as string]: p.color }}>
            <AgentAvatar name={p.name} size={24} ring="border-2 border-card" />
          </span>
        ))}
      </span>
      <Tooltip>
        <TooltipTrigger
          render={<span role="status" />}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium",
            status === "live" ? "bg-primary/10 text-primary" : status === "connecting" ? "bg-muted text-muted-foreground" : "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100",
          )}
        >
          <span className={cn("size-1.5 rounded-full bg-current", status === "connecting" && "animate-pulse")} aria-hidden="true" />
          {label}
        </TooltipTrigger>
        <TooltipContent className="max-w-64">{tip}</TooltipContent>
      </Tooltip>
    </div>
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
