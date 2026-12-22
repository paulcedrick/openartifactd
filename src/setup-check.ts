// The setup check page (/settings/setup): tests each part of the install and says what is wrong in plain words.
// The server runs the checks it can (database, storage, sign-in providers, updates, backups). The browser runs the
// two that depend on the network between a person and the server: the page domain and live editing (see
// src/web/pages/setup-check.tsx), because a server can often reach itself when nobody else can.

import type { Config } from "./config.ts";
import { contentOrigin } from "./config.ts";
import type { Db } from "./db.ts";
import type { Storage } from "./storage.ts";
import type { Accounts } from "./accounts.ts";
import type { Updates } from "./updates.ts";
import type { Installer } from "./installer.ts";

export type CheckStatus = "ok" | "warn" | "fail" | "off" | "info";

export type Check = {
  id: string;
  /** What is checked, e.g. "File storage". */
  title: string;
  status: CheckStatus;
  /** One line: what was found. */
  summary: string;
  /** Facts worth copying, like the callback URL to register. */
  facts?: { label: string; value: string; copy?: boolean }[];
  /** What to do about it, when something is wrong or missing. */
  fix?: string;
};

export type SetupReport = {
  checkedAt: string;
  groups: { title: string; checks: Check[] }[];
  /** For the checks the browser runs. */
  browser: { appUrl: string; probeUrl: string; socketUrl: string };
};

type Svc = { cfg: Config; db: Db; storage: Storage; accounts: Accounts; updates: Updates; installer: Installer };

const TIMEOUT = 6_000;

const isLocalUrl = (u: string) => /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(u);

export async function runChecks(svc: Svc, fetcher: typeof fetch = fetch): Promise<SetupReport> {
  const { cfg } = svc;
  const [database, storage, signIn, updates] = await Promise.all([
    checkDatabase(svc.db),
    checkStorage(svc.storage, cfg),
    checkSignIn(svc, fetcher),
    checkUpdates(svc),
  ]);
  // Any id works for the probe; a fresh one each time also tests that the wildcard DNS name resolves.
  const probeId = `check${Array.from(crypto.getRandomValues(new Uint8Array(7)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("")}`;
  return {
    checkedAt: new Date().toISOString(),
    groups: [
      { title: "Server", checks: [checkAddress(cfg), database, storage, checkSecret(cfg)] },
      { title: "Sign-in", checks: signIn },
      { title: "Updates and backups", checks: updates },
    ],
    browser: {
      appUrl: cfg.appUrl,
      probeUrl: `${contentOrigin(cfg, probeId)}/_probe`,
      socketUrl: `${cfg.appUrl.replace(/^http/, "ws")}/collab/_probe`,
    },
  };
}

function checkAddress(cfg: Config): Check {
  const facts = [
    { label: "APP_URL", value: cfg.appUrl },
    { label: "CONTENT_HOST", value: cfg.contentHost },
  ];
  if (cfg.appUrl.startsWith("https://")) return { id: "address", title: "Address", status: "ok", summary: `The app is at ${cfg.appUrl}, with HTTPS.`, facts };
  if (isLocalUrl(cfg.appUrl)) return { id: "address", title: "Address", status: "ok", summary: `The app is at ${cfg.appUrl}. Fine for a trial on this computer.`, facts };
  return {
    id: "address",
    title: "Address",
    status: "warn",
    summary: `APP_URL is ${cfg.appUrl}, without HTTPS. Sign-in cookies and passwords travel unencrypted.`,
    facts,
    fix: "Put the app behind an HTTPS proxy and set APP_URL to the https:// address.",
  };
}

async function checkDatabase(db: Db): Promise<Check> {
  try {
    // any-workspace: the server's totals, for its admin.
    const [r] = await db.any`select current_setting('server_version') as pg, (select coalesce(max(id), 0)::int from schema_migrations) as schema,
                         (select count(*)::int from users) as people, (select count(*)::int from artifacts) as pages`;
    return {
      id: "database",
      title: "Database",
      status: "ok",
      summary: `Postgres ${String(r.pg).split(" ")[0]} answers. Schema ${r.schema}, ${r.people} ${r.people === 1 ? "person" : "people"}, ${r.pages} page${r.pages === 1 ? "" : "s"}.${db.locked ? " The database also keeps each workspace's rows to itself (row-level security)." : ""}`,
    };
  } catch (e) {
    return { id: "database", title: "Database", status: "fail", summary: `The database didn't answer: ${(e as Error).message}`, fix: "Check DATABASE_URL and that the database container is running." };
  }
}

