// The extension (src/extension.ts): a fake one that uses every part of it, so a change that breaks the seam fails here
// first. It allows 3 people per workspace, 5 KB per upload and 300 bytes of page traffic a month, hides versions older
// than 30 days, lets anyone not at blocked.test sign up, emails through a list, records events, serves a route and gives the Upgrade and Billing links.

import { afterEach, expect, test } from "bun:test";
import { SQL } from "bun";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { APP, callScreen, contentHost, json, screenResult, setup } from "./helpers.ts";
import { makeViewToken } from "../src/crypto.ts";
import type { CoreEvent, ErrorReport, Extension, Mail, Services } from "../src/extension.ts";
import type { Db } from "../src/db.ts";
import { openDb } from "../src/db.ts";
import { loadMigrations } from "../src/migrate.ts";
import { asWorkspace, FIRST_WORKSPACE as W1 } from "../src/workspaces.ts";

const realFetch = globalThis.fetch;
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  globalThis.fetch = realFetch;
  while (cleanups.length) await cleanups.pop()!();
});

const ROOM = "This workspace has room for 3 people. Upgrade for more.";
const BIG = "Uploads are limited to 5 KB here.";
const SPENT = "This workspace's pages have used this month's 300 bytes.";
const upgradeFor = (ws: number) => `https://example.test/upgrade?ws=${ws}`;

function fake(opts: { failEvents?: boolean; noMailer?: boolean; noErrors?: boolean } = {}) {
  const holder: { db?: Db; svc?: Services } = {};
  const mail: { to: string; mail: Mail }[] = [];
  const events: CoreEvent[] = [];
  const errors: ErrorReport[] = [];
  const members = async (ws: number) => {
    const [r] = await holder.db!`select count(*)::int as n from memberships where workspace_id = ${ws} and removed_at is null`;
    return r.n as number;
  };
  const extension: Extension = {
    name: "fake",
    limits: {
      async check(ws, action) {
        if (action.kind === "member.add") return (await members(ws)) >= 3 ? { ok: false, reason: ROOM } : { ok: true };
        if (action.kind === "storage.add") return action.bytes > 5000 ? { ok: false, reason: BIG } : { ok: true };
        if (action.kind === "traffic.serve") return (await holder.svc!.traffic.thisMonth(ws)) + action.bytes > 300 ? { ok: false, reason: SPENT } : { ok: true };
        throw new Error(`unexpected limit ${JSON.stringify(action)}`);
      },
      historyDays: async () => 30,
      describe: async (ws) => ({ title: "Small", lines: [{ label: "People", used: await members(ws), limit: 3 }] }),
    },
    signup: {
      mayCreateAccount: async (who) => (who.login.endsWith("blocked") || who.email?.endsWith("@blocked.test") ? { ok: false, reason: "Sign-ups from there are closed." } : { ok: true }),
      openSignUp: true,
    },
    mailer: opts.noMailer ? undefined : { send: async (to, m) => void mail.push({ to, mail: m }) },
    onEvent: (e) => {
      events.push(e);
      if (opts.failEvents) throw new Error("the listener broke");
    },
    onError: opts.noErrors ? undefined : (r) => void errors.push(r),
    routes: (app, svc) => {
      holder.svc = svc;
      app.get("/ext/hello", (c) => c.json({ user: c.get("user")?.login ?? null, ws: c.get("ws") }));
      app.get("/ext/boom", () => {
        throw new Error("the route broke");
      });
      // An app route stays the app's.
      app.get("/api/artifacts", (c) => c.json({ replaced: true }));
    },
    links: { upgrade: (ws) => upgradeFor(ws), billing: (ws) => `https://example.test/billing?ws=${ws}`, terms: "https://example.test/terms", privacy: "https://example.test/privacy" },
  };
  return { extension, holder, mail, events, errors };
}

