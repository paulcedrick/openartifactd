// People and keys inside a workspace: who may change roles, remove people and revoke agents, and what removing
// someone does. Calls go through the screen functions over HTTP, as the people and API keys screens make them.

import { expect, test } from "bun:test";
import { callScreen, json, screenResult, setup } from "./helpers.ts";
import { FIRST_WORKSPACE as W1, Workspaces } from "../src/workspaces.ts";
import type { User } from "../src/auth.ts";

type Ctx = Awaited<ReturnType<typeof setup>>;
type Person = { cookie: string; user: User };
type Shell = { user: { admin: boolean; manage: boolean } };
type PeopleView = { admin: boolean; shell: Shell; people?: { id: number; role: string; adminBy: string | null }[]; removed?: { id: number }[] };

const form = (fields: Record<string, string>): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://localhost:8787" },
  body: new URLSearchParams(fields).toString(),
});
const flash = (r: Response) => decodeURIComponent(r.headers.getSetCookie().find((c) => c.startsWith("oa_login_error="))?.split(";")[0]?.split("=")[1] ?? "");

async function person(t: Ctx, login: string, subject: string): Promise<Person> {
  const cookie = await t.session(login, { subject });
  const user = await t.auth.upsertUser({ provider: "github", subject, login, name: login, avatar_url: null });
  return { cookie, user };
}

/** Workspace 1 with Ana, its only admin, and Sam, a member. ADMIN_USERS names someone else, so nobody is an admin by being first. */
async function team(env: Record<string, string> = { ADMIN_USERS: "boss" }) {
  const t = await setup(env);
  const ana = await person(t, "ana", "1");
  const sam = await person(t, "sam", "2");
  await t.db`update users set role = 'admin' where id = ${ana.user.id}`;
  await t.db`update memberships set role = 'admin' where user_id = ${ana.user.id}`;
  const screen = <T = Record<string, unknown>>(who: Person, name: string, data?: unknown) => callScreen(t.req, name, who.cookie, data).then((r) => screenResult<T>(r));
  const signedIn = async (cookie: string) => (await t.req("/everything", { headers: { cookie } })).status === 200;
  const works = async (key: string) => (await t.req("/api/artifacts", { headers: { authorization: `Bearer ${key}` } })).status !== 401;
  const members = () => t.db`select user_id::int as id, role, removed_at is not null as removed from memberships where workspace_id = ${W1} order by user_id`;
  return { ...t, ana, sam, screen, signedIn, works, members };
}

test("a member sees no people controls and can't change, remove or add back anyone", async () => {
  const t = await team();
  const lee = await person(t, "lee", "3");
  await t.db`update memberships set removed_at = now() where user_id = ${lee.user.id}`;
  const before = await t.members();

  const view = (await t.screen(t.sam, "peopleData")) as PeopleView;
  expect(view.admin).toBe(false);
  expect(view.people).toBeUndefined();
  expect(view.shell.user.manage).toBe(false);
  expect(((await t.screen(t.ana, "peopleData")) as PeopleView).people!.map((p) => p.id)).toEqual([t.ana.user.id, t.sam.user.id]);

  for (const [name, data] of [
    ["setPersonRole", { id: t.ana.user.id, role: "member" }],
    ["setPersonRole", { id: t.sam.user.id, role: "admin" }],
    ["removePerson", { id: t.ana.user.id }],
    ["addPersonBack", { id: lee.user.id }],
  ] as const) {
    const r = await t.screen(t.sam, name, data);
    expect(r).not.toEqual({ ok: true });
  }
  expect(await t.members()).toEqual(before);
});