async function checkStorage(storage: Storage, cfg: Config): Promise<Check> {
  const where = cfg.storage.kind === "fs" ? `the folder ${cfg.storage.dir}` : `the bucket ${cfg.storage.bucket}`;
  const facts = [{ label: "STORAGE", value: cfg.storage.kind === "fs" ? "fs" : `s3 (${cfg.storage.endpoint})` }];
  // A fixed key, written over each time, so checking leaves nothing behind.
  const key = "_setup-check/probe.txt";
  const stamp = new TextEncoder().encode(new Date().toISOString());
  try {
    await storage.put(key, stamp, "text/plain");
    const back = await storage.get(key);
    if (!back || new TextDecoder().decode(back) !== new TextDecoder().decode(stamp)) throw new Error("what came back isn't what was written");
    return { id: "storage", title: "File storage", status: "ok", summary: `Pages are saved in ${where}. Writing and reading it works.`, facts };
  } catch (e) {
    return {
      id: "storage",
      title: "File storage",
      status: "fail",
      summary: `Couldn't write and read back a file in ${where}: ${(e as Error).message}`,
      facts,
      fix: cfg.storage.kind === "fs" ? "Check the volume is mounted and writable by the app." : "Check the S3 settings: endpoint, bucket and keys.",
    };
  }
}

function checkSecret(cfg: Config): Check {
  if (cfg.secret.length >= 32) return { id: "secret", title: "Session secret", status: "ok", summary: "SESSION_SECRET is long enough." };
  return {
    id: "secret",
    title: "Session secret",
    status: "warn",
    summary: `SESSION_SECRET is ${cfg.secret.length} characters. It signs page links, so it should be long and random.`,
    fix: "Set SESSION_SECRET to the output of: openssl rand -hex 32. Open page links stop working once, nothing else changes.",
  };
}

/** Asks a token endpoint to swap a made-up code: the error it gives back says whether it knows our client. */
async function tryCredentials(
  url: string,
  init: RequestInit,
  fetcher: typeof fetch,
): Promise<{ status: number; error: string | null } | { unreachable: string }> {
  try {
    const r = await fetcher(url, { ...init, signal: AbortSignal.timeout(TIMEOUT) });
    const body = (await r.json().catch(() => ({}))) as { error?: unknown };
    return { status: r.status, error: typeof body.error === "string" ? body.error : null };
  } catch (e) {
    return { unreachable: (e as Error).message };
  }
}

