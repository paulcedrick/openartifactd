import { ClientOnly, Link, useNavigate, useRouter } from "@tanstack/react-router";
import { EditTags } from "@/components/edit-tags";
import { PageLink, ProjectLink } from "@/components/links";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { BookOpenTextIcon, CheckIcon, ChevronDownIcon, ChevronLeftIcon, CodeIcon, DownloadIcon, EllipsisIcon, ExternalLinkIcon, FileDownIcon, FilePlusIcon, FileTextIcon, HomeIcon, InfoIcon, LinkIcon, MessageSquareIcon, MonitorIcon, PrinterIcon, SearchIcon, SmartphoneIcon, TabletIcon, Trash2Icon, XIcon } from "lucide-react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { deletePage, docFromMarkdown } from "@/server/data";
import { useTheme } from "@/lib/theme";
import { AgentAvatar, DocLines, PageThumb, ProjectSwatch } from "@/components/bits";
import { RestoreVersion, SaveVersion } from "@/components/save-version";
import type { Presence, Status } from "@/components/doc-editor";
import { AppShell, useCommandMenu } from "@/components/shell";
import { CommandMenu } from "@/components/command-menu";
import { copyText } from "@/components/copy-button";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ago, bytes, day, type When } from "@/lib/format";
import type { Kind, Shell } from "@/types";
import { DeckBody, DeckControls, SANDBOX, SANDBOX_OWN_ORIGIN, useDeck } from "@/components/deck-view";
import { changeLine, DeckComments, useDeckEdits, useDeckHistory } from "@/components/deck-edit";
import type { DeckData } from "@/server/data";

type Version = { version: number; entry: string; files: { path: string; size: number }[]; total_bytes: number; note: string | null; agent: string | null; user_login: string | null; created_at: When };

export type ViewerProps = {
  shell: Shell;
  artifact: { id: string; kind: Kind; title: string; project: string | null; tags: string[]; latest_version: number; agent: string | null; created_at: When; updated_at: When; versions: Version[]; hidden?: number };
  version: number;
  /** For a doc: whether this is the live doc, or the saved blocks of an older version. */
  doc: { live: boolean; blocks: string | null; prev: string | null } | null;
  /** For a deck: its slides' ids, hashes and notes, and the comments on them. */
  deck?: DeckData | null;
  frameUrl: string;
  /** Single-host mode: pages run in an opaque origin (the content host also says so in its CSP). */
  sealed?: boolean;
  link: string;
  more: { id: string; kind: Kind; title: string; updated_at: When }[];
  /** A deck's slide to open on, from ?slide=. */
  slide?: number;
  /** An admin or owner of the workspace, or whoever published it. */
  canDelete?: boolean;
  /** Where to raise the history limit, when older versions are hidden (`artifact.hidden`) and the server's extension says. */
  upgrade?: string | null;
};

type Width = "full" | "tablet" | "phone";
const WIDTHS: Record<Width, string> = { full: "100%", tablet: "820px", phone: "390px" };
const WIDTH_NAMES: Record<Width, string> = { full: "Desktop", tablet: "Tablet · 820px", phone: "Phone · 390px" };
const WIDTH_ICONS = { full: MonitorIcon, tablet: TabletIcon, phone: SmartphoneIcon } satisfies Record<Width, unknown>;
// The editor is only downloaded on a doc's screen, and only in the browser.
const LiveDoc = lazy(() => import("@/components/doc-editor").then((m) => ({ default: m.LiveDoc })));
const SavedDoc = lazy(() => import("@/components/doc-editor").then((m) => ({ default: m.SavedDoc })));


