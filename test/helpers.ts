import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toJSON } from "seroval";
import { createApp } from "../src/app.tsx";
import { Auth } from "../src/auth.ts";
import { loadConfig } from "../src/config.ts";
import { openDb, type Db } from "../src/db.ts";
import { makeStorage } from "../src/storage.ts";
import type { Updates } from "../src/updates.ts";
import type { Installer } from "../src/installer.ts";
import type { Extension } from "../src/extension.ts";
import type * as Entry from "../src/web/server-entry.ts";
import { FIRST_WORKSPACE } from "../src/workspaces.ts";

const DB_URL = process.env.TEST_DATABASE_URL;
if (!DB_URL) throw new Error("Set TEST_DATABASE_URL to an empty Postgres database (the check script does this).");

export const APP = "http://localhost:8787";
export const contentHost = (id: string) => `${id}-art.localhost:8787`;

let shared: Db | null = null;
let appDb: Db | null = null;

/**
 * The app under test connects as an ordinary database user, with the migrations run as the owner, as a cloud
 * deployment does: so the database keeps workspaces apart (row-level security) in every test. The tests' own `db`
 * is the owner's, which sees everything. TEST_AS_OWNER=1 runs the app as the owner instead, like the bundled database.
 */
export const APP_DB_USER = "oa_app_test";
async function openAppDb(owner: Db): Promise<Db> {
  if (process.env.TEST_AS_OWNER) return owner;
  await owner.unsafe(`do $$ begin if not exists (select from pg_roles where rolname = '${APP_DB_USER}') then create role ${APP_DB_USER} login password 'app'; end if; end $$`);
  await owner.unsafe(`grant select, insert, update, delete on all tables in schema public to ${APP_DB_USER}; grant usage, select on all sequences in schema public to ${APP_DB_USER}`);
  const url = new URL(DB_URL!);
  url.username = APP_DB_USER;
  url.password = "app";
  return openDb(url.toString(), { migrationUrl: DB_URL! });
}

// The UI's handler from the build, as in production. `bun run test` builds first.
const built = new URL("../dist/server/server-entry.js", import.meta.url);
if (!(await Bun.file(built).exists())) throw new Error("No UI build in dist/. Run `bun run build` (or `bun run test`, which builds first).");
const { ui } = (await import(built.href)) as typeof Entry;

export async function setup(
  extraEnv: Record<string, string | undefined> = {},
  deps: { updates?: Updates; installer?: Installer; log?: (line: string) => void; extension?: Extension; clientDir?: URL } = {},
) {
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
  appDb ??= await openAppDb(shared);
  const db = shared;
  await db`truncate upload_tokens, sessions, versions, artifacts, oauth_clients, api_keys, users, sign_in_codes restart identity cascade`;
  // Every server has workspace 1 (the truncate above empties workspaces too, through workspaces.created_by).
  await db`truncate workspaces cascade`;
  await db`insert into workspaces (id, slug, name) values (${FIRST_WORKSPACE}, 'main', 'Main')`;
  await db`select setval(pg_get_serial_sequence('workspaces', 'id'), 1)`;
  // The first-run setup code goes to the log; tests read it from app.accounts instead.
  const storage = makeStorage(cfg.storage);
  const { clientDir, ...rest } = deps;
  const app = createApp(cfg, appDb, storage, { ui, clientDir }, { log: () => {}, ...rest });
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

  return { cfg, db, appDb, app, auth, req, apiKey, session, storage };
}

export const json = (body: unknown, key?: string): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
  body: JSON.stringify(body),
});

/** Screen functions in the UI build: name → id and HTTP method. */
export function screenFunctions(): Map<string, { id: string; method: string }> {
  const dir = new URL("../dist/server/assets/", import.meta.url);
  const out = new Map<string, { id: string; method: string }>();
  for (const f of readdirSync(dir)) {
    const src = readFileSync(new URL(f, dir), "utf8");
    for (const m of src.matchAll(/createServerRpc\(\{\s*id: "([0-9a-f]+)",\s*name: "(\w+)",\s*filename: "src\/web\/server\/data\.ts"/g)) {
      const method = src.match(new RegExp(`var ${m[2]} = createServerFn\\(\\{ method: "(GET|POST)" \\}\\)`))?.[1] ?? "GET";
      out.set(m[2]!, { id: m[1]!, method });
    }
  }
  return out;
}

/** Calls a screen function over HTTP, as the browser does, with a session cookie. */
export async function callScreen(req: (path: string, init?: RequestInit) => Promise<Response>, name: string, cookie: string, data?: unknown): Promise<Response> {
  const fn = screenFunctions().get(name);
  if (!fn) throw new Error(`No screen function ${name} in the UI build`);
  const payload = data === undefined ? null : JSON.stringify(toJSON({ data }));
  const headers = { cookie, origin: APP, "sec-fetch-site": "same-origin" };
  return fn.method === "GET"
    ? req(`/_serverFn/${fn.id}${payload ? `?payload=${encodeURIComponent(payload)}` : ""}`, { headers })
    : req(`/_serverFn/${fn.id}`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: payload ?? "{}" });
}

/** What a screen function returned, or `{ thrown }` with the message of an error it threw. */
export async function screenResult<T = Record<string, unknown>>(res: Response): Promise<T | { thrown: string }> {
  const body = (await res.json()) as Node;
  if (body.p?.k?.[0] === "error") return { thrown: JSON.stringify(body).match(/"message":\{"t":1,"s":"([^"]*)"/)?.[1] ?? "error" };
  return (decode(body, new Map()) as { result: T }).result;
}

/** Enough of seroval's JSON form for screen data: objects, arrays, strings, numbers, dates and constants. */
type Node = { t: number; i?: number; s?: unknown; p?: { k: string[]; v: Node[] }; a?: (Node | null)[] };
const CONSTANTS = [null, undefined, true, false, -0, Infinity, -Infinity, NaN];
function decode(n: Node | null, seen: Map<number, unknown>): unknown {
  if (!n) return undefined;
  switch (n.t) {
    case 0:
      return n.s;
    case 1:
      return n.s;
    case 2:
      return CONSTANTS[n.s as number];
    case 4:
      return seen.get(n.i!);
    case 5: {
      const d = new Date(n.s as string);
      seen.set(n.i!, d);
      return d;
    }
    case 9: {
      const out: unknown[] = [];
      seen.set(n.i!, out);
      for (const x of n.a ?? []) out.push(decode(x, seen));
      return out;
    }
    case 10: {
      const out: Record<string, unknown> = {};
      seen.set(n.i!, out);
      n.p?.k.forEach((k, j) => (out[k] = decode(n.p!.v[j]!, seen)));
      return out;
    }
    default:
      throw new Error(`Unknown seroval node ${JSON.stringify(n).slice(0, 200)}`);
  }
}