async function world(env: Record<string, string> = {}, opts: { failEvents?: boolean; noMailer?: boolean; noErrors?: boolean; extension?: boolean } = {}) {
  const f = fake(opts);
  const t = await setup(env, opts.extension === false ? {} : { extension: f.extension });
  f.holder.db = t.db;
  cleanups.push(() => t.app.docs.close());
  const screen = <T = Record<string, unknown>>(cookie: string, name: string, data?: unknown) => callScreen(t.req, name, cookie, data).then((r) => screenResult<T>(r));
  const form = (path: string, body: Record<string, string>, cookie?: string) =>
    t.req(path, { method: "POST", body: new URLSearchParams(body), headers: { "content-type": "application/x-www-form-urlencoded", origin: APP, ...(cookie ? { cookie } : {}) } });
  const mcp = async (key: string, name: string, args: Record<string, unknown>) => {
    const r = await t.req("/mcp", json({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, key));
    return ((await r.json()) as { result: { isError?: boolean; content: { text: string }[] } }).result;
  };
  const cookieOf = (r: Response) => r.headers.getSetCookie().find((c) => c.startsWith("oa_session="))!.split(";")[0]!;
  return { ...t, ...f, screen, form, mcp, cookieOf };
}

/** Pretends to be GitHub, with `login` not in the acme org. */
function outsiderOnGitHub(login: string, id: number) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "https://github.com/login/oauth/access_token") return Response.json({ access_token: "gho_test" });
    if (url === "https://api.github.com/user") return Response.json({ id, login, name: login, avatar_url: null });
    if (url.startsWith("https://api.github.com/user/memberships/orgs/")) return Response.json({ message: "Not Found" }, { status: 404 });
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
}
async function gitHubSignIn(t: Awaited<ReturnType<typeof world>>, login: string, id: number) {
  const start = await t.req("/auth/github");
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  const cookie = start.headers.get("set-cookie")!.split(";")[0]!;
  outsiderOnGitHub(login, id);
  const r = await t.req(`/auth/github/callback?code=c&state=${state}`, { headers: { cookie } });
  globalThis.fetch = realFetch;
  const reason = r.headers.getSetCookie().find((c) => c.startsWith("oa_login_error="));
  return { status: r.status, session: r.headers.getSetCookie().find((c) => c.startsWith("oa_session="))?.split(";")[0], reason: reason ? decodeURIComponent(reason.split(";")[0]!.split("=")[1]!) : null };
}

const tokenOf = (link: string) => new URL(link).pathname.split("/").pop()!;
const people = async (db: Db) => (await db`select count(*)::int as n from memberships where workspace_id = ${W1} and removed_at is null`)[0].n as number;

test("a fourth member is refused when invited, when an invite is accepted and at a first sign-in, with the limit and where to raise it", async () => {
  const t = await world();
  const admin = await t.session("yuki");
  // Three invites while there is room; the people they add fill it.
  const links: string[] = [];
  for (const who of ["ana", "bo", "cy"]) {
    const r = await t.screen<{ link: { link: string } }>(admin, "inviteSomeone", { email: `${who}@example.com`, role: "member" });
    links.push((r as { link: { link: string } }).link.link);
  }
  for (const link of links.slice(0, 2)) expect((await t.form(`/invite/${tokenOf(link)}`, { name: "x", password: "a long password" })).status).toBe(302);
  expect(await people(t.db)).toBe(3);

  const accept = await t.form(`/invite/${tokenOf(links[2]!)}`, { name: "Cy", password: "a long password" });
  expect(accept.status).toBe(400);
  expect(await accept.text()).toContain(ROOM);
  expect((await t.db`select 1 from users where email = 'cy@example.com'`).length).toBe(0);

  expect(await t.screen(admin, "inviteSomeone", { email: "dee@example.com", role: "member" })).toEqual({ error: ROOM, upgrade: upgradeFor(W1) });

  const gh = await gitHubSignIn(t, "newcomer", 777);
  expect(gh.reason).toBe(ROOM);
  expect(gh.session).toBeUndefined();
  expect((await t.db`select 1 from users where login = 'newcomer'`).length).toBe(0);
  expect(await people(t.db)).toBe(3);
});

test("pages past the extension's traffic limit are paused with its reason, and the refused views don't count", async () => {
  const t = await world();
  const key = await t.apiKey();
  const page = `<h1>Small</h1>${"x".repeat(180)}`;
  const { id } = (await (await t.req("/api/artifacts", json({ title: "Small", html: page }, key))).json()) as { id: string };
  const open = () => t.req(`/t/${makeViewToken(t.cfg.secret, id, 1)}/index.html`, { host: contentHost(id) });

  expect(await (await open()).text()).toBe(page);
  const paused = await open();
  expect(paused.status).toBe(429);
  expect(paused.headers.get("cache-control")).toBe("no-store");
  const body = await paused.text();
  expect(body).toContain("This page is paused");
  expect(body).toContain(SPENT);
  expect(body).not.toContain("Small</h1>");
  expect(await t.app.traffic.thisMonth(W1)).toBe(page.length);
});