async function checkSignIn(svc: Svc, fetcher: typeof fetch): Promise<Check[]> {
  const { cfg } = svc;
  const out: Check[] = [];

  if (cfg.localAccounts) {
    const n = await svc.accounts.localCount();
    out.push({
      id: "local",
      title: "Email and password",
      status: "ok",
      summary: `On. ${n} account${n === 1 ? "" : "s"}. Invite people from the People page.`,
    });
  } else {
    out.push({ id: "local", title: "Email and password", status: "off", summary: "Turned off (LOCAL_ACCOUNTS=off). People sign in with GitHub or single sign-on only." });
  }

  const gh = cfg.github;
  if (gh) {
    const callback = `${cfg.appUrl}/auth/github/callback`;
    const facts = [
      { label: "Callback URL to register", value: callback, copy: true },
      { label: "Who can sign in", value: [gh.orgs.length ? `members of ${gh.orgs.join(", ")}` : "", gh.users.length ? gh.users.join(", ") : ""].filter(Boolean).join("; ") },
    ];
    const r = await tryCredentials(
      new URL("/login/oauth/access_token", gh.oauthBase).toString(),
      {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ client_id: gh.clientId, client_secret: gh.clientSecret, code: "setup-check", redirect_uri: callback }),
      },
      fetcher,
    );
    if ("unreachable" in r) {
      out.push({ id: "github", title: "GitHub", status: "warn", summary: `Couldn't reach GitHub to check the OAuth app: ${r.unreachable}`, facts, fix: "The server needs to reach github.com for GitHub sign-in." });
    } else if (r.error === "incorrect_client_credentials") {
      out.push({ id: "github", title: "GitHub", status: "fail", summary: "GitHub doesn't accept GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.", facts, fix: "Copy both again from the OAuth app's page on GitHub (Settings → Developer settings → OAuth Apps)." });
    } else if (r.error === "redirect_uri_mismatch") {
      out.push({ id: "github", title: "GitHub", status: "fail", summary: "The OAuth app's callback URL doesn't match this server's address.", facts, fix: `Set the OAuth app's Authorization callback URL to ${callback}.` });
    } else if (r.error === "bad_verification_code") {
      // The only answer that proves the ID and secret are right: GitHub got past them and refused our made-up code.
      out.push({ id: "github", title: "GitHub", status: "ok", summary: "GitHub accepts the OAuth app's ID and secret.", facts });
    } else {
      out.push({
        id: "github",
        title: "GitHub",
        status: "warn",
        summary: `Couldn't confirm the OAuth app: GitHub answered ${r.error ? `"${r.error}"` : `HTTP ${r.status}`}.`,
        facts,
        fix: "Check GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET, and that the server can reach github.com. Then try signing in with GitHub.",
      });
    }
  } else {
    out.push({ id: "github", title: "GitHub", status: "off", summary: "Not set up. Optional: add it to let people sign in with GitHub.", fix: `Create a GitHub OAuth app with the callback ${cfg.appUrl}/auth/github/callback, then set GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and GITHUB_ORG and restart.` });
  }

  const o = cfg.oidc;
  if (o) {
    const callback = `${cfg.appUrl}/auth/oidc/callback`;
    const facts = [
      { label: "Redirect URI to register", value: callback, copy: true },
      { label: "Issuer", value: o.issuer },
    ];
    type Meta = { token_endpoint?: string; issuer?: string; token_endpoint_auth_methods_supported?: string[] };
    const meta: Meta | null = await fetcher(`${o.issuer}/.well-known/openid-configuration`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT) })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return (await r.json()) as Meta;
      })
      .catch((e: Error) => {
        out.push({ id: "oidc", title: o.name, status: "fail", summary: `Couldn't read ${o.issuer}/.well-known/openid-configuration: ${e.message}`, facts, fix: "Check OIDC_ISSUER, and that the server can reach the identity provider." });
        return null;
      });
    if (meta) {
      if (meta.issuer?.replace(/\/+$/, "") !== o.issuer) {
        out.push({ id: "oidc", title: o.name, status: "fail", summary: `The provider calls itself ${meta.issuer}, not ${o.issuer}.`, facts, fix: `Set OIDC_ISSUER=${meta.issuer}` });
      } else if (!meta.token_endpoint) {
        out.push({ id: "oidc", title: o.name, status: "fail", summary: "The provider's discovery document has no token endpoint.", facts });
      } else {
        const body = new URLSearchParams({ grant_type: "authorization_code", code: "setup-check", redirect_uri: callback, code_verifier: "x".repeat(43) });
        const headers: Record<string, string> = { accept: "application/json", "content-type": "application/x-www-form-urlencoded" };
        if ((meta.token_endpoint_auth_methods_supported ?? ["client_secret_basic"]).includes("client_secret_basic")) {
          headers.authorization = "Basic " + btoa(`${encodeURIComponent(o.clientId)}:${encodeURIComponent(o.clientSecret)}`);
        } else {
          body.set("client_id", o.clientId);
          body.set("client_secret", o.clientSecret);
        }
        const r = await tryCredentials(meta.token_endpoint, { method: "POST", headers, body }, fetcher);
        if ("unreachable" in r) {
          out.push({ id: "oidc", title: o.name, status: "warn", summary: `Couldn't reach the token endpoint: ${r.unreachable}`, facts });
        } else if (r.error === "invalid_client" || r.error === "unauthorized_client" || (r.status === 401 && r.error !== "invalid_grant")) {
          out.push({ id: "oidc", title: o.name, status: "fail", summary: "The provider doesn't accept OIDC_CLIENT_ID and OIDC_CLIENT_SECRET.", facts, fix: "Copy both again from the client's page at your identity provider." });
        } else if (r.error === "invalid_grant") {
          // Past the client check, refusing our made-up code: the ID and secret are right.
          out.push({ id: "oidc", title: o.name, status: "ok", summary: "The provider answers and accepts the client ID and secret.", facts });
        } else {
          out.push({
            id: "oidc",
            title: o.name,
            status: "warn",
            summary: `The provider answers, but its reply doesn't show whether the client ID and secret are right (${r.error ? `"${r.error}"` : `HTTP ${r.status}`}).`,
            facts,
            fix: "Try signing in with it. If that fails, copy the client ID and secret again.",
          });
        }
      }
    }
  } else {
    out.push({ id: "oidc", title: "Single sign-on (OIDC)", status: "off", summary: "Not set up. Optional: Google Workspace, Okta, Entra ID, Authentik, Keycloak and others work.", fix: `Register a client with the redirect URI ${cfg.appUrl}/auth/oidc/callback, then set OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET and who may sign in, and restart.` });
  }

  if (cfg.devLogin) out.push({ id: "dev", title: "Dev sign-in", status: "warn", summary: "On (DEV_LOGIN=true). Anyone who can open this site can sign in. Only for trying it on your own computer." });
  return out;
}