test("only an admin or the person who connected an agent can revoke it", async () => {
  const t = await team();
  const anaKey = (await t.auth.createKey(W1, "ana-agent", t.ana.user.id)).key;
  const samKey = (await t.auth.createKey(W1, "sam-agent", t.sam.user.id)).key;
  const samOther = (await t.auth.createKey(W1, "sam-other", t.sam.user.id)).key;
  const ids = Object.fromEntries((await t.db`select label, id::int as id from api_keys`).map((k: { label: string; id: number }) => [k.label, k.id]));

  // The API keys screen offers Revoke only where it works.
  const { keys } = (await t.screen(t.sam, "keysData")) as { keys: { label: string; can_revoke: boolean }[] };
  expect(Object.fromEntries(keys.map((k) => [k.label, k.can_revoke]))).toEqual({ "ana-agent": false, "sam-agent": true, "sam-other": true });

  expect(await t.screen(t.sam, "revokeKey", { id: ids["ana-agent"] })).toEqual({ error: expect.stringContaining("Only an admin") });
  expect(await t.works(anaKey)).toBe(true);

  expect(await t.screen(t.sam, "revokeKey", { id: ids["sam-agent"] })).toEqual({ ok: true });
  expect(await t.works(samKey)).toBe(false);

  expect(await t.screen(t.ana, "revokeKey", { id: ids["sam-other"] })).toEqual({ ok: true });
  expect(await t.works(samOther)).toBe(false);
});

test("someone removed is signed out at their next request, their agents stop, their pages stay, and they can be added back", async () => {
  const t = await team();
  const samKey = (await t.auth.createKey(W1, "sam-agent", t.sam.user.id)).key;
  const page = (await (await t.req("/api/artifacts", json({ title: "Sam's notes", html: "<h1>notes</h1>" }, samKey))).json()) as { id: string };
  expect(await t.signedIn(t.sam.cookie)).toBe(true);

  expect(await t.screen(t.ana, "removePerson", { id: t.sam.user.id })).toEqual({ ok: true });

  expect(await t.signedIn(t.sam.cookie)).toBe(false);
  expect(await t.works(samKey)).toBe(false);
  const [kept] = await t.db`select title from artifacts where id = ${page.id}`;
  expect(kept?.title).toBe("Sam's notes");
  // Signing in again with GitHub doesn't bring them back.
  const again = await t.session("sam", { subject: "2" });
  expect(await t.signedIn(again)).toBe(false);
  const view = (await t.screen(t.ana, "peopleData")) as PeopleView;
  expect(view.people!.map((p) => p.id)).toEqual([t.ana.user.id]);
  expect(view.removed!.map((p) => p.id)).toEqual([t.sam.user.id]);

  expect(await t.screen(t.ana, "addPersonBack", { id: t.sam.user.id })).toEqual({ ok: true });
  expect(await t.signedIn(await t.session("sam", { subject: "2" }))).toBe(true);
  expect(await t.members()).toEqual([
    { id: t.ana.user.id, role: "admin", removed: false },
    { id: t.sam.user.id, role: "member", removed: false },
  ]);
});

test("someone removed can't sign in with their email and password", async () => {
  const t = await team();
  const { link } = await t.app.accounts.invite(W1, "lee@example.com", "member", t.ana.user);
  await t.app.accounts.acceptInvite(link.split("/").pop()!, { name: "Lee", password: "correct horse battery" });
  const [lee] = await t.db`select id::int as id from users where login = 'lee@example.com'`;
  const signIn = () => t.req("/auth/password", form({ email: "lee@example.com", password: "correct horse battery" }));
  expect((await signIn()).headers.get("location")).toBe("/");

  await t.app.accounts.removePerson(W1, { user: t.ana.user, role: "admin" }, lee.id);
  const r = await signIn();
  expect(flash(r)).toContain("removed you");
  // A new invite says to add them back instead.
  await expect(t.app.accounts.invite(W1, "lee@example.com", "member", t.ana.user)).rejects.toThrow(/Add them back/);
});