test("an upload over the storage limit is refused with the limit and where to raise it, and nothing is kept", async () => {
  const t = await world();
  const key = await t.apiKey();
  const big = `<h1>Big</h1>${"x".repeat(6000)}`;

  const r = await t.req("/api/artifacts", json({ title: "Big", html: big }, key));
  expect(r.status).toBe(403);
  expect(await r.json()).toEqual({ error: BIG, upgrade_url: upgradeFor(W1) });
  const viaMcp = await t.mcp(key, "publish_artifact", { title: "Big", html: big });
  expect(viaMcp.isError).toBe(true);
  expect(viaMcp.content[0]!.text).toContain(BIG);
  expect(viaMcp.content[0]!.text).toContain(upgradeFor(W1));

  // A doc too big for its first version isn't made at all; a doc edit too big isn't saved as a version.
  expect((await t.req("/api/docs", json({ title: "Notes", markdown: "y".repeat(6000) }, key))).status).toBe(403);
  const doc = (await (await t.req("/api/docs", json({ title: "Notes", markdown: "small" }, key))).json()) as { id: string };
  const edit = await t.req(`/api/docs/${doc.id}/edits`, json({ ops: [{ op: "insert", markdown: "z".repeat(6000) }] }, key));
  expect(edit.status).toBe(403);

  const cookie = await t.session("yuki");
  const f = new FormData();
  f.set("file", new File(["p".repeat(6000)], "pic.png", { type: "image/png" }));
  const img = await t.req(`/api/docs/${doc.id}/files`, { method: "POST", body: f, headers: { cookie, origin: APP } });
  expect(img.status).toBe(403);
  expect(((await img.json()) as { error: string }).error).toBe(BIG);

  expect((await t.db`select id from artifacts`).map((a: { id: string }) => a.id)).toEqual([doc.id]);
  expect((await t.db`select count(*)::int as n from versions`)[0].n).toBe(1);
  expect((await t.db`select count(*)::int as n from doc_files`)[0].n).toBe(0);
  expect((await t.storage.list(`a/${doc.id}/`)).map((x) => x.key)).toEqual([`a/${doc.id}/v1/doc.json`, `a/${doc.id}/v1/index.md`]);
});

test("versions older than the history limit are hidden everywhere, not deleted, and the latest always shows", async () => {
  const t = await world();
  const key = await t.apiKey();
  const { id } = (await (await t.req("/api/artifacts", json({ title: "Plan", html: "<h1>v1</h1>" }, key))).json()) as { id: string };
  for (const n of [2, 3]) await t.req(`/api/artifacts/${id}/versions`, json({ html: `<h1>v${n}</h1>` }, key));
  await t.db`update versions set created_at = now() - interval '40 days' where artifact_id = ${id} and version = 1`;

  const api = (await (await t.req(`/api/artifacts/${id}`, { headers: { authorization: `Bearer ${key}` } })).json()) as { versions: { version: number }[] };
  expect(api.versions.map((v) => v.version)).toEqual([3, 2]);
  const read = await t.mcp(key, "read_artifact", { id, version: 1 });
  expect(read.isError).toBe(true);
  const cookie = await t.session("yuki");
  const viewer = await t.screen<{ version: number; artifact: { hidden: number }; upgrade: string }>(cookie, "viewerData", { id, search: { v: 1 } });
  expect(viewer).toMatchObject({ version: 3, artifact: { hidden: 1 }, upgrade: upgradeFor(W1) });
  // Still there, for when the limit goes up.
  expect((await t.db`select count(*)::int as n from versions where artifact_id = ${id}`)[0].n).toBe(3);

  await t.db`update versions set created_at = now() - interval '40 days' where artifact_id = ${id}`;
  const all = (await (await t.req(`/api/artifacts/${id}`, { headers: { authorization: `Bearer ${key}` } })).json()) as { versions: { version: number }[] };
  expect(all.versions.map((v) => v.version)).toEqual([3]);
});

