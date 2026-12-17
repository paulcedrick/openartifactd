import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";
import { notFound, redirect } from "@tanstack/react-router";
import { safeNext } from "../../auth.ts";
import { accessNote, contentBase } from "../../config.ts";
import { makeViewToken } from "../../crypto.ts";
import { fileKey } from "../../storage.ts";
import type { UiContext } from "../context";
import { layoutCookie, type Layout } from "../lib/urls";
import { everythingSearch, homeSearch, loginSearch, memorySearch, projectSearch, serverSearch, tagSearch, tagsSearch, viewerSearch } from "../lib/search";
import { similarTags } from "../../artifacts.ts";
import { frontMatter, markdownInApp } from "../../markdown.ts";
import { isMemoryError } from "../../memory.ts";
import type { Shell } from "../types";
import type { KeyRow } from "../pages/keys";
import { isAccountError, type Role } from "../../accounts.ts";
import { runChecks } from "../../setup-check.ts";
import { asWorkspace, canManage, effectiveRole, FIRST_WORKSPACE, isWorkspaceError, type WorkspaceId, type WorkspaceRole } from "../../workspaces.ts";
import { isPublishError } from "../../artifacts.ts";
import { isLimitError } from "../../extension.ts";
import { DeckEditError, isDeckEditError, slideChanges, type DeckOp, type SlideThread } from "../../decks.ts";

/** A refusal for the screen: the reason, and where to raise the limit when the server's extension says. */
type Refusal = { error: string; upgrade?: string | null };
const refusal = (e: unknown): Refusal | null => (isLimitError(e) ? { error: e.message, upgrade: e.upgrade } : isAccountError(e) || isWorkspaceError(e) || isPublishError(e) ? { error: e.message } : null);

/**
 * Data for each screen. Every call goes through the Hono app first (src/app.tsx), which puts the
 * signed-in user and the services in the request context.
 */
const PAGE_SIZE = 24;

const updateFor = (c: UiContext): Shell["update"] => {
  if (!c.user?.admin) return null;
  const s = c.svc.updates.current();
  return s.state === "available" ? { version: s.latest, url: s.releases[0]?.url ?? s.releasesUrl } : null;
};

const shellOf = async (c: UiContext): Promise<Shell> => ({
  site: { name: c.svc.cfg.siteName, appUrl: c.svc.cfg.appUrl, version: c.svc.cfg.version, terms: c.svc.seam.terms, privacy: c.svc.seam.privacy, reportErrors: c.svc.seam.reportsErrors },
  billing: c.ws !== null && c.role && canManage(c.role) ? c.svc.seam.billing(c.ws) : null,
  user: c.user ? { login: c.user.login, name: c.user.name, avatar_url: c.user.avatar_url, admin: c.user.admin, superadmin: c.user.superadmin, manage: !!c.role && canManage(c.role) } : null,
  // The switcher in the header: only with many workspaces, the only time the app loads the person's list.
  workspace:
    c.user && c.workspaces
      ? { current: c.workspaces.find((w) => w.id === c.ws)?.name ?? null, list: c.workspaces.map((w) => ({ id: Number(w.id), name: w.name })) }
      : null,
  // The sidebar's projects: the workspace's own, most recently active first (cached with the Projects screen's).
  projects: c.user && c.ws !== null ? (await c.svc.artifacts.projectSummaries(c.ws)).map((p) => ({ name: p.name, pages: p.pages })) : [],
  update: updateFor(c),
  now: Date.now(),
});

/** Reads a cookie of this request, for switching the session's workspace. */
const cookie = (name: string) => getCookie(name);

/**
 * Screens behind sign-in. A call without a session sends the browser to the sign-in page; someone signed in who
 * belongs to no workspace yet (only with many workspaces) goes to make one.
 */
const signedIn = createMiddleware({ type: "function" }).server(({ next, context }) => {
  if (!context.user) throw redirect({ to: "/login" });
  if (context.ws === null) throw redirect({ to: "/workspaces/new" });
  return next();
});

/** Screens that only exist with many workspaces (WORKSPACES=many), for anyone signed in. */
const manyWorkspaces = createMiddleware({ type: "function" }).server(({ next, context }) => {
  if (context.svc.cfg.workspaces !== "many") throw notFound();
  if (!context.user) throw redirect({ to: "/login" });
  return next();
});

/** The workspace a signed-in screen works in: the session's. */
const wsOf = (c: UiContext): WorkspaceId => c.ws!;
/** The signed-in person's role in that workspace. */
const roleOf = (c: UiContext): WorkspaceRole => c.role ?? "member";

/** The person's role in a workspace they belong to: the session's, or looked up for another of theirs. */
const roleIn = async (c: UiContext, ws: WorkspaceId): Promise<WorkspaceRole> => {
  if (ws === c.ws) return roleOf(c);
  const m = (await c.svc.workspaces.mine(c.user!.id)).find((w) => w.id === ws);
  return effectiveRole(ws, m?.role ?? "member", c.user!.admin);
};

/** A page opened by id is read in its own workspace, if this person is in it; otherwise it doesn't exist for them. */
const pageWs = async (c: UiContext, id: string): Promise<WorkspaceId> => {
  const ws = await c.svc.workspaces.forPage(c.user!.id, id);
  if (ws === null) throw notFound();
  return ws;
};

const layoutFrom = (screen: string, fallback: Layout): Layout => {
  const v = getCookie(layoutCookie(screen));
  return v === "grid" || v === "list" ? v : fallback;
};

export const shellData = createServerFn({ method: "GET" }).handler(async ({ context }) => shellOf(context));