export default function Viewer(props: ViewerProps) {
  const { shell, artifact: a, frameUrl, link, more, doc } = props;
  const now = shell.now;
  const v = a.versions.find((x) => x.version === props.version) ?? a.versions[0]!;
  const by = (x: Version) => x.agent ?? x.user_login ?? "unknown";
  const [width, setWidth] = useState<Width>("full");
  // Doc comments: "auto" shows the panel beside a wide screen's doc and keeps it out of a phone's way.
  const [comments, setComments] = useState<"auto" | "open" | "closed">("auto");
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
  const project = a.project ?? "No project";
  const wide = useWide();
  // A deck's comments start open on a wide screen only when there are open threads: the slide wants the room.
  const deckThreadsOpen = (props.deck?.threads ?? []).some((t) => !t.resolved);
  const commentsShown = comments === "open" || (comments === "auto" && wide && (a.kind !== "deck" || deckThreadsOpen));
  const toggleComments = () => setComments(commentsShown ? "closed" : "open");
  const WidthIcon = WIDTH_ICONS[width];
  const isDeck = a.kind === "deck";
  const narrow = useNarrow();
  const edits = useDeckEdits({ id: a.id, data: props.deck ?? null, version: v.version });
  const deck = useDeck({
    on: isDeck,
    id: a.id,
    frameUrl,
    start: props.slide ?? 1,
    link,
    version: v.version === a.latest_version ? null : v.version,
    narrow,
    canEdit: !!props.deck?.editable,
    onText: edits.text,
  });
  const openComments = new Map<string, number>();
  for (const t of props.deck?.threads ?? []) if (!t.resolved) openComments.set(t.slide, (openComments.get(t.slide) ?? 0) + 1);
  const { history, ask } = useDeckHistory(a.id, isDeck);
  const hasComments = !!doc?.live || isDeck;
  const isMd = a.kind === "markdown";
  const what = doc ? "doc" : isDeck ? "deck" : isMd ? "Markdown file" : "page";
  const frame = useMarkdownTheme(isMd);
  const md = useMarkdownActions(a.id, v.version, frameUrl);

  return (
    <AppShell shell={shell} active={null} bare>
      <div className="flex h-svh flex-col print:h-auto">
        <header className="flex h-12 shrink-0 items-center gap-1 border-b bg-card px-1.5 lg:h-10 lg:px-2 print:hidden">
          <ProjectLink name={a.project} aria-label={`Back to ${project}`} className="grid size-10 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden">
            <ChevronLeftIcon className="size-5" />
          </ProjectLink>
          <Link to="/" aria-label="All projects" className="hidden size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground lg:grid">
            <HomeIcon className="size-4" />
          </Link>
          <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1">
            <ProjectLink name={a.project} className="hidden shrink-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-[13px] text-muted-foreground hover:text-foreground lg:flex">
              <ProjectSwatch name={a.project} />
              {project}
            </ProjectLink>
            <span aria-hidden="true" className="hidden text-muted-foreground/60 lg:block">
              /
            </span>
            <DropdownMenu>
              <DropdownMenuTrigger aria-label={`${title}: more in ${project}`} className="flex h-9 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-left hover:bg-muted aria-expanded:bg-muted lg:h-7">
                {doc && <FileTextIcon className="size-4 shrink-0 text-primary max-sm:hidden" aria-label="Doc" />}
                <strong className="truncate text-sm font-semibold" aria-current="page">
                  {title}
                </strong>
                <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-80">
                <DropdownMenuGroup>
                  <DropdownMenuLabel>More in {project}</DropdownMenuLabel>
                  {more.map((m) => (
                    <DropdownMenuItem key={m.id} render={<PageLink id={m.id} />} className="gap-2.5">
                      <PageThumb id={m.id} kind={m.kind} compact className="h-7 w-10 shrink-0 overflow-hidden rounded-[4px] border px-1! pt-1! [&>span]:p-1!" />
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate font-medium">{m.title}</span>
                        <span className="text-xs text-muted-foreground">{ago(m.updated_at, now)}</span>
                      </span>
                    </DropdownMenuItem>
                  ))}
                  {more.length === 0 && <p className="px-1.5 py-1 text-[13px] text-muted-foreground">Nothing else here yet.</p>}
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuItem render={<ProjectLink name={a.project} />} className="font-medium text-primary">
                  See everything in {project}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </nav>
          {doc?.live && <LiveState status={status} people={people} />}
          <DropdownMenu onOpenChange={(open) => open && ask(`${a.latest_version}:${a.updated_at}`)}>
            <DropdownMenuTrigger aria-label="Version" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "h-9 shrink-0 gap-1.5 font-mono aria-expanded:bg-muted lg:h-7")}>
              v{v.version}
              <span className="font-sans font-normal text-muted-foreground max-sm:hidden">{versionLabel(v)}</span>
              <ChevronDownIcon className="text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-80">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Versions · {a.versions.length}</DropdownMenuLabel>
                {a.versions.map((x) => (
                  <DropdownMenuItem key={x.version} render={<PageLink id={a.id} version={x.version === a.latest_version ? undefined : x.version} />} className="items-start">
                    <span className="w-8 font-mono font-semibold text-primary">v{x.version}</span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{noteOf(x)}</span>
                      <span className="text-xs text-muted-foreground">
                        {by(x)} · {ago(x.created_at, now)}
                      </span>
                      {isDeck && history.has(x.version) && <span className="truncate text-xs text-muted-foreground">{changeLine(history.get(x.version), x.version === a.versions[a.versions.length - 1]?.version && !a.hidden)}</span>}
                    </span>
                    {x.version === v.version && <CheckIcon />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
              {!!a.hidden && (
                <>
                  <DropdownMenuSeparator />
                  <p className="px-2 py-1.5 text-xs text-muted-foreground">
                    {a.hidden === 1 ? "1 older version is" : `${a.hidden} older versions are`} past this workspace's history limit, so hidden.
                    {props.upgrade && (
                      <>
                        {" "}
                        <a href={props.upgrade} className="font-medium text-primary underline-offset-4 hover:underline">
                          Upgrade
                        </a>{" "}
                        to see {a.hidden === 1 ? "it" : "them"}.
                      </>
                    )}
                  </p>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <Popover>
            <Tooltip>
              <TooltipTrigger render={<PopoverTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Details" className="size-9 text-muted-foreground aria-expanded:bg-muted lg:size-7" />} />}>
                <InfoIcon />
              </TooltipTrigger>
              <TooltipContent>Details</TooltipContent>
            </Tooltip>
            <PopoverContent align="end" className="w-80 gap-3 p-3">
              <dl className="grid grid-cols-[100px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[13px]">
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
                    {project}
                  </ProjectLink>
                </dd>
                <dt className="text-muted-foreground">{doc || isMd ? "Type" : "Files"}</dt>
                <dd>{doc ? `Doc · ${bytes(v.total_bytes)}` : isMd ? `Markdown · ${v.entry} · ${bytes(v.total_bytes)}` : `${v.files.length} · ${bytes(v.total_bytes)}`}</dd>
                <dt className="text-muted-foreground">ID</dt>
                <dd className="font-mono">{a.id}</dd>
              </dl>
              <EditTags key={a.tags.join(",")} id={a.id} tags={a.tags} />
              {props.canDelete && (
                <div className="flex flex-wrap gap-1.5 border-t pt-3">
                  {v.version !== a.latest_version && <DeleteButton id={a.id} project={a.project} version={v.version} what={what} />}
                  <DeleteButton id={a.id} project={a.project} what={what} />
                </div>
              )}
            </PopoverContent>
          </Popover>
          {hasComments && (
            <BarButton label={commentsShown ? "Hide comments" : "Show comments"} onClick={toggleComments} pressed={commentsShown} className="max-sm:hidden">
              <MessageSquareIcon />
            </BarButton>
          )}
          {doc && (
            <DropdownMenu>
              <DropdownMenuTrigger aria-label="Export" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "h-7 shrink-0 aria-expanded:bg-muted max-sm:hidden")}>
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
          {isMd && (
            <DropdownMenu>
              <DropdownMenuTrigger aria-label="Markdown" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "h-7 shrink-0 aria-expanded:bg-muted max-sm:hidden")}>
                <BookOpenTextIcon />
                Markdown
                <ChevronDownIcon className="text-muted-foreground" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <MarkdownItems md={md} />
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {doc?.live && <SaveVersion id={a.id} className="h-7 max-sm:hidden" size="sm" />}
          <span aria-hidden="true" className="mx-1 hidden h-4 w-px bg-border sm:block" />
          {isDeck && <DeckControls deck={deck} edits={edits} id={a.id} versions={a.versions.length} />}
          {!doc && !isDeck && (
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger render={<DropdownMenuTrigger aria-label="Frame width" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "hidden h-7 gap-1 px-1.5 text-muted-foreground aria-expanded:bg-muted lg:inline-flex")} />}>
                  <WidthIcon />
                  <ChevronDownIcon className="size-3!" />
                </TooltipTrigger>
                <TooltipContent>Frame width</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuRadioGroup value={width} onValueChange={(x) => setWidth(x as Width)}>
                  {(Object.keys(WIDTHS) as Width[]).map((id) => {
                    const Icon = WIDTH_ICONS[id];
                    return (
                      <DropdownMenuRadioItem key={id} value={id} closeOnClick>
                        <Icon />
                        {WIDTH_NAMES[id]}
                      </DropdownMenuRadioItem>
                    );
                  })}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <BarButton label="Search (⌘K)" onClick={() => setCmd(true)} className="max-lg:hidden">
            <SearchIcon />
          </BarButton>
          <BarButton label="Copy link" onClick={copy} className="max-sm:hidden">
            <LinkIcon />
          </BarButton>
          {!doc && (
            <Tooltip>
              <TooltipTrigger render={<a href={frameUrl} target="_blank" rel="noopener" aria-label="Open full page" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "ml-1 h-7 max-sm:hidden")} />}>
                Open
                <ExternalLinkIcon />
              </TooltipTrigger>
              <TooltipContent>Open full page in a new tab</TooltipContent>
            </Tooltip>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger aria-label="More actions" className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "size-10 shrink-0 text-muted-foreground sm:hidden")}>
              <EllipsisIcon className="size-5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {hasComments && (
                <DropdownMenuItem onClick={toggleComments}>
                  <MessageSquareIcon />
                  {commentsShown ? "Hide comments" : "Show comments"}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={copy}>
                <LinkIcon />
                Copy link
              </DropdownMenuItem>
              {!doc && (
                <DropdownMenuItem render={<a href={frameUrl} target="_blank" rel="noopener" />}>
                  <ExternalLinkIcon />
                  Open full page
                </DropdownMenuItem>
              )}
              {doc && (
                <DropdownMenuItem render={<a href={exportUrl} download />}>
                  <FileDownIcon />
                  Export Markdown (.md)
                </DropdownMenuItem>
              )}
              {isMd && <MarkdownItems md={md} />}
              <DropdownMenuItem onClick={() => setCmd(true)}>
                <SearchIcon />
                Search
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {doc?.live && <SaveVersion id={a.id} className="size-10 sm:hidden" size="icon" />}
        </header>

        <div className="relative flex min-h-0 flex-1">
          {doc ? (
            <div className="min-w-0 flex-1 overflow-auto bg-card print:overflow-visible">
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
                        comments={comments === "closed" ? null : commentsEl}
                        commentFilter={commentFilter}
                      />
                    ) : (
                      <SavedDoc key={v.version} blocks={savedBlocks(doc.blocks)} prev={showChanges && doc.prev ? (JSON.parse(doc.prev) as unknown[]) : null} />
                    )}
                  </Suspense>
                </ClientOnly>
              </article>
            </div>
          ) : isDeck ? (
            <div className="flex min-w-0 flex-1 flex-col">
              {v.version !== a.latest_version && (
                <div role="status" className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 border-b bg-amber-50 px-4 py-2 text-[13px] text-amber-950 dark:bg-amber-950/60 dark:text-amber-100">
                  <span>
                    You're reading v{v.version}, saved {ago(v.created_at, now)} by {by(v)}. Old versions can't be edited.
                  </span>
                  <button type="button" onClick={() => deck.setView("compare")} className="font-medium underline underline-offset-2">
                    Compare with v{a.latest_version}
                  </button>
                  <PageLink id={a.id} className="font-medium underline underline-offset-2">
                    Go to the latest
                  </PageLink>
                </div>
              )}
              <DeckBody
                deck={deck}
                frameUrl={frameUrl}
                sealed={props.sealed}
                title={a.title}
                start={props.slide ?? 1}
                edits={props.deck?.editable ? edits : undefined}
                comments={openComments}
                compare={{
                  id: a.id,
                  versions: a.versions.map((x) => x.version).sort((p, q) => p - q),
                  // On the latest version: what its last change did. On an old one: it against the latest.
                  from: v.version === a.latest_version ? (a.versions[1]?.version ?? v.version) : v.version,
                  to: v.version === a.latest_version ? v.version : a.latest_version,
                }}
              />
            </div>
          ) : (
            <div className={cn("flex min-w-0 flex-1 justify-center", width !== "full" && "overflow-auto bg-muted/60 p-2.5 lg:p-4")}>
              <iframe
                ref={frame}
                src={frameUrl}
                title={a.title}
                sandbox={props.sealed ? SANDBOX : SANDBOX_OWN_ORIGIN}
                referrerPolicy="no-referrer"
                allow="clipboard-write; fullscreen"
                style={{ width: WIDTHS[width] }}
                className={cn("h-full max-w-full border-0", isMd ? "bg-card" : "bg-white", width !== "full" && "rounded-[10px] shadow-[0_1px_3px_rgba(0,0,0,.08)]")}
              />
            </div>
          )}
          {isDeck && (
            <aside
              aria-label="Comments"
              className={cn(
                "flex flex-col gap-2.5 overflow-y-auto bg-card p-4",
                "max-lg:absolute max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-20 max-lg:max-h-[60%] max-lg:rounded-t-[20px] max-lg:shadow-[0_-10px_30px_rgba(0,0,0,.12)]",
                "lg:w-[320px] lg:shrink-0 lg:border-l",
                (!commentsShown || deck.presenting) && "hidden",
              )}
            >
              <DeckComments id={a.id} threads={props.deck?.threads ?? []} slides={props.deck?.editable ? edits.slides : (props.deck?.slides ?? [])} n={deck.n} go={(n) => deck.go(n)} now={now} onClose={() => setComments("closed")} />
            </aside>
          )}
          {doc?.live && (
            <aside
              aria-label="Comments"
              className={cn(
                "flex flex-col gap-2 overflow-y-auto bg-card p-4 print:hidden",
                "max-lg:absolute max-lg:inset-x-0 max-lg:bottom-0 max-lg:max-h-[60%] max-lg:rounded-t-[20px] max-lg:shadow-[0_-10px_30px_rgba(0,0,0,.12)]",
                "lg:w-[320px] lg:shrink-0 lg:border-l",
                comments === "closed" && "hidden",
                comments === "auto" && "max-lg:hidden",
              )}
            >
              <div className="flex items-center justify-between">
                <h2 className="flex items-center gap-1.5 font-semibold">
                  <MessageSquareIcon className="size-4 text-primary" />
                  Comments
                </h2>
                <div className="flex items-center gap-1">
                  <ToggleGroup aria-label="Which comments" value={[commentFilter]} onValueChange={(x) => x[0] && setCommentFilter(x[0] as "open" | "resolved")} spacing={0} className="rounded-lg bg-secondary p-0.5">
                    {(["open", "resolved"] as const).map((f) => (
                      <ToggleGroupItem key={f} value={f} className="h-7 rounded-md! border-0 px-2.5 text-xs text-muted-foreground capitalize hover:bg-transparent data-pressed:bg-card data-pressed:text-foreground data-pressed:shadow-xs">
                        {f}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                  <Button variant="ghost" size="icon-sm" aria-label="Close comments" onClick={() => setComments("closed")} className="lg:hidden">
                    <XIcon />
                  </Button>
                </div>
              </div>
              <div ref={setCommentsEl} className="doc-comments" />
              <p className="text-[13px] text-muted-foreground">Select text and press the comment button to start a thread. Agents comment with add_comment.</p>
            </aside>
          )}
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
/** Deletes the page (or doc), or one old version of it, after asking. */
function DeleteButton({ id, project, version, what }: { id: string; project: string | null; version?: number; what: "page" | "doc" | "deck" | "Markdown file" }) {
  const router = useRouter();
  const remove = useServerFn(deletePage);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const label = version ? `Delete v${version}` : `Delete ${what}`;
  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button variant="ghost" size="sm" className="text-destructive hover:bg-destructive/10 hover:text-destructive" />}>
        <Trash2Icon />
        {label}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{version ? `Delete version ${version}?` : `Delete this ${what}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {version
              ? `Its files are deleted for good. The other versions stay, and the link to v${version} stops working.`
              : `Every version, its files${what === "doc" ? ", images and comments" : ""} are deleted for good, and links to it stop working. It can't be undone.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={busy}
            className="bg-destructive text-white hover:bg-destructive/90 dark:bg-destructive"
            onClick={async () => {
              setBusy(true);
              try {
                const r = await remove({ data: { id, version } });
                if ("error" in r) return setError(r.error ?? null);
                toast.success(version ? `Deleted v${version}` : `Deleted the ${what}`);
                if (version) await router.navigate({ to: "/a/$id", params: { id }, search: {} });
                else if (project === null) await router.navigate({ to: "/no-project" });
                else await router.navigate({ to: "/p/$project", params: { project } });
                await router.invalidate();
              } finally {
                setBusy(false);
              }
            }}
          >
            {label}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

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
            "inline-flex h-7 items-center gap-1.5 rounded-full px-2 text-xs font-medium sm:px-2.5",
            status === "live" ? "bg-primary/10 text-primary" : status === "connecting" ? "bg-muted text-muted-foreground" : "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-100",
          )}
        >
          <span className={cn("size-1.5 rounded-full bg-current", status === "connecting" && "animate-pulse")} aria-hidden="true" />
          <span className="max-sm:sr-only">{label}</span>
        </TooltipTrigger>
        <TooltipContent className="max-w-64">{tip}</TooltipContent>
      </Tooltip>
    </div>
  );
}

/** Whether the screen is a phone's (under Tailwind's sm). Not until the browser says so. */
function useNarrow() {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const q = window.matchMedia("(max-width: 639px)");
    const on = () => setNarrow(q.matches);
    on();
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return narrow;
}

/** Whether the screen is wide enough for panels beside the page (Tailwind's lg). Wide until the browser says otherwise. */
function useWide() {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const q = window.matchMedia("(min-width: 1024px)");
    const on = () => setWide(q.matches);
    on();
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return wide;
}

function BarButton({ label, onClick, children, pressed, className }: { label: string; onClick: () => void; children: React.ReactNode; pressed?: boolean; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} aria-pressed={pressed} onClick={onClick} className={cn("shrink-0 text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground", className)} />}>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A markdown artifact's reading page follows the app's theme: it says when it is ready, and gets the theme then and
 * on every change. Opened on its own, it follows the system's.
 */
function useMarkdownTheme(on: boolean) {
  const theme = useTheme();
  const ref = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => {
    if (!on) return;
    const send = () => ref.current?.contentWindow?.postMessage({ type: "oa-theme", theme }, "*");
    const onMessage = (e: MessageEvent) => {
      if (e.source === ref.current?.contentWindow && (e.data as { type?: string } | null)?.type === "oa-md-ready") send();
    };
    window.addEventListener("message", onMessage);
    send();
    return () => window.removeEventListener("message", onMessage);
  }, [on, theme]);
  return ref;
}

type MarkdownActions = { raw: string; download: string; copy: () => Promise<void>; busy: boolean };

/** The file as written (raw, download) and a copy of it as an editable doc. */
function useMarkdownActions(id: string, version: number, frameUrl: string): MarkdownActions {
  const toDoc = useServerFn(docFromMarkdown);
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  return {
    raw: `${frameUrl}?raw`,
    download: `${frameUrl}?download`,
    busy,
    copy: async () => {
      setBusy(true);
      try {
        const r = await toDoc({ data: { id, version } });
        if ("error" in r) throw new Error(r.error);
        toast.success(`Copied ${r.title} to a new doc`);
        await navigate({ to: "/a/$id", params: { id: r.id } });
      } catch (e) {
        toast.error((e as Error).message || "Couldn't make the doc.");
      } finally {
        setBusy(false);
      }
    },
  };
}

function MarkdownItems({ md }: { md: MarkdownActions }) {
  return (
    <>
      <DropdownMenuItem render={<a href={md.raw} target="_blank" rel="noopener" />}>
        <CodeIcon />
        View raw Markdown
      </DropdownMenuItem>
      <DropdownMenuItem render={<a href={md.download} download />}>
        <FileDownIcon />
        Download .md
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => void md.copy()} disabled={md.busy}>
        <FilePlusIcon />
        Copy to an editable doc
      </DropdownMenuItem>
    </>
  );
}