test("GitHub sign-in outside the allow-list makes an account when the sign-up rule allows it, refuses with its reason when not, and lets existing accounts in", async () => {
  const t = await world();
  const ok = await gitHubSignIn(t, "friend", 501);
  expect(ok.status).toBe(302);
  expect(ok.session).toBeDefined();

  const no = await gitHubSignIn(t, "spam-blocked", 502);
  expect(no.reason).toBe("Sign-ups from there are closed.");
  expect((await t.db`select 1 from users where login = 'spam-blocked'`).length).toBe(0);

  // Someone the rule would refuse today, who already has an account, still signs in.
  await t.auth.upsertUser({ provider: "github", subject: "503", login: "old-blocked", name: null, avatar_url: null });
  expect((await gitHubSignIn(t, "old-blocked", 503)).session).toBeDefined();
});

test("sign-up by email: a link is emailed, it sets the password and makes the account; without a mailer there is no sign-up", async () => {
  const t = await world();
  const login = await (await t.req("/login")).text();
  expect(login).toContain('href="/signup"');
  expect(login).toContain("https://example.test/terms");

  const sent = await t.form("/signup", { email: "Sam@Example.com" });
  expect(await sent.text()).toContain("Check your email");
  expect(t.mail.map((m) => [m.to, m.mail.kind])).toEqual([["sam@example.com", "signup"]]);
  const link = t.mail[0]!.mail.link;
  expect(t.mail[0]!.mail.text).toContain(link);

  expect((await t.req(new URL(link).pathname)).status).toBe(200);
  const made = await t.form(new URL(link).pathname, { name: "Sam", password: "a long password" });
  expect(made.status).toBe(302);
  const home = await t.req("/", { headers: { cookie: t.cookieOf(made) } });
  expect(await home.text()).toContain("sam@example.com");
  expect((await t.db`select m.workspace_id from users u join memberships m on m.user_id = u.id where u.email = 'sam@example.com'`).map((r: { workspace_id: string }) => Number(r.workspace_id))).toEqual([W1]);
  // The link works once.
  expect((await t.form(new URL(link).pathname, { name: "Sam", password: "another long one" })).status).toBe(400);
  // Now that email accounts exist, the sign-in form has "Forgot your password?".
  expect(await (await t.req("/login")).text()).toContain('href="/forgot"');

  // An address with an account gets a note to sign in, not a second account; a blocked one is refused on the page.
  await t.form("/signup", { email: "sam@example.com" });
  expect(t.mail.at(-1)!.mail.kind).toBe("account-exists");
  const blocked = await t.form("/signup", { email: "x@blocked.test" });
  expect(blocked.status).toBe(400);
  expect(await blocked.text()).toContain("Sign-ups from there are closed.");

  // No sign-up and no emailed resets without an extension, nor without a mailer to check the email.
  for (const opts of [{ extension: false }, { noMailer: true }]) {
    const other = await world({}, opts);
    expect(await (await other.req("/login")).text()).not.toContain('href="/signup"');
    expect((await other.req("/signup")).headers.get("location")).toBe("/login");
    expect((await other.form("/signup", { email: "new@example.com" })).headers.get("location")).toBe("/login");
    expect((await other.form("/forgot", { email: "sam@example.com" })).headers.get("location")).toBe("/login");
  }
});

test("with a mailer, invites and reset links are emailed, and a forgotten password gets a link only for an account", async () => {
  const t = await world();
  const admin = await t.session("yuki");
  const inv = (await t.screen(admin, "inviteSomeone", { email: "ana@example.com", role: "member" })) as { link: { link: string; sent: boolean } };
  expect(inv.link.sent).toBe(true);
  expect(t.mail.map((m) => [m.to, m.mail.kind, m.mail.link])).toEqual([["ana@example.com", "invite", inv.link.link]]);
  await t.form(new URL(inv.link.link).pathname, { name: "Ana", password: "a long password" });

  const asked = await t.form("/forgot", { email: "ana@example.com" });
  expect(await asked.text()).toContain("Check your email");
  const reset = t.mail.at(-1)!;
  expect([reset.to, reset.mail.kind]).toEqual(["ana@example.com", "reset"]);
  expect((await t.form(new URL(reset.mail.link).pathname, { password: "a new long password" })).status).toBe(302);
  expect((await t.form("/auth/password", { email: "ana@example.com", password: "a new long password" })).status).toBe(302);

  // Unknown addresses get the same page and no email.
  const before = t.mail.length;
  expect(await (await t.form("/forgot", { email: "nobody@example.com" })).text()).toContain("Check your email");
  expect(t.mail.length).toBe(before);
});