export const homeData = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(homeSearch)
  .handler(async ({ context, data }) => {
    const { artifacts, db } = context.svc;
    const ws = wsOf(context);
    const [projects, recent, [totals]] = await Promise.all([
      artifacts.projects(ws),
      artifacts.search(ws, { limit: 4 }),
      db.in(ws)`select count(*)::int as pages, count(distinct coalesce(created_by_key::text, 'u' || created_by_user::text))::int as agents from artifacts where workspace_id = ${ws}`,
    ]);
    return {
      shell: await shellOf(context),
      projects,
      recent: recent.items,
      totals: totals as { pages: number; agents: number },
      layout: layoutFrom("home", "grid"),
      sort: data.sort ?? ("activity" as const),
    };
  });

export const projectData = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator((input: { name: string | null; search: Record<string, unknown> }) => ({ name: input.name === null ? null : String(input.name), search: projectSearch(input.search) }))
  .handler(async ({ context, data: { name, search: f } }) => {
    const { artifacts } = context.svc;
    const ws = wsOf(context);
    const offset = f.offset ?? 0;
    const scope = name === null ? { noProject: true } : { projects: [name] };
    const nChanges = Math.min(f.changes ?? 8, 200);
    const narrowed = !!(f.q || f.agent?.length || f.tag?.length);
    const [list, info, facets, changes, notebooks] = await Promise.all([
      artifacts.search(ws, { ...scope, q: f.q, agents: f.agent, tags: f.tag, sort: f.sort, limit: PAGE_SIZE, offset, count: narrowed }),
      artifacts.projectSummary(ws, name),
      artifacts.facets(ws, { project: name }),
      artifacts.changes(ws, { project: name, limit: nChanges + 1 }),
      name === null ? [] : context.svc.memory.list(ws, name),
    ]);
    // A project that only has memory so far still has its screen.
    if (!info && name !== null && !notebooks.length) throw notFound();
    return {
      shell: await shellOf(context),
      project: { name, pages: info?.pages ?? 0, versions: info?.versions ?? 0, updated_at: info?.updated_at ?? null, by: changes[0]?.by ?? null, agents: info?.agents ?? [], notebooks: notebooks.length },
      items: list.items,
      // Without a search or filter, every page of the project matches, and its summary has the exact number.
      total: narrowed ? list.total! : (info?.pages ?? 0),
      capped: narrowed && list.capped,
      more: list.more,
      offset,
      pageSize: PAGE_SIZE,
      changes: changes.slice(0, nChanges),
      moreChanges: changes.length > nChanges,
      facets: { agents: facets.agents, tags: facets.tags },
      filter: f,
      layout: layoutFrom("project", "grid"),
    };
  });

// ---------- project memory ----------

/**
 * A project's Memory tab: its notebooks (the index first), the open one with its changes, and the notebooks
 * forgotten in the last 30 days. Every member reads and changes it, as agents do.
 */
