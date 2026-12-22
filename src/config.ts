// All settings come from the environment. docs/configuration.md lists them.

import { readFileSync } from "node:fs";
import { updaterToken } from "./updater/shared.ts";
import { loadHouseStyle } from "./guide.ts";

export type GitHubConfig = {
  clientId: string;
  clientSecret: string;
  /** Active members of any of these orgs may sign in. */
  orgs: string[];
  /** These GitHub logins may sign in, org or not. Lowercase. */
  users: string[];
  oauthBase: string;
  apiBase: string;
};

export type OidcConfig = {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Shown on the sign-in button: "Sign in with <name>". */
  name: string;
  scopes: string;
  /** Verified emails at these domains may sign in. Lowercase. */
  allowedDomains: string[];
  /** These verified emails may sign in. Lowercase. */
  allowedEmails: string[];
  /** Everyone the identity provider lets through may sign in. */
  allowAnyUser: boolean;
};

export type Config = {
  port: number;
  /** The running release, e.g. 0.5.1. Release images carry it in a VERSION file; a checkout reports `<package.json version>-dev`. */
  version: string;
  /** Name shown in the UI and told to agents, e.g. "Acme Artifacts". */
  siteName: string;
  /** Extra design rules the MCP guide gives agents (HOUSE_STYLE or HOUSE_STYLE_FILE). Null: brand-neutral defaults. */
  houseStyle: string | null;
  /** Public URL of the app, no trailing slash, e.g. https://artifacts.example.com */
  appUrl: string;
  /**
   * Where uploaded pages are served. With `{id}` in it (wildcard mode), each page gets its own host and origin.
   * Without (single-host mode), every page is served from this one host under /<id>/, and runs sealed in an
   * opaque origin (CSP sandbox), so pages can't reach the app, each other, or any storage that outlives the visit.
   */
  contentHost: string;
  contentMode: "wildcard" | "single";
  databaseUrl: string;
  /** Optional: a database user that runs the migrations, so DATABASE_URL's user only needs to read and write rows. */
  migrationDatabaseUrl: string | null;
  /** Signs view tokens. Long random string. */
  secret: string;
  github: GitHubConfig | null;
  oidc: OidcConfig | null;
  storage:
    | { kind: "fs"; dir: string }
    | { kind: "s3"; endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string };
  maxUploadBytes: number;
  /** Lets anyone sign in as a fake user. Only allowed on a localhost APP_URL. */
  devLogin: boolean;
  /**
   * Accounts with an email and password, kept by the app (src/accounts.ts): the first-run setup and invites.
   * LOCAL_ACCOUNTS=off leaves only GitHub or OIDC.
   */
  localAccounts: boolean;
  /**
   * SETUP_CODE: the first-run setup code, chosen by whoever deploys the server, so they know the link to the admin
   * account without reading the log. Null: the server makes one up and prints it to its log.
   */
  setupCode: string | null;
  /**
   * Who may update the server. Lowercase logins or emails; `github:<login>` or `oidc:<login>` to name one
   * sign-in provider. Empty: the first person who signed in.
   */
  adminUsers: string[];
  /**
   * One workspace (the default): everyone who may sign in is a member of workspace 1, and nothing about workspaces
   * shows. Many (WORKSPACES=many): signed-in people create workspaces, switch between them and invite into them.
   */
  workspaces: "one" | "many";
  updates: UpdateConfig;
  updater: UpdaterConfig;
};

/** The updater service that installs releases (src/updater). */
export type UpdaterConfig = {
  /** UPDATER_URL, http://updater:8788 by default (none with UPDATE_COMMAND); UPDATER_URL=off hides the Update button. */
  url: string | null;
  /** UPDATER_TOKEN, or derived from SESSION_SECRET, as the updater does. */
  token: string | null;
  /** UPDATE_COMMAND: how this server is updated when it has no updater. Shown to admins, never run. */
  command?: string;
};

export type UpdateConfig = {
  /** UPDATE_CHECK=off turns the daily look for new releases off, e.g. on a closed network. */
  enabled: boolean;
  /** Which releases to offer: stable (every release), a minor line such as 0.5 (patches only), or edge (not checked). */
  channel: string;
  /** Where releases come from. Fixed: only our own images are ever offered. */
  image: { registry: string; repository: string };
  releasesApi: string;
};

type Env = Record<string, string | undefined>;

/**
 * Every problem with the settings at once, so one restart can fix them all. src/server.ts shows them on a page
 * (and at /healthz) instead of exiting, so a mistake doesn't turn into a restart loop that only the log explains.
 */