test("the extension hears when workspaces, members and usage change, and a failing listener changes nothing", async () => {
  const t = await world({ WORKSPACES: "many" }, { failEvents: true });
  const yuki = await t.session("yuki");
  expect(await t.screen(yuki, "createWorkspace", { name: "Design" })).toEqual({ ok: true });
  const [w] = await t.db`select id from workspaces where name = 'Design'`;
  const ws = asWorkspace(w.id);
  const [me] = await t.db`select id from users where login = 'yuki'`;
  expect(t.events).toContainEqual({ type: "workspace.created", ws, by: Number(me.id) });
  expect(t.events).toContainEqual({ type: "member.added", ws, userId: Number(me.id), role: "owner" });

  const key = (await t.auth.createKey(ws, "agent", Number(me.id))).key;
  expect((await t.req("/api/artifacts", json({ title: "One", html: "<h1>One</h1>" }, key))).status).toBe(201);
  expect(t.events.at(-1)).toEqual({ type: "usage.changed", ws });

  expect(await t.screen(yuki, "deleteWorkspace", { name: "Design" })).toEqual({ ok: true });
  expect(t.events.at(-1)).toEqual({ type: "workspace.deleted", ws });
});

test("the extension's routes are served with the session, and can't replace the app's own", async () => {
  const t = await world();
  const cookie = await t.session("yuki");
  expect(await (await t.req("/ext/hello", { headers: { cookie } })).json()).toEqual({ user: "yuki", ws: W1 });
  const key = await t.apiKey();
  expect(await (await t.req("/api/artifacts", { headers: { authorization: `Bearer ${key}` } })).json()).toEqual({ artifacts: [] });
});

test("the usage screen shows the extension's limits to everyone, and Upgrade and Billing to admins only", async () => {
  const t = await world();
  const admin = await t.session("yuki");
  const member = await t.session("bo", { subject: "43" });
  expect(await t.screen(admin, "usageData")).toMatchObject({
    limits: { title: "Small", lines: [{ label: "People", used: 2, limit: 3 }] },
    upgrade: upgradeFor(W1),
    billing: `https://example.test/billing?ws=${W1}`,
  });
  expect(await t.screen(member, "usageData")).toMatchObject({ limits: { title: "Small" }, upgrade: null, billing: null });
});

test("an extension's migrations run after the app's, in their own table, and MIGRATION_DATABASE_URL's user runs them", async () => {
  const admin = new SQL(process.env.TEST_DATABASE_URL!);
  const name = `oa_ext_${process.pid}_${Date.now()}`;
  const role = `oa_rw_${process.pid}_${Date.now()}`;
  await admin.unsafe(`create database ${name}`);
  await admin.unsafe(`create role ${role} login password 'rw'`);
  const owner = new URL(process.env.TEST_DATABASE_URL!);
  owner.pathname = `/${name}`;
  const rw = new URL(owner);
  rw.username = role;
  rw.password = "rw";
  try {
    const dir = mkdtempSync(join(tmpdir(), "oa-ext-"));
    writeFileSync(join(dir, "0001_cloud_notes.sql"), "create table cloud_notes (id serial primary key, body text);");
    const core = loadMigrations();
    const db = await openDb(owner.toString(), { extensionMigrations: loadMigrations(pathToFileURL(`${dir}/`)) });
    expect((await db`select name from extension_migrations`).map((r: { name: string }) => r.name)).toEqual(["0001_cloud_notes"]);
    expect((await db`select max(id)::int as n from schema_migrations`)[0].n).toBe(core.length);
    expect((await db`select count(*)::int as n from cloud_notes`)[0].n).toBe(0);
    // A user that may only read and write rows, as the cloud runs the app.
    await db.unsafe(`grant select, insert, update, delete on all tables in schema public to ${role}; grant usage on all sequences in schema public to ${role}`);
    await db.close();

    const next = [...core, { id: core.length + 1, name: `${String(core.length + 1).padStart(4, "0")}_more`, sql: "create table more_things (id int)", breaksOlder: false }];
    await expect(openDb(rw.toString(), { migrations: next })).rejects.toThrow(/permission denied/);
    const app = await openDb(rw.toString(), { migrations: next, migrationUrl: owner.toString() });
    expect((await app`select max(id)::int as n from schema_migrations`)[0].n).toBe(core.length + 1);
    await app.close();
  } finally {
    await admin.unsafe(`drop database if exists ${name} with (force)`);
    await admin.unsafe(`drop role if exists ${role}`);
    await admin.close();
  }
});

