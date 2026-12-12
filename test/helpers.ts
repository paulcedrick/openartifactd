import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.tsx";
import { Auth } from "../src/auth.ts";
import { loadConfig } from "../src/config.ts";
import { openDb, type Db } from "../src/db.ts";
import { makeStorage } from "../src/storage.ts";
import type { Updates } from "../src/updates.ts";
import type { Installer } from "../src/installer.ts";
import type * as Entry from "../src/web/server-entry.ts";
import { FIRST_WORKSPACE } from "../src/workspaces.ts";

const DB_URL = process.env.TEST_DATABASE_URL;
if (!DB_URL) throw new Error("Set TEST_DATABASE_URL to an empty Postgres database (the check script does this).");

export const APP = "http://localhost:8787";
export const contentHost = (id: string) => `${id}-art.localhost:8787`;

let shared: Db | null = null;

// The UI's handler from the build, as in production. `bun run test` builds first.
const built = new URL("../dist/server/server-entry.js", import.meta.url);
if (!(await Bun.file(built).exists())) throw new Error("No UI build in dist/. Run `bun run build` (or `bun run test`, which builds first).");
const { ui } = (await import(built.href)) as typeof Entry;

export async function setup(extraEnv: Record<string, string | undefined> = {}, deps: { updates?: Updates; installer?: Installer; log?: (line: string) => void } = {}) {
  const cfg = loadConfig({
    APP_URL: APP,
    CONTENT_HOST: "{id}-art.localhost:8787",
    DATABASE_URL: DB_URL,
    SESSION_SECRET: "test-secret",
    GITHUB_CLIENT_ID: "cid",
    GITHUB_CLIENT_SECRET: "csecret",
    GITHUB_ORG: "acme",
    STORAGE: "fs",
    FS_STORAGE_DIR: mkdtempSync(join(tmpdir(), "oa-")),
    MAX_UPLOAD_MB: "1",
    ...extraEnv,
  });
  shared ??= await openDb(DB_URL!);
  const db = shared;
  await db`truncate upload_tokens, sessions, versions, artifacts, oauth_clients, api_keys, users restart identity cascade`;
  // Every server has workspace 1 (the truncate above empties workspaces too, through workspaces.created_by).
  await db`truncate workspaces cascade`;
  await db`insert into workspaces (id, slug, name) values (${FIRST_WORKSPACE}, 'main', 'Main')`;
  await db`select setval(pg_get_serial_sequence('workspaces', 'id'), 1)`;
  // The first-run setup code goes to the log; tests read it from app.accounts instead.
  const app = createApp(cfg, db, makeStorage(cfg.storage), { ui }, { log: () => {}, ...deps });
  const auth = new Auth(db, cfg);

  const req = async (path: string, init: RequestInit & { host?: string } = {}): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set("host", init.host ?? "localhost:8787");
    return app.request(`${APP}${path}`, { ...init, headers });
  };

  async function apiKey(label = "agent-test") {
    return (await auth.createKey(FIRST_WORKSPACE, label, null)).key;
  }

  /** Signs in a user directly and returns the cookie header. */
  async function session(login = "yuki", who: { subject?: string; provider?: "github" | "oidc"; email?: string } = {}) {
    const user = await auth.upsertUser({
      provider: who.provider ?? "github",
      subject: who.subject ?? "42",
      login,
      name: "Yuki",
      email: who.email ?? null,
      avatar_url: null,
    });
    let cookie = "";
    const fake = { header: (k: string, v: string) => k.toLowerCase() === "set-cookie" && (cookie = v.split(";")[0]!) } as never;
    // Hono's setCookie writes through c.header; a tiny stand-in is enough here.
    await auth.createSession(fake, user.id);
    return cookie;
  }

  return { cfg, db, app, auth, req, apiKey, session };
}

export const json = (body: unknown, key?: string): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
  body: JSON.stringify(body),
});