export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.length === 1 ? problems[0] : `${problems.length} problems with the settings:\n- ${problems.join("\n- ")}`);
    this.name = "ConfigError";
  }
}

/** Collects problems while the settings are read; `need` records a missing one and carries on. */
class Problems {
  readonly list: string[] = [];
  add(p: string) {
    this.list.push(p);
  }
  need(env: Env, name: string, why = ""): string {
    const v = env[name];
    if (!v) this.add(`${name} is not set${why}`);
    return v ?? "";
  }
}

/** A setup code without its dashes, spaces and lower case, which people may leave out or add. */
export const plainCode = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
/** Wrong codes aren't limited (src/accounts.ts), so one that people choose must be too long to guess. */
const SETUP_CODE_MIN = 16;

const list = (v: string | undefined) =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

function loadGitHub(env: Env, p: Problems): GitHubConfig | null {
  if (!env.GITHUB_CLIENT_ID) return null;
  const orgs = list(env.GITHUB_ORG);
  const users = list(env.GITHUB_USERS);
  if (!orgs.length && !users.length) {
    p.add("GitHub sign-in needs GITHUB_ORG or GITHUB_USERS (or both), so not every GitHub account can sign in");
  }
  return {
    clientId: env.GITHUB_CLIENT_ID,
    clientSecret: p.need(env, "GITHUB_CLIENT_SECRET", " (GitHub sign-in needs it with GITHUB_CLIENT_ID)"),
    orgs,
    users,
    oauthBase: env.GITHUB_OAUTH_BASE ?? "https://github.com",
    apiBase: env.GITHUB_API_BASE ?? "https://api.github.com",
  };
}

function loadOidc(env: Env, p: Problems): OidcConfig | null {
  if (!env.OIDC_ISSUER) return null;
  const allowedDomains = list(env.OIDC_ALLOWED_DOMAINS).map((d) => d.replace(/^@/, ""));
  const allowedEmails = list(env.OIDC_ALLOWED_EMAILS);
  const allowAnyUser = env.OIDC_ALLOW_ANY_USER === "true";
  if (!allowedDomains.length && !allowedEmails.length && !allowAnyUser) {
    p.add("OIDC sign-in needs OIDC_ALLOWED_DOMAINS or OIDC_ALLOWED_EMAILS, or OIDC_ALLOW_ANY_USER=true if your identity provider already decides who gets in");
  }
  return {
    issuer: env.OIDC_ISSUER.replace(/\/+$/, ""),
    clientId: p.need(env, "OIDC_CLIENT_ID", " (OIDC sign-in needs it with OIDC_ISSUER)"),
    clientSecret: p.need(env, "OIDC_CLIENT_SECRET", " (OIDC sign-in needs it with OIDC_ISSUER)"),
    name: env.OIDC_NAME || "single sign-on",
    scopes: env.OIDC_SCOPES || "openid email profile",
    allowedDomains,
    allowedEmails,
    allowAnyUser,
  };
}

function loadStorage(env: Env, p: Problems): Config["storage"] {
  const need = (e: Env, name: string) => p.need(e, name, ` (STORAGE=${env.STORAGE} needs it)`);
  const kind = env.STORAGE ?? "fs";
  if (kind === "fs") return { kind: "fs", dir: env.FS_STORAGE_DIR ?? "./data/files" };
  if (kind === "s3") {
    return {
      kind: "s3",
      endpoint: need(env, "S3_ENDPOINT"),
      region: env.S3_REGION || "auto",
      bucket: need(env, "S3_BUCKET"),
      accessKeyId: need(env, "S3_ACCESS_KEY_ID"),
      secretAccessKey: need(env, "S3_SECRET_ACCESS_KEY"),
    };
  }
  if (kind === "r2") {
    // Cloudflare R2 shorthand: the endpoint follows from the account id.
    return {
      kind: "s3",
      endpoint: env.R2_ENDPOINT ?? `https://${need(env, "R2_ACCOUNT_ID")}.r2.cloudflarestorage.com`,
      region: "auto",
      bucket: need(env, "R2_BUCKET"),
      accessKeyId: need(env, "R2_ACCESS_KEY_ID"),
      secretAccessKey: need(env, "R2_SECRET_ACCESS_KEY"),
    };
  }
  p.add(`STORAGE must be fs, s3 or r2, not ${kind}`);
  return { kind: "fs", dir: "./data/files" };
}

/**
 * What this build is. The release workflow writes VERSION into the image (from the git tag, or edge-<sha> for main),
 * so it can't be changed from the environment by mistake.
 */