test("a request that fails is reported to the extension with where and who, and the person still gets the usual 500", async () => {
  const t = await world();
  const cookie = await t.session("yuki");
  const r = await t.req("/ext/boom?secret=x", { headers: { cookie } });
  expect(r.status).toBe(500);
  expect(await r.text()).toBe("Something went wrong on our side. Try again in a moment.");
  const [user] = await t.db`select id from users where login = 'yuki'`;
  expect(t.errors).toHaveLength(1);
  expect(t.errors[0]).toMatchObject({ side: "server", where: { method: "GET", path: "/ext/boom" }, userId: Number(user.id), ws: W1 });
  expect((t.errors[0]!.error as Error).message).toBe("the route broke");
});

test("a screen's data that fails is reported with its server function; sign-in redirects, not-founds and refusals aren't", async () => {
  const t = await world();
  const cookie = await t.session("yuki");
  // Signed out, the screen sends the browser to sign in: not an error.
  expect((await callScreen(t.req, "homeData", "", {})).status).not.toBe(200);
  // A page that isn't there for this person: not an error either.
  await t.screen(cookie, "viewerData", { id: "nothere", search: {} });
  // A refusal comes back as a value: not an error.
  for (const who of ["ana", "bo", "cy"]) await t.screen(cookie, "inviteSomeone", { email: `${who}@example.com`, role: "member" });
  expect(t.errors).toEqual([]);

  t.holder.svc!.artifacts.search = async () => {
    throw new Error("the database went away");
  };
  expect(await t.screen(cookie, "homeData", {})).toEqual({ thrown: "the database went away" });
  expect(t.errors).toHaveLength(1);
  expect(t.errors[0]).toMatchObject({ side: "server", where: { fn: "homeData" }, ws: W1 });
  expect((t.errors[0]!.error as Error).message).toBe("the database went away");
});

test("the screens send their browser errors to the extension: from the app's own pages only, small, a few a minute", async () => {
  const t = await world();
  const cookie = await t.session("yuki");
  expect(((await t.screen(cookie, "shellData")) as { site: { reportErrors: boolean } }).site.reportErrors).toBe(true);
  const send = (body: unknown, headers: Record<string, string> = {}) =>
    t.req("/_errors", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json", origin: APP, "user-agent": "TestBrowser/1", ...headers } });
  const report = { name: "TypeError", message: "x is undefined", stack: "TypeError: x is undefined\n    at render (http://localhost:8787/assets/main-abc.js:1:200)", path: "/p/Plans?q=salaries" };

  // Signed out too (the sign-in page can break), without the page's query.
  expect((await send(report)).status).toBe(204);
  expect(t.errors).toHaveLength(1);
  expect(t.errors[0]).toMatchObject({ side: "browser", where: { path: "/p/Plans" }, userId: null, userAgent: "TestBrowser/1" });
  const err = t.errors[0]!.error as Error;
  expect([err.name, err.message, err.stack]).toEqual(["TypeError", "x is undefined", report.stack]);

  // Not from another site, not too big, not without a message.
  expect((await send(report, { origin: "https://elsewhere.example" })).status).toBe(403);
  expect((await send({ ...report, stack: "s".repeat(20_000) })).status).toBe(413);
  expect((await send({ path: "/" })).status).toBe(400);
  expect(t.errors).toHaveLength(1);

  // Ten a minute from one person.
  const statuses: number[] = [];
  for (let i = 0; i < 11; i++) statuses.push((await send({ ...report, message: `boom ${i}` }, { cookie })).status);
  expect(statuses.filter((s) => s === 204)).toHaveLength(10);
  expect(statuses.at(-1)).toBe(429);
  expect(t.errors.at(-1)!.userId).not.toBeNull();
});

test("without onError the screens don't send their errors and the app takes none", async () => {
  const t = await world({}, { noErrors: true });
  const cookie = await t.session("yuki");
  expect(((await t.screen(cookie, "shellData")) as { site: { reportErrors: boolean } }).site.reportErrors).toBe(false);
  const r = await t.req("/_errors", { method: "POST", body: JSON.stringify({ message: "x" }), headers: { "content-type": "application/json", origin: APP } });
  expect(r.status).toBe(404);
});