export const memoryData = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator((input: { project: string; search: Record<string, unknown> }) => ({ project: String(input.project ?? "").slice(0, 100), search: memorySearch(input.search ?? {}) }))
  .handler(async ({ context, data: { project, search: f } }) => {
    const { artifacts, memory } = context.svc;
    const ws = wsOf(context);
    const [info, notebooks, forgotten] = await Promise.all([artifacts.projectSummary(ws, project), memory.list(ws, project), memory.forgotten(ws, project)]);
    if (!info && !notebooks.length && !forgotten.length) throw notFound();
    const want = f.forgotten ? null : (f.n ?? notebooks[0]?.name ?? null);
    const open = want ? await memory.get(ws, project, want) : null;
    const changes = open ? await memory.changes(ws, project, open.name) : [];
    // Links between notebooks ("deploys.md" in the index) open that notebook on this tab.
    const names = new Set(notebooks.map((n) => n.name));
    const html = open ? markdownInApp(open.text).replace(/href="([^"#?]+)"/g, (m, h: string) => (names.has(h) ? `href="?n=${encodeURIComponent(h)}"` : m)) : "";
    return {
      shell: await shellOf(context),
      project: { name: project, pages: info?.pages ?? 0 },
      notebooks,
      open: open ? { name: open.name, title: open.title, description: open.description, text: open.text, size: open.size, version: open.version, updated_at: open.updated_at, by: open.by, html } : null,
      /** A notebook asked for by name that isn't there (forgotten, or never was). */
      missing: want && !open && f.n ? want : null,
      changes,
      forgotten,
      view: f.forgotten ? ("forgotten" as const) : ("notebook" as const),
      mcp: `${context.svc.cfg.appUrl}/mcp?project=${encodeURIComponent(project)}`,
    };
  });

type MemoryRefusal = { error: string; current?: { text: string; version: string; by: string | null; updated_at: Date } };
/** A memory refusal for the screen, with the text as it stands when someone else changed it first. */
const memoryRefusal = (e: unknown): MemoryRefusal | null => {
  if (isMemoryError(e)) return { error: e.message, ...(e.current ? { current: e.current } : {}) };
  const r = refusal(e);
  return r ? { error: r.error } : null;
};

/** Saves a notebook from the Memory tab's editor: the whole text, checked against the version the person opened. */
export const saveMemory = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator((input: { project: string; name: string; text: string; version: string }) => ({
    project: String(input.project ?? ""),
    name: String(input.name ?? ""),
    text: String(input.text ?? ""),
    version: String(input.version ?? ""),
  }))
  .handler(async ({ context, data }) => {
    try {
      const saved = await context.svc.memory.write(wsOf(context), data.project, data.name, data.text, data.version, { userId: context.user!.id });
      return { saved: { name: saved.name, version: saved.version, notices: saved.notices } };
    } catch (e) {
      const r = memoryRefusal(e);
      if (r) return r;
      throw e;
    }
  });

/** "Forget" on the Memory tab: hidden from agents at once, its index line taken out; restorable for 30 days. */
export const forgetMemory = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator((input: { project: string; name: string; reason: string; version: string }) => ({
    project: String(input.project ?? ""),
    name: String(input.name ?? ""),
    reason: String(input.reason ?? ""),
    version: String(input.version ?? ""),
  }))
  .handler(async ({ context, data }) => {
    try {
      const out = await context.svc.memory.forget(wsOf(context), data.project, data.name, data.reason, data.version, { userId: context.user!.id });
      return { forgotten: { name: out.name, restorable_until: out.restorable_until } };
    } catch (e) {
      const r = memoryRefusal(e);
      if (r) return r;
      throw e;
    }
  });

/** "Restore" in the Forgotten list: the notebook back for agents, with its index line when the index has room. */
export const restoreMemory = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator((input: { project: string; id: number }) => ({ project: String(input.project ?? ""), id: Number(input.id) }))
  .handler(async ({ context, data }) => {
    try {
      const out = await context.svc.memory.restore(wsOf(context), data.project, data.id, { userId: context.user!.id });
      return { restored: { name: out.name, index_line_restored: out.index_line_restored } };
    } catch (e) {
      const r = memoryRefusal(e);
      if (r) return r;
      throw e;
    }
  });

export const everythingData = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(everythingSearch)
  .handler(async ({ context, data: f }) => {
    const { artifacts } = context.svc;
    const offset = f.offset ?? 0;
    const narrowed = !!(f.q || f.kind?.length || f.project?.length || f.none || f.agent?.length || f.tag?.length);
    const ws = wsOf(context);
    const [list, facets] = await Promise.all([
      artifacts.search(ws, { q: f.q, kinds: f.kind, projects: f.project, noProject: f.none, agents: f.agent, tags: f.tag, sort: f.sort, limit: PAGE_SIZE, offset, count: narrowed }),
      artifacts.facets(ws),
    ]);
    // Unfiltered, everything matches: the facet total is exact and already loaded.
    const total = narrowed ? list.total! : facets.total;
    return { shell: await shellOf(context), items: list.items, total, capped: narrowed && list.capped, more: list.more, offset, pageSize: PAGE_SIZE, facets, filter: f, layout: layoutFrom("everything", "list") };
  });

export const tagsData = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(tagsSearch)
  .handler(async ({ context, data: f }) => {
    const all = await context.svc.artifacts.tags(wsOf(context));
    const shown = f.q ? all.filter((t) => t.tag.includes(f.q!)) : all;
    const sorted =
      f.sort === "name"
        ? [...shown].sort((a, b) => a.tag.localeCompare(b.tag))
        : f.sort === "recent"
          ? [...shown].sort((a, b) => +new Date(b.updated_at) - +new Date(a.updated_at) || a.tag.localeCompare(b.tag))
          : shown;
    return { shell: await shellOf(context), tags: sorted, total: all.length, filter: f, layout: layoutFrom("tags", "list") };
  });

export const tagData = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator((input: { tag: string; search: Record<string, unknown> }) => ({ tag: String(input.tag).trim().toLowerCase(), search: tagSearch(input.search) }))
  .handler(async ({ context, data: { tag, search: f } }) => {
    const { artifacts } = context.svc;
    const ws = wsOf(context);
    const offset = f.offset ?? 0;
    const nChanges = Math.min(f.changes ?? 8, 200);
    const narrow = (f.tag ?? []).filter((t) => t !== tag);
    const narrowed = !!(f.q || narrow.length || f.project?.length);
    const [list, info, changes, all] = await Promise.all([
      artifacts.search(ws, { q: f.q, allTags: [tag, ...narrow], projects: f.project, sort: f.sort, limit: PAGE_SIZE, offset, count: narrowed }),
      artifacts.tag(ws, tag),
      artifacts.changes(ws, { tag, limit: nChanges + 1 }),
      artifacts.tags(ws),
    ]);
    if (!info) throw notFound();
    const counts = new Map(all.map((t) => [t.tag, t.artifacts]));
    return {
      shell: await shellOf(context),
      tag: { name: tag, ...info, by: changes[0]?.by ?? null },
      similar: similarTags(tag, [...counts.keys()]).map((t) => [t, counts.get(t)!] as [string, number]),
      manage: canManage(roleOf(context)),
      items: list.items,
      total: narrowed ? list.total! : info.artifacts,
      capped: narrowed && list.capped,
      more: list.more,
      offset,
      pageSize: PAGE_SIZE,
      changes: changes.slice(0, nChanges),
      moreChanges: changes.length > nChanges,
      filter: { ...f, tag: narrow.length ? narrow : undefined },
      layout: layoutFrom("tag", "grid"),
    };
  });

/** An artifact's tags, from its details: anyone in the workspace, as agents can. No new version. */
export const saveTags = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator((input: { id: string; tags: string[] }) => ({ id: String(input.id), tags: (Array.isArray(input.tags) ? input.tags : []).map(String).slice(0, 50) }))
  .handler(async ({ context, data }) => {
    const ws = await pageWs(context, data.id);
    const a = await context.svc.artifacts.describe(ws, data.id, { tags: data.tags });
    if (!a) throw notFound();
    return { tags: a.tags };
  });

/** Renames a tag on every artifact that has it, or merges it into a tag that exists. Owners and admins only. */
export const renameTag = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator((input: { from: string; to: string }) => ({ from: String(input.from ?? "").trim().toLowerCase(), to: String(input.to ?? "").slice(0, 100) }))
  .handler(async ({ context, data }) => {
    if (!canManage(roleOf(context))) return { error: "Only the workspace's owners and admins can rename tags." };
    if (!data.to.trim()) return { error: "A tag needs a name." };
    return context.svc.artifacts.renameTag(wsOf(context), data.from, data.to);
  });

export const agentsData = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(async ({ context }) => ({ shell: await shellOf(context), agents: await context.svc.artifacts.agents(wsOf(context)) }));

export const viewerData = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator((input: { id: string; search: Record<string, unknown> }) => ({ id: String(input.id), v: viewerSearch(input.search).v }))
  .handler(async ({ context, data }) => {
    const { artifacts, cfg } = context.svc;
    const ws = await pageWs(context, data.id);
    const a = await artifacts.get(ws, data.id);
    if (!a) throw notFound();
    // A page from another of the person's workspaces: the session moves there, so the header and lists follow.
    if (ws !== context.ws && (await context.svc.auth.switchWorkspace(cookie, ws))) context = { ...context, ws, role: await roleIn(context, ws) };
    const v = a.versions.find((x) => x.version === (data.v ?? a.latest_version)) ?? a.versions[0]!;
    const more = (await artifacts.search(ws, a.project === null ? { noProject: true, limit: 7 } : { projects: [a.project], limit: 7 })).items
      .filter((x) => x.id !== a.id)
      .slice(0, 6)
      .map((x) => ({ id: x.id, kind: x.kind, title: x.title, updated_at: x.updated_at }));
    // A doc: the latest version is the live doc, edited over /collab; an older one is its saved blocks.
    // An old version also brings the one before it, to show what changed.
    let doc: { live: boolean; blocks: string | null; prev: string | null } | null = null;
    if (a.kind === "doc") {
      const live = v.version === a.latest_version;
      const read = async (n: number) => {
        const raw = await context.svc.storage.get(fileKey(a.id, n, "doc.json"));
        return raw ? new TextDecoder().decode(raw) : null;
      };
      doc = { live, blocks: live ? null : await read(v.version), prev: live || v.version === 1 ? null : await read(v.version - 1) };
    }
    // A deck: each slide's id, hash and notes, for edits and the notes box, and the comment threads on it.
    let deck: DeckData | null = null;
    if (a.kind === "deck") {
      const [d, threads] = await Promise.all([context.svc.decks.read(ws, a.id, v.version), context.svc.decks.comments(ws, a.id, { resolved: true })]);
      deck = {
        slides: d!.slides.map((s) => ({ id: s.id, hash: s.hash, title: s.title, layout: s.layout, notes: s.notes })),
        threads,
        editable: v.version === a.latest_version,
      };
    }
    return {
      shell: await shellOf(context),
      artifact: a,
      version: v.version,
      doc,
      deck,
      frameUrl: `${contentBase(cfg, a.id, makeViewToken(cfg.secret, a.id, v.version))}${v.entry}`,
      sealed: cfg.contentMode === "single",
      link: `${cfg.appUrl}/a/${a.id}${v.version === a.latest_version ? "" : `?v=${v.version}`}`,
      more,
      canDelete: (await artifacts.mayDelete(ws, a.id, { userId: context.user!.id, manage: canManage(await roleIn(context, ws)) })) === true,
      upgrade: a.hidden ? context.svc.seam.upgrade(ws) : null,
    };
  });

export type DeckData = {
  slides: { id: string; hash: string; title: string; layout: string; notes: string }[];
  threads: SlideThread[];
  /** Whether this is the latest version, the one people edit. */
  editable: boolean;
};

/** The deck of a person's request, in its own workspace; not found when it isn't a deck they can see. */
const deckOf = async (c: UiContext, id: string) => {
  const ws = await pageWs(c, id);
  const a = await c.svc.artifacts.get(ws, id);
  if (!a || a.kind !== "deck") throw notFound();
  return { ws, id: a.id, actor: { userId: c.user!.id } };
};

/** A deck edit's refusal for the screen; `conflict` when a slide changed since the person's copy of it. */
const deckRefusal = (e: unknown): (Refusal & { conflict?: boolean }) | null => (isDeckEditError(e) ? { error: e.message, conflict: !!e.slide || /isn't where it was|no slide/i.test(e.message) } : refusal(e));

/**
 * A person's edits to a deck: text typed on a slide, notes, and the grid's move, duplicate and delete. They go
 * into the version the person has open (one per editing spell). `duplicate` copies a slide, notes and all.
 */
export const editDeck = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator((input: { id: string; ops: (DeckOp | { op: "duplicate"; id: string })[] }) => ({ id: String(input.id), ops: Array.isArray(input.ops) ? input.ops.slice(0, 50) : [] }))
  .handler(async ({ context, data }) => {
    const d = await deckOf(context, data.id);
    const { decks } = context.svc;
    try {
      let read: Awaited<ReturnType<typeof decks.read>> | null = null;
      const ops: DeckOp[] = [];
      for (const op of data.ops) {
        if (op.op !== "duplicate") {
          ops.push(op as DeckOp);
          continue;
        }
        read ??= await decks.read(d.ws, d.id);
        const s = read!.slides.find((x) => x.id === op.id);
        if (!s) throw new DeckEditError(`No slide ${op.id}: someone may have deleted it.`);
        ops.push({ op: "insert", html: s.html, notes: s.notes, after: s.id });
      }
      const r = await decks.edit(d.ws, d.id, ops, d.actor, null, { person: true });
      return { version: r.version, changed: r.changed, slides: r.views.map((s) => ({ id: s.id, hash: s.hash, title: s.title, layout: s.layout, notes: s.notes })) };
    } catch (e) {
      const r = deckRefusal(e);
      if (r) return r;
      throw e;
    }
  });

/** "Save version" on a deck: the version the person's edits went into gets their note, and closes. */
export const saveDeckVersion = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator((input: { id: string; note?: string }) => ({ id: String(input.id), note: String(input.note ?? "").trim().slice(0, 500) || null }))
  .handler(async ({ context, data }) => {
    const d = await deckOf(context, data.id);
    return context.svc.decks.saveVersion(d.ws, d.id, d.actor, data.note);
  });

/** Comments on a deck's slides: a new thread, a reply, or resolving (and reopening) one. */
export const deckComment = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(
    (input: { id: string } & ({ action: "add"; slide: string; markdown: string } | { action: "reply"; thread: string; markdown: string } | { action: "resolve"; thread: string; resolved: boolean })) => input,
  )
  .handler(async ({ context, data }) => {
    const d = await deckOf(context, data.id);
    const { decks } = context.svc;
    try {
      if (data.action === "add") return await decks.comment(d.ws, d.id, { slide: String(data.slide), markdown: String(data.markdown ?? "") }, d.actor);
      if (data.action === "reply") await decks.reply(d.ws, d.id, String(data.thread), String(data.markdown ?? ""), d.actor);
      else await decks.resolve(d.ws, d.id, String(data.thread), data.resolved !== false, d.actor);
      return { ok: true as const };
    } catch (e) {
      const r = deckRefusal(e);
      if (r) return r;
      throw e;
    }
  });

/** Which slides each of a deck's recent versions changed, for the version list. */
export const deckHistory = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator((input: { id: string }) => ({ id: String(input.id) }))
  .handler(async ({ context, data }) => {
    const d = await deckOf(context, data.id);
    return context.svc.decks.history(d.ws, d.id);
  });

/** Two versions of a deck to compare slide by slide: each one's slides and the address to show them. */
export const deckCompare = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator((input: { id: string; from: number; to: number }) => ({ id: String(input.id), from: Number(input.from), to: Number(input.to) }))
  .handler(async ({ context, data }) => {
    const d = await deckOf(context, data.id);
    const { decks, cfg } = context.svc;
    const side = async (n: number) => {
      const r = await decks.read(d.ws, d.id, n);
      return { version: r!.version, frameUrl: `${contentBase(cfg, d.id, makeViewToken(cfg.secret, d.id, r!.version))}${r!.entry}`, slides: r!.slides.map((s) => ({ id: s.id, hash: s.hash, title: s.title })) };
    };
    try {
      const [from, to] = await Promise.all([side(data.from), side(data.to)]);
      return { from, to, changes: slideChanges(from.slides, to.slides) };
    } catch (e) {
      const r = refusal(e);
      if (r) return r;
      throw e;
    }
  });

const NOT_YOURS = "Only the workspace's owners and admins, and whoever published it, can delete it.";

/** Deletes a page or doc, or with `version` one old version of it. */
export const deletePage = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator((input: { id: string; version?: number }) => ({ id: String(input.id), version: input.version === undefined ? undefined : Number(input.version) }))
  .handler(async ({ context, data }) => {
    const { artifacts } = context.svc;
    const ws = await pageWs(context, data.id);
    const may = await artifacts.mayDelete(ws, data.id, { userId: context.user!.id, manage: canManage(await roleIn(context, ws)) });
    if (may === null) throw notFound();
    if (!may) return { error: NOT_YOURS };
    try {
      if (data.version === undefined) await artifacts.remove(ws, data.id);
      else await artifacts.removeVersion(ws, data.id, data.version);
    } catch (e) {
      if (isPublishError(e)) return { error: e.message };
      throw e;
    }
    return { ok: true as const };
  });

// ---------- usage ----------

export const usageData = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(async ({ context }) => {
    const ws = wsOf(context);
    const { seam } = context.svc;
    const [usage, w, limits, traffic] = await Promise.all([context.svc.artifacts.usage(ws), context.svc.workspaces.get(ws), seam.describe(ws), context.svc.traffic.thisMonth(ws)]);
    const manage = canManage(roleOf(context));
    return {
      shell: await shellOf(context),
      usage,
      traffic,
      workspace: context.svc.cfg.workspaces === "many" ? (w?.name ?? null) : null,
      // From the server's extension, when it has any: the workspace's limits, and where to raise them.
      limits,
      upgrade: manage ? seam.upgrade(ws) : null,
      billing: manage ? seam.billing(ws) : null,
    };
  });

/** Export and import: what the workspace holds, for its owners and admins to take elsewhere or add to. */
export const transferData = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(async ({ context }) => {
    const ws = wsOf(context);
    const manage = canManage(roleOf(context));
    const [usage, w] = await Promise.all([manage ? context.svc.artifacts.usage(ws) : null, context.svc.workspaces.get(ws)]);
    return {
      shell: await shellOf(context),
      manage,
      workspace: context.svc.cfg.workspaces === "many" ? (w?.name ?? null) : null,
      holds: usage ? { pages: usage.pages, docs: usage.docs, versions: usage.versions, bytes: usage.bytes } : null,
    };
  });

/** "Save version" on a doc: the live doc as the next version, with the person's note. */
export const saveDocVersion = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator((input: { id: string; note?: string }) => ({ id: String(input.id), note: String(input.note ?? "").trim().slice(0, 500) || null }))
  .handler(async ({ context, data }) => {
    const { artifacts, docs } = context.svc;
    const ws = await pageWs(context, data.id);
    const a = await artifacts.get(ws, data.id);
    if (!a || a.kind !== "doc") throw notFound();
    try {
      return await docs.saveVersion(ws, a.id, { userId: context.user!.id }, data.note);
    } catch (e) {
      if (isLimitError(e)) return { error: e.message, upgrade: e.upgrade };
      throw e;
    }
  });

/** "Restore": an old version back as the live doc, saved as a new version. */
export const restoreDocVersion = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator((input: { id: string; version: number }) => ({ id: String(input.id), version: Number(input.version) }))
  .handler(async ({ context, data }) => {
    const { artifacts, docs } = context.svc;
    const ws = await pageWs(context, data.id);
    const a = await artifacts.get(ws, data.id);
    if (!a || a.kind !== "doc") throw notFound();
    try {
      return await docs.restore(ws, a.id, data.version, { userId: context.user!.id });
    } catch (e) {
      if (isLimitError(e)) return { error: e.message, upgrade: e.upgrade };
      throw e;
    }
  });

/** "New doc": an empty doc in a project, made by the person. */
export const createDoc = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator((input: { project?: string | null }) => ({ project: input.project ? String(input.project).slice(0, 100) : null }))
  .handler(({ context, data }) => context.svc.docs.create(wsOf(context), { title: "Untitled doc", markdown: "", project: data.project }, { userId: context.user!.id }));

/**
 * "Copy to an editable doc" on a markdown artifact: a new doc made from the version's .md file, in the same project
 * with the same tags. The markdown artifact stays as it is.
 */
export const docFromMarkdown = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator((input: { id: string; version: number }) => ({ id: String(input.id ?? ""), version: Number(input.version) }))
  .handler(async ({ context, data }) => {
    const ws = wsOf(context);
    const a = await context.svc.artifacts.get(ws, data.id);
    const v = a?.versions.find((x) => x.version === data.version);
    if (!a || a.kind !== "markdown" || !v) throw notFound();
    const raw = await context.svc.storage.get(fileKey(a.id, v.version, v.entry));
    if (!raw) return { error: "The Markdown file is missing from storage." };
    const md = new TextDecoder().decode(raw);
    const fm = frontMatter(md);
    // The doc's title is its first heading: keep the artifact's title when the text has no level-1 heading of its own.
    // Callouts (> [!NOTE]) have no block of their own in a doc: they stay quotes, led by their name in bold.
    const text = fm.body.replace(/^(\s*>\s*)\[!(note|tip|important|warning|caution)\][ \t]*$/gim, (_m, q: string, k: string) => `${q}**${k[0]!.toUpperCase()}${k.slice(1).toLowerCase()}**`);
    const body = /^#\s/m.test(text) ? text : `# ${a.title}\n\n${text}`;
    const made = await context.svc.docs.create(ws, { markdown: body, project: a.project, tags: a.tags, note: `Copied from ${a.title} (v${v.version}, Markdown)` }, { userId: context.user!.id });
    return { ...made, title: a.title };
  });

export const keysData = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(async ({ context }) => {
    const manage = canManage(roleOf(context));
    const rows = (await context.svc.auth.listKeys(wsOf(context))) as unknown as (KeyRow & { created_by_id: number | null })[];
    // Admins may revoke any agent; others only the ones they connected.
    const keys: KeyRow[] = rows.map(({ created_by_id, ...k }) => ({ ...k, can_revoke: manage || created_by_id === context.user!.id }));
    return { shell: await shellOf(context), keys };
  });

/** Creates a key and returns it once; the page shows it and never again. */
export const createKey = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator((input: { label: string }) => ({ label: String(input.label ?? "").slice(0, 200) }))
  .handler(async ({ context, data }) => {
    try {
      return { created: await context.svc.auth.createKey(wsOf(context), data.label, context.user!.id) };
    } catch (e) {
      return { error: (e as Error).message };
    }
  });

export const revokeKey = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator((input: { id: number }) => ({ id: Number(input.id) }))
  .handler(async ({ context, data }) => {
    const ok = await context.svc.auth.revokeKey(wsOf(context), data.id, { userId: context.user!.id, role: roleOf(context) });
    return ok ? { ok: true as const } : { error: "Only an admin or the person who connected this agent can revoke it." };
  });

/** Server functions behind the update screen: admins only. */
const adminOnly = createMiddleware({ type: "function" }).server(({ next, context }) => {
  if (!context.user) throw redirect({ to: "/login" });
  if (!context.user.admin) throw new Error("Only admins can install updates.");
  return next();
});

export const updatesData = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(async ({ context }) => {
    const shell = await shellOf(context);
    if (!context.user!.admin) return { shell, admin: false as const };
    const { updates, installer, cfg } = context.svc;
    return { shell, admin: true as const, channel: cfg.updates.channel, check: updates.current(), progress: await installer.progress() };
  });

/** Polled while an update runs. `version` is the app answering, which changes once the switch is done. */
export const updateProgress = createServerFn({ method: "GET" })
  .middleware([adminOnly])
  .handler(async ({ context }) => ({ version: context.svc.cfg.version, progress: await context.svc.installer.progress() }));

export const checkForUpdates = createServerFn({ method: "POST" })
  .middleware([adminOnly])
  .handler(({ context }) => context.svc.updates.check());

export const installUpdate = createServerFn({ method: "POST" })
  .middleware([adminOnly])
  .validator((input: { version: string }) => ({ version: String(input.version ?? "") }))
  .handler(({ context, data }) => context.svc.installer.install(data.version, context.user!.login));

export const goBackUpdate = createServerFn({ method: "POST" })
  .middleware([adminOnly])
  .handler(({ context }) => context.svc.installer.goBack(context.user!.login));

/** The MCP sign-in consent page. Only reachable through /oauth/authorize, which fills context.oauth. */
export const consentData = createServerFn({ method: "GET" }).handler(async ({ context }) => ({
  shell: await shellOf(context),
  ...(context.oauth ?? { error: "Start the sign-in again from your app.", client: null, redirectHost: null, agent: "", fields: {} }),
}));

export const loginData = createServerFn({ method: "GET" })
  .validator(loginSearch)
  .handler(async ({ context, data }) => {
    const { cfg, auth } = context.svc;
    return {
      shell: await shellOf(context),
      next: safeNext(data.next),
      providers: auth.providers(),
      // The email and password form shows once someone has such an account, or when there is nothing else.
      password: (await context.svc.accounts.anyLocal()) || (cfg.localAccounts && !auth.providers().length && !cfg.devLogin),
      // A new server with GitHub or OIDC set up can still start with an email and password admin.
      setup: cfg.localAccounts && !cfg.devLogin && (await context.svc.accounts.needsSetup()),
      access: accessNote(cfg),
      devLogin: cfg.devLogin,
      error: context.loginError,
      forgot: context.svc.accounts.canSendResets(),
      signUp: context.svc.accounts.signUpOpen(),
      emailCode: context.svc.accounts.emailCodesOn(),
    };
  });

/** First-run setup, an invite or a password reset. Only reachable through the Hono routes, which fill context.account. */
export const accountData = createServerFn({ method: "GET" }).handler(async ({ context }) => ({
  shell: await shellOf(context),
  account: context.account ?? null,
  providers: context.svc.auth.providers(),
  devLogin: context.svc.cfg.devLogin,
}));

/** The people screen's actions: the workspace's owners and admins. */
const peopleScreen = createMiddleware({ type: "function" }).server(({ next, context }) => {
  if (!context.user || context.ws === null) throw redirect({ to: "/login" });
  if (!canManage(roleOf(context))) throw new Error("Only admins can do this.");
  return next();
});

export const peopleData = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(async ({ context }) => {
    const shell = await shellOf(context);
    if (!canManage(roleOf(context))) return { shell, admin: false as const };
    const { accounts, cfg } = context.svc;
    const ws = wsOf(context);
    return {
      shell,
      admin: true as const,
      me: { id: context.user!.id, role: roleOf(context) },
      localAccounts: cfg.localAccounts,
      mailer: !!context.svc.seam.mailer,
      people: await accounts.people(ws),
      removed: await accounts.removedPeople(ws),
      invites: await accounts.pendingInvites(ws),
    };
  });

/** A change to someone in the workspace: nothing, or why it was refused. */
const personCall = async (run: () => Promise<unknown>): Promise<{ ok: true } | Refusal> => {
  try {
    await run();
    return { ok: true };
  } catch (e) {
    const r = refusal(e);
    if (r) return r;
    throw e;
  }
};

export const setPersonRole = createServerFn({ method: "POST" })
  .middleware([peopleScreen])
  .validator((input: { id: number; role: string }) => ({ id: Number(input.id), role: String(input.role ?? "") }))
  .handler(({ context, data }) => personCall(() => context.svc.accounts.setRole(wsOf(context), { user: context.user!, role: roleOf(context) }, data.id, data.role)));

export const removePerson = createServerFn({ method: "POST" })
  .middleware([peopleScreen])
  .validator((input: { id: number }) => ({ id: Number(input.id) }))
  .handler(({ context, data }) => personCall(() => context.svc.accounts.removePerson(wsOf(context), { user: context.user!, role: roleOf(context) }, data.id)));

export const addPersonBack = createServerFn({ method: "POST" })
  .middleware([peopleScreen])
  .validator((input: { id: number }) => ({ id: Number(input.id) }))
  .handler(({ context, data }) => personCall(() => context.svc.accounts.addBack(wsOf(context), { user: context.user!, role: roleOf(context) }, data.id)));

/** An invite or reset link, returned once: only its hash is kept. `sent`: it was emailed too. */
type LinkResult = { link: { link: string; email: string; expires_at: Date; kind: "invite" | "reset"; sent: boolean } } | Refusal;
const accountCall = async (run: () => Promise<{ link: string; email: string; expires_at: Date; sent: boolean }>, kind: "invite" | "reset"): Promise<LinkResult> => {
  try {
    return { link: { ...(await run()), kind } };
  } catch (e) {
    const r = refusal(e);
    if (r) return r;
    throw e;
  }
};

export const inviteSomeone = createServerFn({ method: "POST" })
  .middleware([peopleScreen])
  .validator((input: { email: string; role: Role }) => ({ email: String(input.email ?? "").slice(0, 300), role: (input.role === "admin" ? "admin" : "member") as Role }))
  .handler(({ context, data }) => accountCall(() => context.svc.accounts.invite(wsOf(context), data.email, data.role, context.user!), "invite"));

export const cancelInvite = createServerFn({ method: "POST" })
  .middleware([peopleScreen])
  .validator((input: { id: number }) => ({ id: Number(input.id) }))
  .handler(async ({ context, data }) => {
    await context.svc.accounts.cancelInvite(wsOf(context), data.id);
    return { ok: true };
  });

export const makeResetLink = createServerFn({ method: "POST" })
  .middleware([peopleScreen])
  .validator((input: { id: number }) => ({ id: Number(input.id) }))
  .handler(({ context, data }) => accountCall(() => context.svc.accounts.resetLink(wsOf(context), data.id, context.user!), "reset"));

export const setupCheckData = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(async ({ context }) => {
    const shell = await shellOf(context);
    if (!context.user!.admin) return { shell, admin: false as const };
    return { shell, admin: true as const, report: await runChecks(context.svc) };
  });

// ---------- many workspaces: make one, switch, settings ----------

/** A change to a workspace: done, or why it was refused. */
const workspaceCall = async <T,>(run: () => Promise<T>): Promise<{ ok: true; value: T } | { error: string }> => {
  try {
    return { ok: true, value: await run() };
  } catch (e) {
    if (isWorkspaceError(e)) return { error: e.message };
    throw e;
  }
};

export const newWorkspaceData = createServerFn({ method: "GET" })
  .middleware([manyWorkspaces])
  .handler(async ({ context }) => ({ shell: await shellOf(context), first: context.ws === null }));

/** Makes a workspace with the person as its owner, and works in it from now on. */
export const createWorkspace = createServerFn({ method: "POST" })
  .middleware([manyWorkspaces])
  .validator((input: { name: string }) => ({ name: String(input.name ?? "").slice(0, 200) }))
  .handler(async ({ context, data }) => {
    const may = await context.svc.seam.mayCreateWorkspace(context.user!);
    if (!may.ok) return { error: may.reason };
    const r = await workspaceCall(() => context.svc.workspaces.create({ name: data.name }, context.user!.id));
    if ("error" in r) return r;
    await context.svc.auth.switchWorkspace(cookie, r.value.id);
    return { ok: true as const };
  });

/** The header's switcher: works in another of the person's workspaces. */
export const switchWorkspace = createServerFn({ method: "POST" })
  .middleware([manyWorkspaces])
  .validator((input: { id: number }) => ({ id: Number(input.id) }))
  .handler(async ({ context, data }) => {
    const ok = await context.svc.auth.switchWorkspace(cookie, data.id as WorkspaceId);
    return ok ? { ok: true as const } : { error: "You aren't in that workspace." };
  });

export const workspaceData = createServerFn({ method: "GET" })
  .middleware([manyWorkspaces, signedIn])
  .handler(async ({ context }) => {
    const w = (await context.svc.workspaces.get(wsOf(context)))!;
    return {
      shell: await shellOf(context),
      workspace: { name: w.name, slug: w.slug },
      canEdit: canManage(roleOf(context)),
      canDelete: roleOf(context) === "owner" && wsOf(context) !== FIRST_WORKSPACE,
    };
  });

/** Renames the workspace and changes its address: its owners and admins. */
export const saveWorkspace = createServerFn({ method: "POST" })
  .middleware([manyWorkspaces, signedIn])
  .validator((input: { name: string; slug: string }) => ({ name: String(input.name ?? "").slice(0, 200), slug: String(input.slug ?? "").slice(0, 100) }))
  .handler(async ({ context, data }) => {
    if (!canManage(roleOf(context))) return { error: "Only the workspace's owners and admins can change it." };
    const r = await workspaceCall(() => context.svc.workspaces.rename(wsOf(context), data));
    return "error" in r ? r : { ok: true as const };
  });

/** Deletes the workspace with everything in it: its owners, typing its name to confirm. Not the first workspace. */
export const deleteWorkspace = createServerFn({ method: "POST" })
  .middleware([manyWorkspaces, signedIn])
  .validator((input: { name: string }) => ({ name: String(input.name ?? "") }))
  .handler(async ({ context, data }) => {
    const ws = wsOf(context);
    if (roleOf(context) !== "owner") return { error: "Only the workspace's owners can delete it." };
    if (ws === FIRST_WORKSPACE) return { error: "This is the server's first workspace, which can't be deleted." };
    const w = (await context.svc.workspaces.get(ws))!;
    if (data.name.trim() !== w.name) return { error: `Type the workspace's name, ${w.name}, to delete it.` };
    await context.svc.artifacts.removeWorkspace(ws);
    return { ok: true as const };
  });

// ----- the Server area: every workspace and person, for the server's superadmins -----

/**
 * Superadmins only. Everyone else signed in gets "Not found", the same as an address that doesn't exist, so the
 * Server area can't be found by trying. A superadmin in no workspace yet may still use it.
 */
const superadminOnly = createMiddleware({ type: "function" }).server(({ next, context }) => {
  if (!context.user) throw redirect({ to: "/login" });
  if (!context.user.superadmin) throw notFound();
  return next();
});

/** What every Server screen shows around itself: the frame and the Server sidebar's counts. */
const serverFrame = async (c: UiContext) => {
  const [shell, nav] = await Promise.all([shellOf(c), c.svc.serverAdmin.nav()]);
  return { shell, nav };
};

export const serverOverviewData = createServerFn({ method: "GET" })
  .middleware([superadminOnly])
  .handler(async ({ context }) => ({ ...(await serverFrame(context)), overview: await context.svc.serverAdmin.overview() }));

export const serverWorkspacesData = createServerFn({ method: "GET" })
  .middleware([superadminOnly])
  .validator(serverSearch)
  .handler(async ({ context, data }) => {
    const admin = context.svc.serverAdmin;
    return { ...(await serverFrame(context)), list: await admin.workspaces({ q: data.q, offset: data.offset }), columns: admin.columnLabels, q: data.q ?? null, offset: data.offset ?? 0 };
  });

export const serverPeopleData = createServerFn({ method: "GET" })
  .middleware([superadminOnly])
  .validator(serverSearch)
  .handler(async ({ context, data }) => ({ ...(await serverFrame(context)), list: await context.svc.serverAdmin.people({ q: data.q, offset: data.offset }), q: data.q ?? null, offset: data.offset ?? 0 }));

export const serverAuditData = createServerFn({ method: "GET" })
  .middleware([superadminOnly])
  .validator(serverSearch)
  .handler(async ({ context, data }) => ({ ...(await serverFrame(context)), list: await context.svc.serverAdmin.audit({ offset: data.offset }), offset: data.offset ?? 0 }));

/** One of the extension's list screens (a waitlist, say). */
export const serverListData = createServerFn({ method: "GET" })
  .middleware([superadminOnly])
  .validator((input: { id: string; search: Record<string, unknown> }) => ({ id: String(input.id ?? ""), search: serverSearch(input.search ?? {}) }))
  .handler(async ({ context, data: { id, search } }) => {
    const list = context.svc.serverAdmin.list(id);
    if (!list) throw notFound();
    const page = await list.rows({ q: search.q ?? null, offset: search.offset ?? 0, limit: 50 });
    return { ...(await serverFrame(context)), id: list.id, label: list.label, description: list.description ?? null, page, q: search.q ?? null, offset: search.offset ?? 0 };
  });

/**
 * Opens a workspace's record: its people, usage and page titles. A POST, made by a click, so that hovering a row
 * never opens one; each opening is written to the audit log.
 */
export const openServerWorkspace = createServerFn({ method: "POST" })
  .middleware([superadminOnly])
  .validator((input: { id: number }) => ({ id: Math.floor(Number(input.id)) }))
  .handler(async ({ context, data }) => {
    if (!Number.isSafeInteger(data.id) || data.id < 1) return { error: "That workspace doesn't exist." };
    const admin = context.svc.serverAdmin;
    const ws = asWorkspace(data.id);
    const record = await admin.workspace(ws);
    if (!record) return { error: "That workspace doesn't exist." };
    await admin.record(context.user!, "workspace.open", `${record.name} (#${record.id})`, ws);
    return { record };
  });