export function appVersion(): string {
  try {
    const v = readFileSync(new URL("../VERSION", import.meta.url), "utf8").trim();
    if (v) return v;
  } catch {}
  try {
    return `${JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version}-dev`;
  } catch {
    return "dev";
  }
}

export function loadConfig(env: Env = process.env): Config {
  const p = new Problems();
  const rawAppUrl = p.need(env, "APP_URL", ", e.g. https://artifacts.example.com").replace(/\/+$/, "");
  let appUrl = rawAppUrl;
  if (rawAppUrl && !/^https?:\/\/[^/\s]+$/.test(rawAppUrl)) {
    p.add(`APP_URL must be the site's address with no path, like https://artifacts.example.com (it is ${rawAppUrl})`);
    appUrl = "";
  }
  const devLogin = env.DEV_LOGIN === "true";
  const isLocal = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(appUrl);
  if (devLogin && appUrl && !isLocal) p.add("DEV_LOGIN only works when APP_URL is http://localhost");

  const contentHost = p
    .need(env, "CONTENT_HOST", ", e.g. pages.example.com")
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/\/+$/, "");
  const contentMode = contentHost.includes("{id}") ? "wildcard" : "single";
  if (contentHost && appUrl) checkContentHost(p, contentHost, contentMode, appUrl, isLocal);

  const github = loadGitHub(env, p);
  const oidc = loadOidc(env, p);
  const localAccounts = (env.LOCAL_ACCOUNTS ?? "on").toLowerCase() !== "off";
  const setupCode = env.SETUP_CODE?.trim() || null;
  if (setupCode && plainCode(setupCode).length < SETUP_CODE_MIN) {
    p.add(`SETUP_CODE is too easy to guess: it needs at least ${SETUP_CODE_MIN} letters and digits. Make one with: openssl rand -hex 16`);
  }
  const workspaces = (env.WORKSPACES ?? "one").trim().toLowerCase();
  if (workspaces !== "one" && workspaces !== "many") p.add(`WORKSPACES must be one or many, not ${env.WORKSPACES}`);
  // With email and password accounts on (the default), a new server needs no sign-in provider: the first visitor
  // creates the admin account with the setup code from the log.
  if (!github && !oidc && !devLogin && !localAccounts) {
    p.add("LOCAL_ACCOUNTS=off leaves no way to sign in: set up GitHub (GITHUB_CLIENT_ID, …) or OIDC (OIDC_ISSUER, …), or turn local accounts back on. See docs/configuration.md");
  }
  const databaseUrl = p.need(env, "DATABASE_URL");
  const secret = p.need(env, "SESSION_SECRET", ". Make one with: openssl rand -hex 32");
  const storage = loadStorage(env, p);
  const maxUploadMb = Number(env.MAX_UPLOAD_MB ?? 10);
  if (!(maxUploadMb > 0)) p.add(`MAX_UPLOAD_MB must be a number of megabytes, not ${env.MAX_UPLOAD_MB}`);
  const port = Number(env.PORT ?? 8787);
  if (!Number.isInteger(port) || port <= 0) p.add(`PORT must be a port number, not ${env.PORT}`);

  // A server updated with a command has no updater, unless its settings name one.
  const updateCommand = env.UPDATE_COMMAND?.trim() || undefined;
  const updaterUrl = env.UPDATER_URL ?? (updateCommand ? "off" : "http://updater:8788");

  if (p.list.length) throw new ConfigError(p.list);

  return {
    port,
    version: appVersion(),
    siteName: env.SITE_NAME?.trim() || "openartifactd",
    houseStyle: loadHouseStyle(env, (path) => readFileSync(path, "utf8")),
    appUrl,
    contentHost,
    contentMode,
    databaseUrl,
    migrationDatabaseUrl: env.MIGRATION_DATABASE_URL?.trim() || null,
    secret,
    github,
    oidc,
    storage,
    maxUploadBytes: maxUploadMb * 1024 * 1024,
    devLogin,
    localAccounts,
    setupCode,
    adminUsers: list(env.ADMIN_USERS),
    workspaces: workspaces === "many" ? "many" : "one",
    updates: {
      enabled: (env.UPDATE_CHECK ?? "on").toLowerCase() !== "off",
      channel: updateChannel(env),
      image: { registry: "https://ghcr.io", repository: "paulcedrick/openartifactd" },
      releasesApi: "https://api.github.com/repos/paulcedrick/openartifactd/releases",
    },
    updater: {
      url: updaterUrl.toLowerCase() === "off" ? null : updaterUrl.replace(/\/+$/, ""),
      token: updaterToken(env),
      command: updateCommand,
    },
  };
}

