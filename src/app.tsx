import { Hono, type Context } from "hono";
import { contentBase, contentRequest, type Config } from "./config.ts";
import type { Db } from "./db.ts";
import type { Storage } from "./storage.ts";
import { docFileKey, fileKey } from "./storage.ts";
import { Artifacts, KINDS, PublishError, typeFor, type Actor, type Deleter } from "./artifacts.ts";
import { DeckEditError, Decks, type DeckOp } from "./decks.ts";
import { Auth, safeNext, type ProviderId, type User } from "./auth.ts";
import { AccountError, Accounts } from "./accounts.ts";
import { checkViewToken, makeViewToken, randomString } from "./crypto.ts";
import { withStorageShim } from "./content-shim.ts";
import { withDeckRuntime } from "./deck-runtime.ts";
import { MD_FONTS, renderMarkdownPage } from "./markdown.ts";
import { McpServer } from "./mcp.ts";
import { isMemoryError, Memory, memoryName } from "./memory.ts";
import { appName } from "./oauth.ts";
import { Uploads } from "./uploads.ts";
import { Updates } from "./updates.ts";
import { Installer } from "./installer.ts";
import { DocEditError, Docs, type Op, type SocketData } from "./docs.ts";
import { fromForm, fromJson } from "./publish-input.ts";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AccountPage, Ui, UiContext } from "./web/context.ts";
import { asWorkspace, canManage, type WorkspaceId, type WorkspaceRole } from "./workspaces.ts";
import { isLimitError, Seam, type AppEnv, type Extension } from "./extension.ts";
import { ServerAdmin } from "./server-admin.ts";
import { Traffic } from "./traffic.ts";
import { isTransferError, Transfer } from "./transfer.ts";

/** The signed-in person, and the workspace their session works in (null when nobody is signed in). */
type Env = AppEnv;

const randomName = () => randomString(20);
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The web UI is a TanStack Start app (src/web). Hono stays in front of it: every request passes the
 * content-domain check, the session and the CSRF check here first, and only then reaches `ui`.
 * Without `ui` (some tests) only the API, MCP and sign-in routes exist.
 */
export type Web = { ui: Ui; clientDir?: URL };

/** What a browser may send about one error, and how many a minute from one person (or address) and from everyone. */
const BROWSER_ERROR_BYTES = 16_000;
class PerMinute {
  private minute = 0;
  private counts = new Map<string, number>();
  private total = 0;
  take(key: string, each = 10, all = 300): boolean {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== this.minute) [this.minute, this.counts, this.total] = [now, new Map(), 0];
    const n = this.counts.get(key) ?? 0;
    if (n >= each || this.total >= all) return false;
    this.counts.set(key, n + 1);
    this.total++;
    return true;
  }
}