test("the last owner and the last admin keep their role, and only an owner makes, changes or removes an owner", async () => {
  const t = await team();
  const { accounts } = t.app;
  await expect(accounts.setRole(W1, { user: t.ana.user, role: "admin" }, t.ana.user.id, "member")).rejects.toThrow(/last admin/);

  const workspaces = new Workspaces(t.db);
  const mal = (await person(t, "mal", "5")).user;
  const pat = (await person(t, "pat", "6")).user;
  const w2 = (await workspaces.create({ name: "Two", slug: "two" }, mal.id)).id;
  await workspaces.join(w2, pat.id, "admin");
  const asMal = { user: mal, role: "owner" as const };
  const asPat = { user: pat, role: "admin" as const };

  await expect(accounts.setRole(w2, asMal, mal.id, "admin")).rejects.toThrow(/last owner/);
  await expect(accounts.setRole(w2, asPat, mal.id, "member")).rejects.toThrow(/Only an owner/);
  await expect(accounts.removePerson(w2, asPat, mal.id)).rejects.toThrow(/Only an owner/);
  await expect(accounts.setRole(w2, asPat, pat.id, "owner")).rejects.toThrow(/Only an owner/);

  // With a second owner, the first can step down.
  await accounts.setRole(w2, asMal, pat.id, "owner");
  await accounts.setRole(w2, asMal, mal.id, "member");
  const roles = await t.db`select user_id::int as id, role from memberships where workspace_id = ${w2} order by user_id`;
  expect(roles).toEqual([
    { id: mal.id, role: "member" },
    { id: pat.id, role: "owner" },
  ]);
});

test("ADMIN_USERS and the first person stay server admins, and admins of workspace 1 that the people screen can't demote", async () => {
  const t = await team();
  const boss = await person(t, "boss", "9");
  const view = (await t.screen(boss, "peopleData")) as PeopleView;
  expect(view.admin).toBe(true);
  expect(view.shell.user).toMatchObject({ admin: true, manage: true });
  expect(view.people!.find((p) => p.id === boss.user.id)).toMatchObject({ role: "admin", adminBy: "list" });
  expect(await t.screen(t.ana, "setPersonRole", { id: boss.user.id, role: "member" })).toEqual({ error: expect.stringContaining("ADMIN_USERS") });
  expect(await t.screen(t.ana, "removePerson", { id: boss.user.id })).toEqual({ error: expect.stringContaining("ADMIN_USERS") });

  // Without ADMIN_USERS, the first person who signed in.
  const u = await team({});
  expect(await u.screen(u.sam, "setPersonRole", { id: u.ana.user.id, role: "member" })).not.toEqual({ ok: true });
  await u.db`update users set role = 'member' where id = ${u.ana.user.id}`;
  await u.db`update memberships set role = 'member' where user_id = ${u.ana.user.id}`;
  expect(((await u.screen(u.ana, "peopleData")) as PeopleView).shell.user).toMatchObject({ admin: true, manage: true });
  await u.db`update users set role = 'admin' where id = ${u.sam.user.id}`;
  await u.db`update memberships set role = 'admin' where user_id = ${u.sam.user.id}`;
  expect(await u.screen(u.sam, "setPersonRole", { id: u.ana.user.id, role: "member" })).toEqual({ error: expect.stringContaining("first person") });
});

test("in workspace 1, making someone an admin makes them a server admin, and making them a member again takes it away", async () => {
  const t = await team();
  const shell = async () => ((await t.screen(t.sam, "peopleData")) as PeopleView).shell.user;
  expect(await t.screen(t.ana, "setPersonRole", { id: t.sam.user.id, role: "admin" })).toEqual({ ok: true });
  expect(await shell()).toMatchObject({ admin: true, manage: true });
  expect(await t.screen(t.ana, "setPersonRole", { id: t.sam.user.id, role: "member" })).toEqual({ ok: true });
  expect(await shell()).toMatchObject({ admin: false, manage: false });
});

test("an admin invited into another workspace is not a server admin", async () => {
  const t = await team();
  const w2 = (await new Workspaces(t.db).create({ name: "Two", slug: "two" }, t.ana.user.id)).id;
  const { link } = await t.app.accounts.invite(w2, "kim@example.com", "admin", t.ana.user);
  const kim = await t.app.accounts.acceptInvite(link.split("/").pop()!, { name: "Kim", password: "correct horse battery" });
  expect(kim.admin).toBe(false);
  const [m] = await t.db`select role from memberships where user_id = ${kim.id}`;
  expect(m.role).toBe("admin");
});