/**
 * OA_CHANNEL, or else OA_VERSION, which compose also uses to pick the image. An exact version (0.5.1) is a pin the
 * updater itself writes, so it is offered every release, as on stable; set OA_CHANNEL=0.5 to get patches only.
 */
export function updateChannel(env: Env): string {
  const v = (env.OA_CHANNEL || env.OA_VERSION || "stable").trim().toLowerCase();
  if (v === "edge" || /^\d+\.\d+$/.test(v)) return v;
  return "stable";
}

// Last two labels of a host. It can't tell foo.co.uk from bar.co.uk, so wildcard mode asks for a clearly separate domain.
const site = (host: string) => host.split(":")[0]!.split(".").slice(-2).join(".");

function checkContentHost(p: Problems, contentHost: string, mode: Config["contentMode"], appUrl: string, isLocal: boolean) {
  if (contentHost.includes("*")) {
    return p.add("CONTENT_HOST can't contain *: write {id} where each page's name goes (e.g. {id}.example-content.net), or give one plain host (e.g. pages.example.com)");
  }
  if (contentHost.includes("/")) return p.add("CONTENT_HOST is a host name, with no path (e.g. pages.example.com)");
  const appHost = new URL(appUrl).host.toLowerCase();
  if (mode === "wildcard") {
    if (contentHost.split("{id}").length !== 2) return p.add("CONTENT_HOST must contain {id} once");
    // Each page keeps its own origin with storage, so pages must not share a site (and cookies) with the app.
    if (!isLocal && site(contentHost.replace("{id}", "x")) === site(appHost)) {
      return p.add("With {id} in CONTENT_HOST, it must be on a different domain from APP_URL. Or use one plain host such as pages.example.com, which may share the app's domain");
    }
    return;
  }
  // Single host: pages run sealed (opaque origin), so a subdomain of the app's domain is fine. The app's own host is
  // not: a browser that ignored the sandbox would run the page on the app's origin.
  if (!/^[a-z0-9.-]+(:\d+)?$/.test(contentHost) || !contentHost.split(":")[0]!.includes(".") && !isLocal) {
    return p.add(`CONTENT_HOST must be a host name such as pages.example.com, not ${contentHost}`);
  }
  if (contentHost === appHost) return p.add("CONTENT_HOST must be a different host from APP_URL's (e.g. pages.example.com next to artifacts.example.com)");
}

/** Scheme of the content origin follows the app's (http locally, https in production). */
export function contentOrigin(cfg: Config, id: string): string {
  const scheme = new URL(cfg.appUrl).protocol;
  return `${scheme}//${cfg.contentHost.replace("{id}", id)}`;
}

/** Base URL (ending in /) that serves one version's files with a view token. */
export function contentBase(cfg: Config, id: string, token: string): string {
  return cfg.contentMode === "single" ? `${contentOrigin(cfg, id)}/${id}/t/${token}/` : `${contentOrigin(cfg, id)}/t/${token}/`;
}

/**
 * Whether a request is for the content host, and if so which page and path. `id` is null on the content host
 * when the path names no page (e.g. the root, or /_probe).
 */
export function contentRequest(cfg: Config, host: string | undefined, path: string): { id: string | null; path: string } | null {
  if (!host) return null;
  const h = host.toLowerCase();
  if (cfg.contentMode === "single") {
    if (h !== cfg.contentHost) return null;
    const m = path.match(/^\/([a-z0-9]{6,16})(\/.*)$/);
    return m ? { id: m[1]!, path: m[2]! } : { id: null, path };
  }
  const id = contentIdFromHost(cfg, h);
  return id === null ? null : { id, path };
}

/** Wildcard mode: returns the artifact id if `host` is a content host, else null. */
export function contentIdFromHost(cfg: Config, host: string | undefined): string | null {
  if (!host || cfg.contentMode !== "wildcard") return null;
  const [before, after] = cfg.contentHost.split("{id}") as [string, string];
  const h = host.toLowerCase();
  if (!h.startsWith(before) || !h.endsWith(after)) return null;
  const id = h.slice(before.length, h.length - after.length);
  return /^[a-z0-9]{6,16}$/.test(id) ? id : null;
}

/** One line on the sign-in page saying who can get in. */
export function accessNote(cfg: Config): string | undefined {
  const gh = cfg.github;
  if (gh?.orgs.length) return `For members of the ${gh.orgs.join(" and ")} GitHub org${gh.orgs.length > 1 ? "s" : ""}.`;
  return undefined;
}