export function createApp(
  cfg: Config,
  db: Db,
  storage: Storage,
  web?: Web,
  deps: { updates?: Updates; installer?: Installer; docs?: Docs; traffic?: Traffic; log?: (line: string) => void; extension?: Extension } = {},
) {
  // The deployment's extension (src/extension.ts). Without one every part keeps the app's own behaviour.
  const seam = new Seam(deps.extension);
  const artifacts = new Artifacts(db, storage, cfg.maxUploadBytes, seam);
  const docs = deps.docs ?? new Docs(db, storage, artifacts);
  const decks = new Decks(artifacts, storage, db);
  const transfer = new Transfer(db, storage, artifacts, { appUrl: cfg.appUrl, version: cfg.version, maxBytes: cfg.maxUploadBytes }, (id) => docs.liveState(id));
  const auth = new Auth(db, cfg, seam);
  const workspaces = auth.workspaces;
  const accounts = new Accounts(db, cfg, auth, deps.log);
  const uploads = new Uploads(db);
  const memory = new Memory(db, seam);
  const mcp = new McpServer({
    memory,
    artifacts,
    docs,
    decks,
    uploads,
    storage,
    appUrl: cfg.appUrl,
    // Same short-lived view tokens the viewer uses, so agents can download files with plain curl.
    siteName: cfg.siteName,
    houseStyle: cfg.houseStyle,
    filesBase: (id, version) => contentBase(cfg, id, makeViewToken(cfg.secret, id, version)),
  });
  // Bytes the pages domain serves, per workspace and month (src/traffic.ts). src/start.ts writes them every 30 s.
  const traffic = deps.traffic ?? new Traffic(db);
  const app = new Hono<Env>() as Hono<Env> & { docs: Docs; accounts: Accounts; traffic: Traffic; websocket: Docs["websocket"] };
  app.docs = docs;
  app.accounts = accounts;
  app.traffic = traffic;
  // Live editing, plus the setup check's probe: a socket that answers "ok" and closes, to show sockets get through.
  type Sock = Parameters<Docs["websocket"]["open"]>[0];
  const isProbe = (ws: Sock) => (ws.data as unknown as { kind: string }).kind === "probe";
  app.websocket = {
    open: async (ws) => {
      if (!isProbe(ws)) return docs.websocket.open(ws);
      ws.send("ok");
      ws.close(1000, "ok");
    },
    message: async (ws, m) => (isProbe(ws) ? undefined : docs.websocket.message(ws, m)),
    close: async (ws) => (isProbe(ws) ? undefined : docs.websocket.close(ws)),
  };
  // boot() passes one that checks daily; without it nothing is fetched unless asked.
  const updates = deps.updates ?? new Updates(cfg.updates, cfg.version);
  // Asks the updater service to install a release. Tests pass one that talks to a pretend updater.
  const installer = deps.installer ?? new Installer(cfg.updater, updates);
  const serverAdmin = new ServerAdmin(db, artifacts, traffic, seam, auth);
  const svc: UiContext["svc"] = { cfg, db, storage, artifacts, docs, decks, auth, accounts, workspaces, updates, installer, seam, traffic, serverAdmin, memory };
  const LOGIN_ERROR = "oa_login_error";

  // ---------- content host: CONTENT_HOST ----------
  // Serves uploaded files only, with a view token in the path. No cookies, no app routes.
  // Wildcard mode: <id>.<pages domain>/t/<token>/<path>. Single-host mode: <pages host>/<id>/t/<token>/<path>.
  app.use("*", async (c, next) => {
    const req = contentRequest(cfg, c.req.header("host"), new URL(c.req.url).pathname);
    if (req === null) return next();
    // The setup check page fetches this from the browser: it shows the page domain's DNS, certificate and proxy
    // reach this app with the host intact. It says nothing about any page.
    if (req.path === "/_probe") return c.json({ ok: true, app: "openartifactd", host: c.req.header("host") ?? null }, 200, { "access-control-allow-origin": "*", "cache-control": "no-store" });
    if (req.path.startsWith("/_md/")) return markdownAsset(c, req.path.slice(5));
    if (req.id === null) return c.text("Not found", 404);
    return serveContent(c, req.id, req.path);
  });

  // Single-host mode puts every page on one origin, so each runs sealed: the CSP sandbox (without allow-same-origin)
  // gives it an opaque origin even when opened outside the viewer. It can't read other pages' storage, set cookies,
  // register a service worker, or send the app's cookies along (its requests count as cross-site).
  const sealed = cfg.contentMode === "single";
  const SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

  /** Which workspace a page belongs to, kept a minute so its files (images, scripts) don't each ask the database. */
  const owners = new Map<string, { ws: WorkspaceId; at: number }>();
  async function ownerOf(id: string): Promise<WorkspaceId | null> {
    const hit = owners.get(id);
    if (hit && Date.now() - hit.at < 60_000) return hit.ws;
    // any-workspace: the view token already proved access to this page; this only finds whose page it is.
    const [a] = await db.any`select workspace_id from artifacts where id = ${id}`;
    if (!a) return null;
    if (owners.size > 10_000) owners.clear();
    const ws = asWorkspace(a.workspace_id);
    owners.set(id, { ws, at: Date.now() });
    return ws;
  }

  /** What a visitor sees instead of a page the extension stopped serving. No link: the visitor may not be in the workspace. */
  const pausedPage = (reason: string) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page paused</title>` +
    `<style>body{font:16px/1.5 system-ui,sans-serif;color:#1f2a24;max-width:34rem;margin:15vh auto;padding:0 1.5rem}h1{font-size:1.25rem;margin:0 0 .5rem}p{margin:0;color:#4b5a52}</style></head>` +
    `<body><h1>This page is paused</h1><p>${escapeHtml(reason)}</p></body></html>`;

  /**
   * What a markdown artifact's reading page loads from its own host: the IBM Plex fonts the app ships, and Mermaid
   * for pages with diagrams (the image copies it from the build; without it, diagrams stay as their source text).
   */
  async function markdownAsset(c: Context, name: string) {
    const rel = name === "mermaid.js" ? "mermaid/dist/mermaid.min.js" : MD_FONTS[name];
    if (!rel) return c.text("Not found", 404);
    const f = Bun.file(new URL(`../node_modules/${rel}`, import.meta.url));
    if (!(await f.exists())) return c.text("Not found", 404);
    return new Response(f, {
      headers: {
        "content-type": name.endsWith(".js") ? "text/javascript; charset=utf-8" : "font/woff2",
        "cache-control": "public, max-age=86400",
        "access-control-allow-origin": "*",
        "cross-origin-resource-policy": "cross-origin",
        "x-content-type-options": "nosniff",
      },
    });
  }

  async function serveContent(c: Context, id: string, pathname: string) {
    const m = pathname.match(/^\/t\/([^/]+)\/(.*)$/);
    if (c.req.method !== "GET" && c.req.method !== "HEAD") return c.text("Method not allowed", 405);
    if (!m) return c.text("Not found", 404);
    const version = checkViewToken(cfg.secret, id, m[1]!);
    if (version === null) return c.text(`This link has expired. Open the artifact again from ${cfg.appUrl}.`, 403);
    let path = decodeURIComponent(m[2]!);
    const html = path === "" || path.endsWith("/") || typeFor(path)?.startsWith("text/html") || typeFor(path)?.startsWith("text/markdown");
    // any-workspace: the signed view token in the path is the permission, for this one page and version.
    const [v] = html ? await db.any`select v.entry, a.kind, a.title, a.workspace_id from versions v join artifacts a on a.id = v.artifact_id where v.artifact_id = ${id} and v.version = ${version}` : [];
    if (v) owners.set(id, { ws: asWorkspace(v.workspace_id), at: Date.now() });
    if (path === "" || path.endsWith("/")) {
      if (!v) return c.text("Not found", 404);
      path = path === "" ? v.entry : path + "index.html";
    }
    let type = typeFor(path);
    if (!type || path.includes("..")) return c.text("Not found", 404);
    let data = await storage.get(fileKey(id, version, path));
    if (!data) return c.text("Not found", 404);
    // Page traffic: counted for the page's workspace, and the extension may refuse it (a plan's monthly cap).
    // A HEAD sends no body, so it neither counts nor is refused.
    const ws = c.req.method === "GET" ? await ownerOf(id) : null;
    if (ws !== null) {
      try {
        await seam.check(ws, { kind: "traffic.serve", bytes: data.byteLength });
      } catch (e) {
        if (!isLimitError(e)) throw e;
        return c.html(pausedPage(e.message), 429, { "cache-control": "no-store", "content-security-policy": `${SANDBOX}; frame-ancestors ${cfg.appUrl}` });
      }
      traffic.add(ws, data.byteLength);
    }
    const headers: Record<string, string> = {
      "content-type": type,
      "cache-control": "private, max-age=600",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      // Only the app may frame these pages.
      "content-security-policy": sealed ? `${SANDBOX}; frame-ancestors ${cfg.appUrl}` : `frame-ancestors ${cfg.appUrl}`,
      "cross-origin-resource-policy": "cross-origin",
      "access-control-allow-origin": "*",
    };
    // A browser opening the page (an iframe or a tab) gets it ready to view; agents downloading files (no
    // Sec-Fetch-Dest, and not asking for HTML) get the bytes as published, so a file they upload again stays clean.
    const dest = c.req.header("sec-fetch-dest");
    const browser = dest ? dest === "iframe" || dest === "document" || dest === "frame" : (c.req.header("accept") ?? "").includes("text/html");
    if (type.startsWith("text/html")) headers.vary = "sec-fetch-dest, accept";
    // ?raw shows a text file as plain text and ?download saves it, both as published: how the viewer offers a
    // markdown file as written.
    const download = c.req.query("download") !== undefined;
    const raw = c.req.query("raw") !== undefined && (type.startsWith("text/") || type.includes("json"));
    if (download) headers["content-disposition"] = `attachment; filename="${path.split("/").pop()!.replace(/["\\]/g, "")}"`;
    else if (raw) headers["content-type"] = type = "text/plain; charset=utf-8";
    // A deck's slides get the theme and the runtime that presents them (deck-runtime.ts).
    else if (browser && v?.kind === "deck" && path === v.entry) data = withDeckRuntime(data);
    // A markdown artifact's file opens as a reading page (markdown.ts).
    else if (browser && v?.kind === "markdown" && path === v.entry) {
      data = new TextEncoder().encode(renderMarkdownPage(new TextDecoder().decode(data), { title: v.title }));
      headers["content-type"] = type = "text/html; charset=utf-8";
      headers.vary = "sec-fetch-dest, accept";
    }
    if (sealed && type.startsWith("text/html")) {
      // Pages a browser opens get a few lines that stand in for storage a sealed page can't have, so a page that
      // touches localStorage keeps working (for the visit) instead of stopping at the error.
      if (browser) data = withStorageShim(data);
    }
    return c.body(data as Uint8Array<ArrayBuffer>, 200, headers);
  }

  // ---------- app host ----------

  app.get("/healthz", async (c) => {
    // The updater and monitoring read the version from here to tell which release is running, and the schema
    // (highest migration in the database) to tell whether its migrations ran.
    // any-workspace: the schema is the server's.
    const [{ schema }] = await db`select coalesce(max(id), 0)::int as schema from schema_migrations`;
    return c.json({ status: "ok", version: cfg.version, schema });
  });
  // Browser assets from `vite build`. Names carry a content hash, so they can be cached for good. (In dev, Vite serves them.)
  const clientDir = web?.clientDir;
  if (clientDir) {
    app.get("/assets/:file", async (c) => {
      const name = c.req.param("file");
      if (!/^[\w.-]+\.(js|css|woff2?|svg|png|map)$/.test(name)) return c.notFound();
      const f = Bun.file(new URL(`assets/${name}`, clientDir));
      if (!(await f.exists())) return c.notFound();
      return new Response(f, { headers: { "cache-control": "public, max-age=31536000, immutable" } });
    });
  }

  /** Forms that sign someone in or make an account. They come before any session, so they get their own check. */
  const accountForm = (path: string) =>
    path === "/setup" || path === "/auth/password" || path === "/auth/code" || path === "/auth/code/verify" || path === "/forgot" || path === "/signup" || path.startsWith("/invite/") || path.startsWith("/reset/") || path.startsWith("/signup/");
  app.use("*", async (c, next) => {
    // Cookies only count for the app's own pages and for navigations. A request a page on another host sent in the
    // background (same-site included, e.g. from a sibling subdomain) gets no session, whatever the browser attached.
    const fetchSite = c.req.header("sec-fetch-site");
    const background = (fetchSite === "same-site" || fetchSite === "cross-site") && c.req.header("sec-fetch-mode") !== "navigate";
    const session = background ? null : await auth.sessionFromRequest(c);
    c.set("user", session?.user ?? null);
    c.set("ws", session?.ws ?? null);
    c.set("role", session?.role ?? null);
    // Session-authenticated writes must come from our own pages.
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && (c.get("user") || accountForm(c.req.path)) && !c.req.header("authorization")) {
      const origin = c.req.header("origin");
      if (origin && origin !== cfg.appUrl) return c.text("Cross-site request refused", 403);
    }
    await next();
    c.header("x-content-type-options", "nosniff");
    c.header("referrer-policy", "same-origin");
  });

  const loginRedirect = (c: Context) => c.redirect(`/login?next=${encodeURIComponent(new URL(c.req.url).pathname + new URL(c.req.url).search)}`);
  /**
   * A new server with no sign-in provider sends visitors to create the first account. With GitHub or OIDC set up,
   * the first person to sign in becomes the admin as before, and the sign-in page links to /setup as well. Dev
   * sign-in (local trials) skips it.
   */
  const firstRun = async () => cfg.localAccounts && !cfg.devLogin && !providers.length && (await accounts.needsSetup());

  // ----- sign-in -----
  const providers = auth.providers();
  const isProvider = (p: string): p is ProviderId => providers.some((x) => x.id === p);

  app.get("/login", async (c) => {
    if (c.get("user")) return c.redirect(safeNext(c.req.query("next")));
    if (await firstRun()) return c.redirect("/setup");
    // A refused sign-in comes back here once, with its reason in a short-lived cookie.
    const loginError = getCookie(c, LOGIN_ERROR);
    if (loginError) deleteCookie(c, LOGIN_ERROR, { path: "/login" });
    return toUi(c, loginError ? { loginError } : {}, loginError ? 403 : undefined);
  });
  app.get("/auth/:provider", async (c, next) => {
    const p = c.req.param("provider");
    if (p === "code") return next(); // the emailed-code form, below
    if (!isProvider(p)) return c.notFound();
    return auth.start(c, p, c.req.query("next") ?? "/");
  });
  app.get("/auth/:provider/callback", async (c) => {
    const p = c.req.param("provider");
    if (!isProvider(p)) return c.notFound();
    const r = await auth.callback(c, p);
    if ("error" in r) {
      setCookie(c, LOGIN_ERROR, r.error, { path: "/login", httpOnly: true, sameSite: "Lax", maxAge: 60, secure: cfg.appUrl.startsWith("https:") });
      return c.redirect("/login", 302);
    }
    return c.redirect(r.next);
  });
  if (cfg.devLogin) {
    app.post("/auth/dev", async (c) => {
      const user = await auth.upsertUser({ provider: "dev", subject: "1", login: "dev", name: "Local developer", avatar_url: null });
      await auth.createSession(c, user.id);
      return c.redirect(safeNext(c.req.query("next")));
    });
  }

  // ----- email and password accounts (src/accounts.ts) -----
  const loginError = (c: Context, error: string, next?: string) => {
    setCookie(c, LOGIN_ERROR, error, { path: "/login", httpOnly: true, sameSite: "Lax", maxAge: 60, secure: cfg.appUrl.startsWith("https:") });
    return c.redirect(next && next !== "/" ? `/login?next=${encodeURIComponent(next)}` : "/login", 302);
  };
  const form = async (c: Context) =>
    Object.fromEntries(Object.entries(await c.req.parseBody().catch(() => ({}))).map(([k, v]) => [k, typeof v === "string" ? v : ""])) as Record<string, string | undefined>;
  const accountPage = (c: Context<Env>, account: AccountPage, status?: number) => toUi(c, { account }, status);

  app.post("/auth/password", async (c) => {
    const f = await form(c);
    const next = safeNext(f.next ?? c.req.query("next"));
    try {
      const user = await accounts.signIn(f.email ?? "", f.password ?? "");
      await auth.createSession(c, user.id);
      return c.redirect(next);
    } catch (e) {
      if (e instanceof AccountError) return loginError(c, e.message, next);
      throw e;
    }
  });

  // Sign-in codes sent by email, when the extension turns them on: the email, then the code. The email's link opens the
  // form with the code filled in; only pressing Sign in uses it, so a mail scanner opening links can't.
  app.post("/auth/code", async (c) => {
    if (!accounts.emailCodesOn()) return c.notFound();
    const f = await form(c);
    const next = safeNext(f.next ?? c.req.query("next"));
    const email = (f.email ?? "").trim();
    try {
      await accounts.sendCode(email);
      return accountPage(c, { page: "code", email: email.toLowerCase(), next, sent: true });
    } catch (e) {
      if (e instanceof AccountError) return loginError(c, e.message, next);
      throw e;
    }
  });
  app.get("/auth/code", async (c) => {
    if (!accounts.emailCodesOn()) return c.notFound();
    const email = (c.req.query("email") ?? "").trim().toLowerCase();
    if (!email) return c.redirect("/login");
    const code = /^\d{6}$/.test(c.req.query("code") ?? "") ? c.req.query("code") : undefined;
    return accountPage(c, { page: "code", email, code, next: safeNext(c.req.query("next")) });
  });
  app.post("/auth/code/verify", async (c) => {
    if (!accounts.emailCodesOn()) return c.notFound();
    const f = await form(c);
    const next = safeNext(f.next);
    const email = (f.email ?? "").trim().toLowerCase();
    try {
      const user = await accounts.signInWithCode(email, f.code ?? "");
      await auth.createSession(c, user.id);
      return c.redirect(next);
    } catch (e) {
      if (e instanceof AccountError || isLimitError(e)) return accountPage(c, { page: "code", email, next, error: (e as Error).message }, 400);
      throw e;
    }
  });

  // First run: the first account, made with the setup code from the server's log or its SETUP_CODE setting.
  app.get("/setup", async (c) => {
    if (!cfg.localAccounts || !(await accounts.needsSetup())) return c.redirect(c.get("user") ? "/" : "/login");
    accounts.setupCode(); // makes sure a code is in the log
    return accountPage(c, { page: "setup", fromSetting: !!cfg.setupCode, code: c.req.query("code") ?? "" });
  });
  app.post("/setup", async (c) => {
    const f = await form(c);
    try {
      const user = await accounts.setup({ code: f.code ?? "", name: f.name ?? "", email: f.email ?? "", password: f.password ?? "" });
      await auth.createSession(c, user.id);
      return c.redirect("/settings/setup?welcome=1");
    } catch (e) {
      if (!(e instanceof AccountError)) throw e;
      if (!(await accounts.needsSetup())) return loginError(c, e.message);
      return accountPage(c, { page: "setup", fromSetting: !!cfg.setupCode, code: f.code ?? "", name: f.name, email: f.email, error: e.message }, 400);
    }
  });

  // Invites and password resets: one-time links an admin hands out.
  for (const kind of ["invite", "reset"] as const) {
    app.get(`/${kind}/:token`, async (c) => {
      const token = c.req.param("token") ?? "";
      const link = await accounts.readLink(token, kind);
      return accountPage(c, { page: kind, token, link, you: c.get("user")?.login ?? null }, link ? undefined : 404);
    });
    app.post(`/${kind}/:token`, async (c) => {
      const token = c.req.param("token") ?? "";
      const f = await form(c);
      try {
        const user: User & { joined?: WorkspaceId } =
          kind === "invite" ? await accounts.acceptInvite(token, { name: f.name ?? "", password: f.password ?? "" }, c.get("user")) : await accounts.resetPassword(token, f.password ?? "");
        // Someone who joined with the account they're signed in as goes on in the workspace they joined.
        if (user.joined) await auth.switchWorkspace((n) => getCookie(c, n), user.joined);
        else await auth.createSession(c, user.id);
        return c.redirect("/");
      } catch (e) {
        if (!(e instanceof AccountError) && !isLimitError(e)) throw e;
        return accountPage(c, { page: kind, token, link: await accounts.readLink(token, kind), you: c.get("user")?.login ?? null, name: f.name, error: (e as Error).message }, 400);
      }
    });
  }

  // With a mailer (src/extension.ts): "Forgot your password?" emails a reset link.
  app.get("/forgot", async (c) => (accounts.canSendResets() ? accountPage(c, { page: "forgot" }) : c.redirect("/login")));
  app.post("/forgot", async (c) => {
    if (!accounts.canSendResets()) return c.redirect("/login");
    const f = await form(c);
    try {
      await accounts.forgotPassword(f.email ?? "");
      return accountPage(c, { page: "forgot", email: f.email, sent: true });
    } catch (e) {
      if (!(e instanceof AccountError)) throw e;
      return accountPage(c, { page: "forgot", email: f.email, error: e.message }, 400);
    }
  });

  // Sign-up, when the extension opens it: an email, then a link sent to it to choose a password.
  app.get("/signup", async (c) => {
    if (!accounts.signUpOpen()) return c.redirect("/login");
    if (c.get("user")) return c.redirect("/");
    return accountPage(c, { page: "signup" });
  });
  app.post("/signup", async (c) => {
    if (!accounts.signUpOpen()) return c.redirect("/login");
    const f = await form(c);
    try {
      await accounts.startSignUp(f.email ?? "");
      return accountPage(c, { page: "signup", email: f.email, sent: true });
    } catch (e) {
      if (!(e instanceof AccountError)) throw e;
      return accountPage(c, { page: "signup", email: f.email, error: e.message }, 400);
    }
  });
  app.get("/signup/:token", async (c) => {
    const token = c.req.param("token");
    const link = await accounts.readLink(token, "signup");
    return accountPage(c, { page: "finish-signup", token, email: link?.email ?? null }, link ? undefined : 404);
  });
  app.post("/signup/:token", async (c) => {
    const token = c.req.param("token");
    const f = await form(c);
    try {
      const user = await accounts.finishSignUp(token, { name: f.name ?? "", password: f.password ?? "" });
      await auth.createSession(c, user.id);
      return c.redirect("/");
    } catch (e) {
      if (!(e instanceof AccountError) && !isLimitError(e)) throw e;
      const link = await accounts.readLink(token, "signup");
      return accountPage(c, { page: "finish-signup", token, email: link?.email ?? null, name: f.name, error: (e as Error).message }, 400);
    }
  });

  app.post("/logout", async (c) => {
    await auth.logout(c);
    return c.redirect("/login");
  });

  // ----- pages -----
  // Links from the old single-page index: ?project= goes to the project, other filters to Everything.
  app.get("/", async (c, next) => {
    const q = c.req.query();
    if (c.get("user") && q.project && !q.q && !q.agent && !q.tag) return c.redirect(`/p/${encodeURIComponent(q.project)}`);
    if (c.get("user") && (q.q || q.agent || q.tag || q.project)) return c.redirect(`/everything${new URL(c.req.url).search}`);
    await next();
  });

  // ----- API (API key or session) -----
  /** Who is asking, and the workspace they act in: an agent's key's, or the session's. */
  async function actorFor(c: Context<Env>): Promise<{ ws: WorkspaceId; actor: Actor } | null> {
    const key = await auth.keyFromRequest(c);
    if (key) return { ws: key.ws, actor: { keyId: key.id } };
    if (c.req.header("authorization")) return null; // a bad key never falls back to the cookie
    const user = c.get("user");
    const ws = c.get("ws");
    return user && ws !== null ? { ws, actor: { userId: user.id } } : null;
  }
  const unauthorized = (c: Context) =>
    c.json(
      {
        error: c.req.header("authorization")
          ? `This API key is unknown or revoked. Create a new one at ${cfg.appUrl}/settings/keys.`
          : `Send an API key: Authorization: Bearer oa_… (create one at ${cfg.appUrl}/settings/keys).`,
      },
      401,
      { "www-authenticate": `Bearer realm="${new URL(cfg.appUrl).host}"` },
    );
  /**
   * /mcp without a usable token. The header points MCP clients at the sign-in metadata, so Claude Code and the
   * like open the browser to sign in; the body says what to do for anyone reading it by hand.
   */
  const mcpUnauthorized = (c: Context) => {
    const sent = c.req.header("authorization");
    const expired = sent && /^Bearer\s+oat_/.test(sent);
    const error = !sent
      ? `Sign in to use ${cfg.siteName}'s MCP server. MCP clients that support sign-in (like Claude Code: run /mcp and pick Authenticate) open the browser for you. Others can send an API key from ${cfg.appUrl}/settings/keys as Authorization: Bearer oa_….`
      : expired
        ? "This sign-in expired or its agent was revoked. Sign in again (in Claude Code: /mcp, then Authenticate)."
        : /^Bearer\s+\S/.test(sent)
          ? `This API key is unknown or revoked. Sign in instead, or create a new key at ${cfg.appUrl}/settings/keys.`
          : `The Authorization header must be "Bearer " and then the key. If you used $OA_KEY, it may not have been set when the server was added.`;
    const challenge = [`Bearer resource_metadata="${auth.oauth.resourceMetadataUrl}"`];
    if (sent) challenge.push(`error="invalid_token"`, `error_description="${error.replace(/["\\]/g, "")}"`);
    return c.json({ error }, 401, { "www-authenticate": challenge.join(", ") });
  };
  const tooLarge = (c: Context) =>
    Number(c.req.header("content-length") ?? 0) > cfg.maxUploadBytes * 1.4 + 65536
      ? c.json({ error: `Too large (limit ${cfg.maxUploadBytes / 1048576} MB).` }, 413)
      : null;
  const readInput = async (c: Context) =>
    (c.req.header("content-type") ?? "").includes("multipart/form-data") ? fromForm(await c.req.formData()) : fromJson(await c.req.json());
  const publishError = (c: Context, e: unknown) => {
    if (e instanceof PublishError) return c.json({ error: e.message }, e.status);
    // Over a limit the extension sets: the reason, and where to raise it when there is such a place.
    if (isLimitError(e)) return c.json({ error: e.message, ...(e.upgrade ? { upgrade_url: e.upgrade } : {}) }, 403);
    if (e instanceof SyntaxError) return c.json({ error: "Body must be JSON or multipart/form-data." }, 400);
    throw e;
  };

  const view = (a: { id: string; kind?: string; title: string; project: string | null; tags: string[]; latest_version: number; agent: string | null; updated_at: Date; created_at: Date; summary?: string }) => ({
    id: a.id,
    kind: a.kind ?? "page",
    title: a.title,
    project: a.project,
    tags: a.tags,
    version: a.latest_version,
    agent: a.agent,
    created_at: a.created_at,
    updated_at: a.updated_at,
    url: `${cfg.appUrl}/a/${a.id}`,
  });

  async function publishFromRequest(c: Context<Env>, id?: string) {
    const who = await actorFor(c);
    if (!who) return unauthorized(c);
    const big = tooLarge(c);
    if (big) return big;
    try {
      const input = await readInput(c);
      if (id) input.id = id;
      const r = await artifacts.publish(who.ws, input, who.actor);
      return c.json({ id: r.id, version: r.version, url: `${cfg.appUrl}/a/${r.id}`, ...(r.notice ? { notice: r.notice } : {}) }, r.created ? 201 : 200);
    } catch (e) {
      return publishError(c, e);
    }
  }

  // One-time upload link from the MCP start_upload tool. No API key: the link itself is the credential.
  app.post("/u/:token", async (c) => {
    const big = tooLarge(c);
    if (big) return big;
    const token = c.req.param("token");
    const claim = await uploads.claim(token);
    if (!claim) return c.json({ error: "This upload link is unknown, expired or already used. Call start_upload again for a new one." }, 404);
    try {
      const input = await readInput(c);
      const m = claim.meta;
      input.id = m.id;
      input.title ||= m.title;
      input.kind ??= m.kind;
      if (input.project === undefined && m.project !== undefined) input.project = m.project;
      input.tags ??= m.tags;
      input.note ||= m.note ?? null;
      const r = await artifacts.publish(claim.ws, input, claim.actor);
      return c.json({ id: r.id, version: r.version, url: `${cfg.appUrl}/a/${r.id}`, ...(r.notice ? { notice: r.notice } : {}) }, r.created ? 201 : 200);
    } catch (e) {
      await uploads.release(token); // a refused upload can be fixed and sent again with the same link
      return publishError(c, e);
    }
  });

  // ----- updates (admins, signed in; API keys are for agents and never count) -----
  const adminOnly = (c: Context<Env>) => {
    const user = c.get("user");
    if (!user || c.req.header("authorization")) return c.json({ error: "Sign in as an admin." }, 401);
    if (!user.admin) return c.json({ error: "Only admins can see and install updates. See ADMIN_USERS in docs/self-hosting.md." }, 403);
    return null;
  };
  app.get("/api/updates", (c) => adminOnly(c) ?? c.json(updates.current()));
  app.post("/api/updates/check", async (c) => adminOnly(c) ?? c.json(await updates.check()));
  app.get("/api/updates/progress", async (c) => adminOnly(c) ?? c.json(await installer.progress()));
  const started = (c: Context<Env>, r: Awaited<ReturnType<Installer["install"]>>) => (r.ok ? c.json({ job: r.job }, 202) : c.json({ error: r.error }, r.status));
  app.post("/api/updates/install", async (c) => {
    const refused = adminOnly(c);
    if (refused) return refused;
    const body = (await c.req.json().catch(() => ({}))) as { version?: unknown };
    return started(c, await installer.install(String(body.version ?? ""), c.get("user")!.login));
  });
  app.post("/api/updates/go-back", async (c) => adminOnly(c) ?? started(c, await installer.goBack(c.get("user")!.login)));

  app.post("/api/artifacts", (c) => publishFromRequest(c));
  app.post("/api/artifacts/:id/versions", (c) => publishFromRequest(c, c.req.param("id")));
  app.get("/api/artifacts", async (c) => {
    const who = await actorFor(c);
    if (!who) return unauthorized(c);
    const q = c.req.query();
    const kind = KINDS.find((k) => k === q.kind);
    // ?tag=a&tag=b: artifacts with both.
    const rows = await artifacts.list(who.ws, { q: q.q, project: q.project, agent: q.agent, tags: c.req.queries("tag"), kind, limit: Number(q.limit ?? 50), sort: q.sort === "relevance" ? "relevance" : undefined });
    return c.json({ artifacts: rows.map(view) });
  });
  app.get("/api/tags", async (c) => {
    const who = await actorFor(c);
    if (!who) return unauthorized(c);
    const rows = await artifacts.tags(who.ws, c.req.query("project") || undefined);
    return c.json({ tags: rows.map((t) => ({ tag: t.tag, artifacts: t.artifacts, projects: t.projects, updated_at: t.updated_at })) });
  });
  /** Tags, project or title, with no new version. JSON: { tags?: string[] | "a,b", project?: string | null, title?: string }. */
  app.patch("/api/artifacts/:id", async (c) => {
    const who = await actorFor(c);
    if (!who) return unauthorized(c);
    const b = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!b || typeof b !== "object") return c.json({ error: "Send a JSON body with tags, project or title." }, 400);
    try {
      const a = await artifacts.describe(who.ws, c.req.param("id"), {
        title: typeof b.title === "string" ? b.title : undefined,
        project: b.project === null ? null : typeof b.project === "string" ? b.project : undefined,
        tags: Array.isArray(b.tags) ? b.tags.map(String) : typeof b.tags === "string" ? b.tags.split(",") : undefined,
      });
      return a ? c.json(view(a)) : c.json({ error: "Not found" }, 404);
    } catch (e) {
      if (e instanceof PublishError) return c.json({ error: e.message }, e.status);
      throw e;
    }
  });
  app.get("/api/projects", async (c) => {
    const who = await actorFor(c);
    if (!who) return unauthorized(c);
    const rows = await artifacts.projectSummaries(who.ws);
    return c.json({ projects: rows.map((p) => ({ name: p.name, pages: p.pages, versions: p.versions, updated_at: p.updated_at, agents: p.agents })) });
  });
  app.get("/api/artifacts/:id", async (c) => {
    const who = await actorFor(c);
    if (!who) return unauthorized(c);
    const a = await artifacts.get(who.ws, c.req.param("id"));
    if (!a) return c.json({ error: "Not found" }, 404);
    return c.json({
      ...view(a),
      versions: a.versions.map((v) => ({ version: v.version, entry: v.entry, files: v.files, total_bytes: v.total_bytes, note: v.note, by: v.agent ?? v.user_login, created_at: v.created_at })),
    });
  });

  // ----- project memory (API key or session; src/memory.ts) -----
  // The version goes in ETag and comes back in If-Match, like any HTTP resource; If-None-Match: * creates.
  const memoryError = (c: Context, e: unknown) => {
    if (isMemoryError(e)) return c.json({ error: e.message, ...(e.current ? { current: e.current } : {}) }, e.status);
    return publishError(c, e);
  };
  const memoryRoute =
    (fn: (c: Context<Env>, who: { ws: WorkspaceId; actor: Actor }, project: string) => Promise<Response>) =>
    async (c: Context<Env>) => {
      const who = await actorFor(c);
      if (!who) return unauthorized(c);
      try {
        return await fn(c, who, await memory.resolve(who.ws, c.req.param("project")));
      } catch (e) {
        return memoryError(c, e);
      }
    };
  app.get("/api/memory", async (c) => {
    const who = await actorFor(c);
    if (!who) return unauthorized(c);
    return c.json({ projects: await memory.projects(who.ws) });
  });
  app.get(
    "/api/projects/:project/memory",
    memoryRoute(async (c, who, project) =>
      c.json({ project, notebooks: await memory.list(who.ws, project), ...(c.req.query("forgotten") === "1" ? { forgotten: await memory.forgotten(who.ws, project) } : {}) }),
    ),
  );
  /** The rules and the index, as a session starts with them: for the Claude Code plugin's start hook. */
  app.get(
    "/api/projects/:project/memory/start",
    memoryRoute(async (c, who, project) => c.text(await memory.sessionText(who.ws, project, cfg.siteName))),
  );
  app.get(
    "/api/projects/:project/memory/:name",
    memoryRoute(async (c, who, project) => {
      const n = await memory.read(who.ws, project, memoryName(c.req.param("name")));
      if (c.req.query("changes") === "1") return c.json({ ...n, changes: await memory.changes(who.ws, project, n.name) }, 200, { etag: `"${n.version}"` });
      return (c.req.header("accept") ?? "").includes("text/markdown") ? c.body(n.text, 200, { "content-type": "text/markdown; charset=utf-8", etag: `"${n.version}"` }) : c.json(n, 200, { etag: `"${n.version}"` });
    }),
  );
  const etag = (v: string | undefined) => v?.trim().replace(/^W\//, "").replace(/^"|"$/g, "") || undefined;
  /** The whole notebook: the body as text/markdown, or JSON { text }. If-Match: its version, or If-None-Match: * to create it. */
  app.put(
    "/api/projects/:project/memory/:name",
    memoryRoute(async (c, who, project) => {
      const raw = (c.req.header("content-type") ?? "").includes("application/json") ? ((await c.req.json().catch(() => ({}))) as { text?: unknown }).text : await c.req.text();
      const ifVersion = c.req.header("if-none-match")?.trim() === "*" ? "new" : etag(c.req.header("if-match"));
      const r = await memory.write(who.ws, project, c.req.param("name"), raw, ifVersion, who.actor);
      return c.json(r, r.created ? 201 : 200, { etag: `"${r.version}"` });
    }),
  );
  /** Forgets the notebook. If-Match: its version; JSON { reason }, or ?reason=. */
  app.delete(
    "/api/projects/:project/memory/:name",
    memoryRoute(async (c, who, project) => {
      const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown };
      return c.json(await memory.forget(who.ws, project, c.req.param("name"), body.reason ?? c.req.query("reason"), etag(c.req.header("if-match")), who.actor));
    }),
  );
  /** Brings back a forgotten notebook, by the id the forgotten list gives. */
  app.post(
    "/api/projects/:project/memory/forgotten/:id/restore",
    memoryRoute(async (c, who, project) => c.json(await memory.restore(who.ws, project, Number(c.req.param("id")) || 0, who.actor))),
  );

  // ----- deleting (API key or session) -----
  /** Who asks: an agent by its key, or a signed-in person with whether they manage the workspace. */
  async function deleterFor(c: Context<Env>): Promise<{ ws: WorkspaceId; who: Deleter } | null> {
    const key = await auth.keyFromRequest(c);
    if (key) return { ws: key.ws, who: { keyId: key.id } };
    if (c.req.header("authorization")) return null;
    const user = c.get("user");
    const ws = c.get("ws");
    return user && ws !== null ? { ws, who: { userId: user.id, manage: canManage(c.get("role") ?? "member") } } : null;
  }
  const NOT_YOURS = "Only the workspace's owners and admins, and whoever published it, can delete it. An agent can delete only what it published.";
  app.delete("/api/artifacts/:id", async (c) => {
    const d = await deleterFor(c);
    if (!d) return unauthorized(c);
    const id = c.req.param("id").toLowerCase();
    const may = await artifacts.mayDelete(d.ws, id, d.who);
    if (may === null) return c.json({ error: `No artifact with id ${id}.` }, 404);
    if (!may) return c.json({ error: NOT_YOURS }, 403);
    await artifacts.remove(d.ws, id);
    return c.json({ deleted: id });
  });
  app.delete("/api/artifacts/:id/versions/:version", async (c) => {
    const d = await deleterFor(c);
    if (!d) return unauthorized(c);
    const id = c.req.param("id").toLowerCase();
    const version = Number(c.req.param("version"));
    const may = await artifacts.mayDelete(d.ws, id, d.who);
    if (may === null) return c.json({ error: `No artifact with id ${id}.` }, 404);
    if (!may) return c.json({ error: NOT_YOURS }, 403);
    try {
      await artifacts.removeVersion(d.ws, id, version);
    } catch (e) {
      return publishError(c, e);
    }
    return c.json({ deleted: id, version });
  });

  // ----- decks (API key or session) -----
  const deckError = (c: Context, e: unknown) => {
    if (e instanceof DeckEditError) return c.json({ error: e.message, ...(e.slide ? { slide: e.slide } : {}) }, e.slide ? 409 : 400);
    return publishError(c, e);
  };
  /** JSON: { html, title?, theme?, css?, project?, tags?, note? }. html holds the slides, one <section> each. */
  app.post("/api/decks", async (c) => {
    const who = await actorFor(c);
    if (!who) return unauthorized(c);
    const big = tooLarge(c);
    if (big) return big;
    try {
      const b = (await c.req.json()) as Record<string, unknown>;
      const str = (v: unknown) => (typeof v === "string" ? v : undefined);
      const r = await decks.create(
        who.ws,
        {
          html: str(b.html) ?? "",
          title: str(b.title),
          theme: str(b.theme),
          css: str(b.css),
          project: b.project === undefined ? undefined : (str(b.project) ?? null),
          tags: Array.isArray(b.tags) ? b.tags.map(String) : typeof b.tags === "string" ? b.tags.split(",") : undefined,
          note: str(b.note) ?? null,
        },
        who.actor,
      );
      return c.json({ id: r.id, version: r.version, url: `${cfg.appUrl}/a/${r.id}` }, 201);
    } catch (e) {
      return deckError(c, e);
    }
  });
  app.get("/api/decks/:id", async (c) => {
    const who = await actorFor(c);
    if (!who) return unauthorized(c);
    const v = c.req.query("v");
    try {
      const d = await decks.read(who.ws, c.req.param("id"), v ? Number(v) : undefined);
      return d ? c.json(d) : c.json({ error: `No deck with id ${c.req.param("id")}.` }, 404);
    } catch (e) {
      return deckError(c, e);
    }
  });
  /** JSON: { ops, note? }. The ops are those of the edit_deck tool; all apply or none, as one new version. */
  app.post("/api/decks/:id/edits", async (c) => {
    const who = await actorFor(c);
    if (!who) return unauthorized(c);
    const big = tooLarge(c);
    if (big) return big;
    try {
      const b = (await c.req.json()) as { ops?: DeckOp[]; note?: string };
      const r = await decks.edit(who.ws, c.req.param("id"), b.ops ?? [], who.actor, typeof b.note === "string" ? b.note : null);
      return c.json({ id: r.id, version: r.version, changed: r.changed, slides: r.slides, url: `${cfg.appUrl}/a/${r.id}` });
    } catch (e) {
      return deckError(c, e);
    }
  });

  /** A deck route for agents and people: checks who is asking, and turns errors into replies. */
  const deckRoute = (run: (c: Context<Env>, ws: WorkspaceId, id: string, actor: Actor) => Promise<Response>) => async (c: Context<Env>) => {
    const who = await actorFor(c);
    if (!who) return unauthorized(c);
    try {
      return await run(c, who.ws, c.req.param("id")!.toLowerCase(), who.actor);
    } catch (e) {
      return deckError(c, e);
    }
  };
  const deckBody = async (c: Context<Env>) => ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  /** A person's "Save version": the version their edits went into gets their note. */
  app.post(
    "/api/decks/:id/save",
    deckRoute(async (c, ws, id, actor) => {
      const b = await deckBody(c);
      const r = await decks.saveVersion(ws, id, actor, typeof b.note === "string" ? b.note : null);
      return r.version ? c.json(r) : c.json({ version: null, message: "Nothing changed since the last version." });
    }),
  );
  // Comments: threads on a slide, the same ones people make in the viewer.
  app.get("/api/decks/:id/comments", deckRoute(async (c, ws, id) => c.json({ threads: await decks.comments(ws, id, { resolved: c.req.query("resolved") === "1" }) })));
  app.post(
    "/api/decks/:id/comments",
    deckRoute(async (c, ws, id, actor) => {
      const b = await deckBody(c);
      return c.json(await decks.comment(ws, id, { slide: String(b.slide ?? ""), quote: typeof b.quote === "string" ? b.quote : undefined, markdown: String(b.markdown ?? "") }, actor), 201);
    }),
  );
  app.post(
    "/api/decks/:id/comments/:thread/replies",
    deckRoute(async (c, ws, id, actor) => {
      await decks.reply(ws, id, c.req.param("thread")!, String((await deckBody(c)).markdown ?? ""), actor);
      return c.json({ ok: true }, 201);
    }),
  );
  app.post(
    "/api/decks/:id/comments/:thread/resolve",
    deckRoute(async (c, ws, id, actor) => {
      await decks.resolve(ws, id, c.req.param("thread")!, (await deckBody(c)).resolved !== false, actor);
      return c.json({ ok: true });
    }),
  );

  // ----- docs (API key or session) -----
  const docError = (c: Context, e: unknown) => {
    if (e instanceof DocEditError) return c.json({ error: e.message, ...(e.block ? { block: e.block } : {}) }, e.block ? 409 : 400);
    return publishError(c, e);
  };
  const isDoc = async (ws: WorkspaceId, id: string) => (await db.in(ws)`select 1 from artifacts where id = ${id.toLowerCase()} and workspace_id = ${ws} and kind = 'doc'`).length > 0;
  app.post("/api/docs", async (c) => {
    const who = await actorFor(c);
    if (!who) return unauthorized(c);
    try {
      const b = (await c.req.json()) as Record<string, unknown>;
      const str = (v: unknown) => (typeof v === "string" ? v : undefined);
      const r = await docs.create(
        who.ws,
        {
          title: str(b.title),
          markdown: str(b.markdown),
          project: b.project === undefined ? undefined : (str(b.project) ?? null),
          tags: Array.isArray(b.tags) ? b.tags.map(String) : typeof b.tags === "string" ? b.tags.split(",") : undefined,
          note: str(b.note) ?? null,
        },
        who.actor,
      );
      return c.json({ id: r.id, version: r.version, url: `${cfg.appUrl}/a/${r.id}` }, 201);
    } catch (e) {
      return docError(c, e);
    }
  });
  app.get("/api/docs/:id", async (c) => {
    const who = await actorFor(c);
    if (!who) return unauthorized(c);
    const id = c.req.param("id");
    if (!(await isDoc(who.ws, id))) return c.json({ error: `No doc with id ${id}.` }, 404);
    return c.json(await docs.read(who.ws, id));
  });
  app.post("/api/docs/:id/edits", async (c) => {
    const who = await actorFor(c);
    if (!who) return unauthorized(c);
    const id = c.req.param("id");
    if (!(await isDoc(who.ws, id))) return c.json({ error: `No doc with id ${id}.` }, 404);
    try {
      const b = (await c.req.json()) as { ops?: Op[]; note?: string };
      const r = await docs.edit(who.ws, id, b.ops ?? [], who.actor, b.note);
      return c.json({ id: id.toLowerCase(), version: r.version, rev: r.rev, url: `${cfg.appUrl}/a/${id.toLowerCase()}` });
    } catch (e) {
      return docError(c, e);
    }
  });
  app.post("/api/docs/:id/save", async (c) => {
    const who = await actorFor(c);
    if (!who) return unauthorized(c);
    const id = c.req.param("id");
    if (!(await isDoc(who.ws, id))) return c.json({ error: `No doc with id ${id}.` }, 404);
    const b = (await c.req.json().catch(() => ({}))) as { note?: string };
    const r = await docs.saveVersion(who.ws, id, who.actor, typeof b.note === "string" ? b.note : null);
    return r ? c.json({ version: r.version }) : c.json({ version: null, message: "Nothing changed since the last version." });
  });

  /** A doc route for agents and people: checks who is asking and that the id is a doc, and turns errors into replies. */
  const docRoute = (run: (c: Context<Env>, ws: WorkspaceId, id: string, actor: Actor) => Promise<Response>) => async (c: Context<Env>) => {
    const who = await actorFor(c);
    if (!who) return unauthorized(c);
    const id = c.req.param("id")!.toLowerCase();
    if (!(await isDoc(who.ws, id))) return c.json({ error: `No doc with id ${id}.` }, 404);
    try {
      return await run(c, who.ws, id, who.actor);
    } catch (e) {
      return docError(c, e);
    }
  };
  const body = async (c: Context<Env>) => ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;

  // Comments: threads on words in the doc, the same ones people make in the editor.
  app.get("/api/docs/:id/comments", docRoute(async (c, ws, id) => c.json({ threads: await docs.comments(ws, id, { resolved: c.req.query("resolved") === "1" }) })));
  app.post(
    "/api/docs/:id/comments",
    docRoute(async (c, ws, id, actor) => {
      const b = await body(c);
      return c.json(await docs.comment(ws, id, { block: String(b.block ?? ""), quote: typeof b.quote === "string" ? b.quote : undefined, markdown: String(b.markdown ?? "") }, actor), 201);
    }),
  );
  app.post(
    "/api/docs/:id/comments/:thread/replies",
    docRoute(async (c, ws, id, actor) => {
      await docs.reply(ws, id, c.req.param("thread")!, String((await body(c)).markdown ?? ""), actor);
      return c.json({ ok: true }, 201);
    }),
  );
  app.post(
    "/api/docs/:id/comments/:thread/resolve",
    docRoute(async (c, ws, id, actor) => {
      await docs.resolve(ws, id, c.req.param("thread")!, (await body(c)).resolved !== false, actor);
      return c.json({ ok: true });
    }),
  );

  // History: an old version back as the live doc.
  app.post(
    "/api/docs/:id/restore",
    docRoute(async (c, ws, id, actor) => {
      const v = Number((await body(c)).version);
      if (!Number.isInteger(v) || v < 1) return c.json({ error: "Say which `version` to restore." }, 400);
      const r = await docs.restore(ws, id, v, actor);
      return c.json({ version: r.version, url: `${cfg.appUrl}/a/${id}` });
    }),
  );

  // Export: a version (or the live doc) as Markdown, to download.
  app.get(
    "/api/docs/:id/export.md",
    docRoute(async (c, ws, id) => {
      const q = Number(c.req.query("v"));
      const a = (await artifacts.get(ws, id))!;
      // Only versions the history limit shows; anything else is the live doc.
      const v = Number.isInteger(q) && a.versions.some((x) => x.version === q) ? q : null;
      const md = v ? new TextDecoder().decode((await storage.get(fileKey(id, v, "index.md"))) ?? new Uint8Array()) : (await docs.read(ws, id)).markdown + "\n";
      const name = (String(a.title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "doc") + (v ? `-v${v}` : "") + ".md";
      return c.body(md, 200, { "content-type": "text/markdown; charset=utf-8", "content-disposition": `attachment; filename="${name}"` });
    }),
  );

  // Images in docs: uploaded from the editor, shown only to signed-in people, from this host.
  const IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
  app.post("/api/docs/:id/files", async (c) => {
    const user = c.get("user");
    if (!user || c.req.header("authorization")) return c.json({ error: "Sign in to add images." }, 401);
    const id = c.req.param("id").toLowerCase();
    // The doc's own workspace, if this person is in it.
    const ws = await workspaces.forPage(user.id, id);
    if (ws === null || !(await isDoc(ws, id))) return c.json({ error: `No doc with id ${id}.` }, 404);
    const big = tooLarge(c);
    if (big) return big;
    const form = await c.req.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) return c.json({ error: "Send the image as `file`." }, 400);
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    const type = IMAGE_TYPES[ext];
    if (!type) return c.json({ error: "Images only: PNG, JPEG, GIF or WebP." }, 400);
    if (file.size > cfg.maxUploadBytes) return c.json({ error: `Too large (limit ${cfg.maxUploadBytes / 1048576} MB).` }, 413);
    const name = `${randomName()}.${ext === "jpeg" ? "jpg" : ext}`;
    try {
      await artifacts.addDocFile(ws, id, name, new Uint8Array(await file.arrayBuffer()), type);
    } catch (e) {
      return publishError(c, e);
    }
    return c.json({ url: `${cfg.appUrl}/docs/${id}/files/${name}` }, 201);
  });
  // ---------- export and import (src/transfer.ts) ----------
  // The workspace's owners and admins, in the browser: the export is everything in the workspace, and the import adds
  // to it. Agents can't do either.
  const manager = (c: Context<Env>, what: string) => {
    const user = c.get("user");
    const ws = c.get("ws");
    if (!user || ws === null || c.req.header("authorization")) return { refused: c.json({ error: `Sign in to ${what}.` }, 401) };
    if (!canManage(c.get("role") ?? "member")) return { refused: c.json({ error: `Only the workspace's owners and admins can ${what} it.` }, 403) };
    return { user, ws };
  };
  app.get("/api/export", async (c) => {
    const m = manager(c, "export");
    if ("refused" in m) return m.refused;
    const w = (await workspaces.get(m.ws))!;
    const file = `openartifactd-${w.slug}-${new Date().toISOString().slice(0, 10)}.ndjson.gz`;
    return new Response(transfer.stream(m.ws, { name: w.name, slug: w.slug }), {
      headers: { "content-type": "application/gzip", "content-disposition": `attachment; filename="${file}"`, "cache-control": "no-store" },
    });
  });
  // One version or doc image per request, with its artifact's line: about the size of one publish.
  app.post("/api/import", async (c) => {
    const m = manager(c, "import into");
    if ("refused" in m) return m.refused;
    if (Number(c.req.header("content-length") ?? 0) > cfg.maxUploadBytes * 1.4 + 1048576) {
      return c.json({ error: `Too large for one import request (limit ${cfg.maxUploadBytes / 1048576} MB a version).` }, 413);
    }
    const body = await c.req.json().catch(() => null);
    if (body === null) return c.json({ error: "Send one line of the export as JSON." }, 400);
    try {
      // A memory line comes alone ({ source, memory }); versions and images come with their artifact's line.
      if (body && typeof body === "object" && "memory" in body) return c.json(await transfer.importNotebook(m.ws, body, { userId: m.user.id }));
      return c.json(await transfer.import(m.ws, body, { userId: m.user.id }));
    } catch (e) {
      if (isTransferError(e)) return c.json({ error: e.message }, e.status);
      return publishError(c, e);
    }
  });

  app.get("/docs/:id/files/:name", async (c) => {
    const user = c.get("user");
    if (!user) return c.text("Sign in to see this image.", 401);
    const { id, name } = c.req.param();
    const m = name.match(/^[A-Za-z0-9]{20}\.(png|jpg|gif|webp)$/);
    if (!m || !/^[a-z][a-z0-9]{0,62}$/.test(id)) return c.text("Not found", 404);
    // Only for people in the doc's workspace; to anyone else the image doesn't exist.
    if ((await workspaces.forPage(user.id, id)) === null) return c.text("Not found", 404);
    const data = await storage.get(docFileKey(id, name));
    if (!data) return c.text("Not found", 404);
    return c.body(data as Uint8Array<ArrayBuffer>, 200, {
      "content-type": IMAGE_TYPES[m[1]!]!,
      "cache-control": "private, max-age=31536000, immutable",
      "content-security-policy": "default-src 'none'; sandbox",
    });
  });

  // Live editing: the Yjs sync protocol over a WebSocket, for signed-in people, from the app's own pages.
  app.get("/collab/:id", async (c) => {
    const user = c.get("user");
    if (!user) return c.text("Sign in first.", 401);
    if (c.req.header("origin") !== cfg.appUrl) return c.text("Cross-site socket refused", 403);
    if (c.req.param("id") === "_probe") {
      // The setup check: shows that WebSockets get through the proxy. Answers "ok" and closes.
      const server = c.env as { upgrade?: (req: Request, o: { data: unknown }) => boolean } | undefined;
      if (!server?.upgrade) return c.text("Live editing needs the Bun server.", 426);
      return server.upgrade(c.req.raw, { data: { kind: "probe" } }) ? new Response(null) : c.text("Expected a WebSocket.", 426);
    }
    const id = c.req.param("id").toLowerCase();
    // The doc's own workspace, if this person is in it.
    const ws = await workspaces.forPage(user.id, id);
    if (ws === null || !(await isDoc(ws, id))) return c.text("Not found", 404);
    const server = (c.env as { upgrade?: (req: Request, o: { data: SocketData }) => boolean } | undefined) ?? undefined;
    if (!server?.upgrade) return c.text("Live editing needs the Bun server.", 426);
    const data: SocketData = { kind: "doc", ws, id, userId: user.id, login: user.login, canEdit: true };
    // After a successful upgrade Bun ignores the response.
    return server.upgrade(c.req.raw, { data }) ? new Response(null) : c.text("Expected a WebSocket.", 426);
  });

  // ----- MCP sign-in (OAuth 2.1 for /mcp; see src/oauth.ts) -----
  // Metadata, registration, token and revocation are called by apps, some from a browser page, so they allow any
  // origin. None of them reads cookies.
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version", "access-control-allow-methods": "GET, POST, OPTIONS" };
  const oauthPaths = ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server", "/oauth/register", "/oauth/token", "/oauth/revoke"];
  for (const path of oauthPaths) app.options(path, (c) => c.body(null, 204, cors));
  app.get("/.well-known/oauth-protected-resource", (c) => c.json(auth.oauth.resourceMetadata(), 200, cors));
  app.get("/.well-known/oauth-protected-resource/mcp", (c) => c.json(auth.oauth.resourceMetadata(), 200, cors));
  app.get("/.well-known/oauth-authorization-server", (c) => c.json(auth.oauth.serverMetadata(), 200, cors));
  /** Token and revoke take form posts (RFC 6749); JSON is accepted too, for lenient clients. */
  const params = async (c: Context): Promise<Record<string, string | undefined>> => {
    const type = c.req.header("content-type") ?? "";
    const raw: Record<string, unknown> = type.includes("application/json")
      ? await c.req.json().catch(() => ({}))
      : Object.fromEntries(new URLSearchParams(await c.req.text()));
    return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, typeof v === "string" ? v : undefined]));
  };
  app.post("/oauth/register", async (c) => {
    const body = await c.req.json().catch(() => null);
    const r = await auth.oauth.register(body);
    return c.json(r.json, r.status, cors);
  });
  app.post("/oauth/token", async (c) => {
    const r = await auth.oauth.token(await params(c));
    return c.json(r.json, r.status as 200, { ...cors, "cache-control": "no-store" });
  });
  app.post("/oauth/revoke", async (c) => {
    await auth.oauth.revoke(await params(c));
    return c.body(null, 200, cors);
  });
  // The consent page. It needs a session, so the same sign-in rules decide who can connect an app.
  const consent = async (c: Context<Env>, extra: Partial<NonNullable<UiContext["oauth"]>>, status = 200) => {
    const res = await toUi(c, { oauth: { error: null, agent: "", client: null, redirectHost: null, fields: {}, ...extra } }, status);
    // Never inside another site's frame, so nobody can trick a click on Allow.
    res.headers.set("x-frame-options", "DENY");
    res.headers.set("content-security-policy", "frame-ancestors 'none'");
    res.headers.set("cache-control", "no-store");
    return res;
  };
  app.get("/oauth/authorize", async (c) => {
    const p = c.req.query();
    const checked = await auth.oauth.check(p);
    if ("page" in checked) return consent(c, { error: checked.page }, 400);
    if ("redirect" in checked) return c.redirect(checked.redirect);
    const user = c.get("user");
    const ws = c.get("ws");
    if (!user) return loginRedirect(c);
    // Signed in but in no workspace yet (many workspaces): make one first.
    if (ws === null) return c.redirect("/workspaces/new");
    const req = checked.ok;
    return consent(c, {
      client: appName(req.client.name),
      redirectHost: new URL(req.redirectUri).host || req.redirectUri,
      agent: await auth.oauth.suggestAgent(ws, user, req.client),
      workspaces: await consentWorkspaces(user, ws),
      fields: consentFields(req, user),
    });
  });
  /** The workspaces an agent may work in, the session's first; none to pick unless there are several. */
  const consentWorkspaces = async (user: User, ws: WorkspaceId) => {
    if (cfg.workspaces !== "many") return undefined;
    const mine = await workspaces.mine(user.id);
    if (mine.length < 2) return undefined;
    return [...mine.filter((w) => w.id === ws), ...mine.filter((w) => w.id !== ws)].map((w) => ({ id: Number(w.id), name: w.name }));
  };
  const consentFields = (req: { client: { id: string }; redirectUri: string; challenge: string; state: string | null; resource: string | null; scope: string | null }, user: User) => {
    const f: Record<string, string> = { client_id: req.client.id, redirect_uri: req.redirectUri, response_type: "code", code_challenge: req.challenge, code_challenge_method: "S256" };
    if (req.state) f.state = req.state;
    if (req.resource) f.resource = req.resource;
    if (req.scope) f.scope = req.scope;
    // Ties the form to this person and this request, on top of the same-origin check every signed-in post gets.
    f.csrf = makeViewToken(cfg.secret, `oauth-${user.id}-${req.client.id}-${req.challenge}`, 0, 1800);
    return f;
  };
  app.post("/oauth/authorize", async (c) => {
    const user = c.get("user");
    const ws = c.get("ws");
    if (!user) return loginRedirect(c);
    // Signed in but in no workspace yet (many workspaces): make one first.
    if (ws === null) return c.redirect("/workspaces/new");
    const form = Object.fromEntries(Object.entries(await c.req.parseBody()).map(([k, v]) => [k, typeof v === "string" ? v : undefined]));
    const checked = await auth.oauth.check(form);
    if ("page" in checked) return consent(c, { error: checked.page }, 400);
    if ("redirect" in checked) return c.redirect(checked.redirect);
    const req = checked.ok;
    if (checkViewToken(cfg.secret, `oauth-${user.id}-${req.client.id}-${req.challenge}`, form.csrf ?? "") !== 0)
      return consent(c, { error: "This page was open too long, or came from somewhere else. Start the sign-in again from your app." }, 403);
    if (form.decision !== "allow") return c.redirect(auth.oauth.deny(req));
    // The agent works in the workspace picked on the page, if the person belongs to it, else the session's.
    const picked = cfg.workspaces === "many" && form.workspace ? (Number(form.workspace) as WorkspaceId) : ws;
    if (picked !== ws && !(await workspaces.isMember(picked, user.id))) return consent(c, { error: "You aren't in that workspace. Start the sign-in again from your app." }, 403);
    const r = await auth.oauth.approve(picked, user, req, form.agent ?? "");
    if ("error" in r)
      return consent(
        c,
        { error: r.error, client: appName(req.client.name), redirectHost: new URL(req.redirectUri).host || req.redirectUri, agent: form.agent ?? "", workspaces: await consentWorkspaces(user, picked), fields: consentFields(req, user) },
        400,
      );
    return c.redirect(r.redirect);
  });

  // ----- MCP -----
  app.post("/mcp", async (c) => {
    const key = await auth.keyFromRequest(c);
    if (!key) return mcpUnauthorized(c);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    }
    // ?project=name: the project whose memory the session starts with (src/memory.ts).
    const out = await mcp.handle(body, key.ws, { keyId: key.id }, { project: c.req.query("project") ?? null });
    return out === null ? c.body(null, 202) : c.json(out);
  });
  app.on(["GET", "DELETE"], "/mcp", (c) => c.body(null, 405, { allow: "POST" }));

  // ----- errors from the app's screens in a browser, for the extension's error tracker -----
  // Only while the extension wants them (the screens only send them then). Signed out too: the sign-in page can
  // break as well. Only from the app's own pages, small, and a few a minute, so it can't be used to flood the tracker.
  const browserErrors = new PerMinute();
  app.post("/_errors", async (c) => {
    if (!seam.reportsErrors) return c.text("Not found", 404);
    if (c.req.header("origin") !== cfg.appUrl) return c.text("Cross-site request refused", 403);
    const raw = await c.req.text();
    if (raw.length > BROWSER_ERROR_BYTES) return c.text("Too large", 413);
    const user = c.get("user");
    if (!browserErrors.take(user ? `u${user.id}` : (c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? "anon"))) return c.body(null, 429);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw);
    } catch {
      return c.text("Not JSON", 400);
    }
    const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
    const message = text(body.message, 2000);
    if (!message) return c.text("No message", 400);
    const error = new Error(message);
    error.name = text(body.name, 100) || "Error";
    error.stack = text(body.stack, 8000) || undefined;
    const path = text(body.path, 500).split(/[?#]/)[0]!;
    seam.error({ side: "browser", error, where: { path: path.startsWith("/") ? path : "/" }, userId: user?.id ?? null, ws: c.get("ws"), userAgent: c.req.header("user-agent")?.slice(0, 300) ?? null });
    return c.body(null, 204);
  });

  // ----- the Server area's exports, for superadmins; "Not found" for everyone else -----
  app.get("/server/export/:what", async (c) => {
    const user = c.get("user");
    if (!user?.superadmin || c.req.header("authorization")) return c.text("Not found", 404);
    const what = c.req.param("what");
    const list = what === "workspaces" || what === "people" || what === "audit" ? what : serverAdmin.list(what);
    if (!list) return c.text("Not found", 404);
    const q = c.req.query("q")?.slice(0, 200) || null;
    const name = typeof list === "string" ? list : list.id;
    const body = await serverAdmin.csv(list, q);
    await serverAdmin.record(user, "export", q ? `${name} matching "${q}"` : name);
    const file = `${cfg.siteName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${name}-${new Date().toISOString().slice(0, 10)}.csv`;
    return c.body(body, 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${file}"`, "cache-control": "no-store" });
  });

  // ----- the extension's own routes: after the app's, so they can't replace one -----
  deps.extension?.routes?.(app, svc);

  // ----- everything else is the UI -----
  /** Hands the request to the UI with the user and services; `status` overrides the page's own. */
  async function toUi(c: Context<Env>, extra: Partial<UiContext> = {}, status?: number) {
    if (!web) return c.text("Not found", 404);
    const user = c.get("user");
    const mine = cfg.workspaces === "many" && user ? await workspaces.mine(user.id) : undefined;
    const res = await web.ui(c.req.raw, { user, ws: c.get("ws"), role: c.get("role"), workspaces: mine, svc, ...extra });
    // A copy with headers we can add to (cookies set on `c` above, and the security headers below).
    const out = new Response(res.body, { status: status ?? res.status, statusText: res.statusText, headers: new Headers(res.headers) });
    for (const cookie of c.res.headers.getSetCookie()) out.headers.append("set-cookie", cookie);
    return out;
  }
  const isApi = (path: string) => path.startsWith("/api/") || path.startsWith("/u/") || path === "/mcp" || path.startsWith("/collab/");
  app.all("*", async (c) => {
    if (isApi(c.req.path)) return c.json({ error: "Not found" }, 404);
    // Pages need a session; server function calls check for themselves and send the browser to sign in.
    if (!c.get("user") && (c.req.method === "GET" || c.req.method === "HEAD") && !c.req.path.startsWith("/_serverFn/")) {
      return (await firstRun()) ? c.redirect("/setup") : loginRedirect(c);
    }
    return toUi(c);
  });

  app.notFound((c) => (isApi(c.req.path) ? c.json({ error: "Not found" }, 404) : c.text("Not found", 404)));
  app.onError((err, c) => {
    seam.error({ side: "server", error: err, where: { method: c.req.method, path: c.req.path }, userId: c.get("user")?.id ?? null, ws: c.get("ws") ?? null });
    console.error(err);
    return isApi(c.req.path) ? c.json({ error: "Something went wrong on our side." }, 500) : c.text("Something went wrong on our side. Try again in a moment.", 500);
  });

  return app;
}