async function checkUpdates(svc: Svc): Promise<Check[]> {
  const s = svc.updates.current();
  const p = await svc.installer.progress();
  const command = p.reachable ? undefined : p.command;
  const out: Check[] = [];
  switch (s.state) {
    case "off":
      out.push({ id: "updates", title: "Update check", status: "off", summary: s.reason });
      break;
    case "pending":
      out.push({ id: "updates", title: "Update check", status: "info", summary: "Hasn't run yet. It runs shortly after start, then daily." });
      break;
    case "error":
      out.push({ id: "updates", title: "Update check", status: "warn", summary: `The last look for releases failed: ${s.error}`, fix: "The server needs to reach ghcr.io and api.github.com. Set UPDATE_CHECK=off on a closed network." });
      break;
    case "current":
      out.push({ id: "updates", title: "Update check", status: "ok", summary: `${s.current} is the newest release on the ${s.channel} channel.` });
      break;
    case "available":
      out.push({ id: "updates", title: "Update check", status: "info", summary: `${s.latest} is available. ${command ? `Update with: ${command}` : "Install it from the Updates page."}` });
      break;
  }

  if (!p.reachable) {
    const off = !svc.cfg.updater.url;
    out.push({
      id: "updater",
      title: "Updater",
      status: off ? "off" : "warn",
      summary: p.reason,
      fix: off ? undefined : "Updates install from the app only with the updater service from compose.yml. Without it, update with docker compose pull && docker compose up -d.",
    });
    out.push({ id: "backups", title: "Backups", status: "info", summary: "The updater keeps a database backup from before each update. Without it, back up the database and the files volume yourself." });
    return out;
  }
  out.push({ id: "updater", title: "Updater", status: "ok", summary: `The updater answers (${p.updater.version}). Admins can install updates with one click.` });
  const last = [...p.updater.backups].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  if (!last) {
    out.push({ id: "backups", title: "Backups", status: "info", summary: "No backups yet. The updater backs up the database before each update. Files are not backed up yet." });
  } else {
    const days = Math.floor((Date.now() - new Date(last.created_at).getTime()) / 86400_000);
    out.push({
      id: "backups",
      title: "Backups",
      status: days > 30 ? "warn" : "ok",
      summary: `Last database backup ${days === 0 ? "today" : `${days} day${days === 1 ? "" : "s"} ago`} (${last.file}), taken before an update. Files are not backed up yet.`,
    });
  }
  return out;
}
