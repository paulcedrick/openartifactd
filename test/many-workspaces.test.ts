// WORKSPACES=many: people make workspaces, switch between them, open pages across them and join by invite. With
// the setting off (the default), none of it shows.

import { expect, test } from "bun:test";
import { APP, callScreen, json, screenResult, setup } from "./helpers.ts";
import { FIRST_WORKSPACE as W1, Workspaces, type WorkspaceId } from "../src/workspaces.ts";

type Ctx = Awaited<ReturnType<typeof setup>>;
type Shell = { workspace: { current: string | null; list: { id: number; name: string }[] } | null };

const form = (fields: Record<string, string>, cookie?: string): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", origin: APP, ...(cookie ? { cookie } : {}) },
  body: new URLSearchParams(fields).toString(),
});

function helpers(t: Ctx) {
  const screen = <T = Record<string, unknown>>(cookie: string, name: string, data?: unknown) => callScreen(t.req, name, cookie, data).then((r) => screenResult<T>(r));
  const shell = async (cookie: string) => ((await screen(cookie, "keysData")) as { shell: Shell }).shell;
  const titles = async (cookie: string) => {
    const html = (await (await t.req("/everything", { headers: { cookie } })).text()).replaceAll("<!-- -->", "");
    return ["alpha-page", "beta-page"].filter((x) => html.includes(x));
  };
  return { screen, shell, titles };
}

test("with one workspace (the default), nothing about workspaces shows and none can be made", async () => {
  const t = await setup();
  const { screen, shell } = helpers(t);
  const cookie = await t.session("yuki");
  expect((await shell(cookie)).workspace).toBeNull();
  expect(await (await t.req("/everything", { headers: { cookie } })).text()).not.toContain("Switch workspace");
  expect((await t.req("/workspaces/new", { headers: { cookie } })).status).toBe(404);
  expect((await t.req("/settings/workspace", { headers: { cookie } })).status).toBe(404);
  expect(await screen(cookie, "createWorkspace", { name: "Sneaky" })).not.toEqual({ ok: true });
  expect(await t.db`select id::int as id from workspaces`).toEqual([{ id: W1 }]);
});

test("someone new on a server with many workspaces makes one, owns it and works in it", async () => {
  const t = await setup({ WORKSPACES: "many" });
  const { screen, shell } = helpers(t);
  const cookie = await t.session("ana", { subject: "1" });
  const [ana] = await t.db`select id::int as id from users where login = 'ana'`;
  expect(await t.db`select 1 from memberships where user_id = ${ana.id}`).toEqual([]);
  const first = await t.req("/everything", { headers: { cookie } });
  expect(first.headers.get("location")).toContain("/workspaces/new");
  // Until then the header offers nothing that would only bounce back here.
  const making = await (await t.req("/workspaces/new", { headers: { cookie } })).text();
  expect(making).toContain("Make your workspace");
  expect(making).not.toContain('aria-label="Search pages"');
  expect(making).not.toContain('href="/everything"');

  expect(await screen(cookie, "createWorkspace", { name: "Design team" })).toEqual({ ok: true });
  expect(await t.db`select w.name, w.slug, m.role from memberships m join workspaces w on w.id = m.workspace_id where m.user_id = ${ana.id}`).toEqual([
    { name: "Design team", slug: "design-team", role: "owner" },
  ]);
  expect((await t.req("/everything", { headers: { cookie } })).status).toBe(200);
  expect((await shell(cookie)).workspace).toEqual({ current: "Design team", list: [{ id: expect.any(Number), name: "Design team" }] });
});

test("one person in two workspaces switches between them, can't switch into a third, and opening a page moves them to its workspace", async () => {
  const t = await setup({ WORKSPACES: "many" });
  const { screen, shell, titles } = helpers(t);
  const cookie = await t.session("ana", { subject: "1" });
  const ana = await t.auth.upsertUser({ provider: "github", subject: "1", login: "ana", name: "Ana", avatar_url: null });
  const workspaces = new Workspaces(t.db);
  const alpha = (await workspaces.create({ name: "Alpha" }, ana.id)).id;
  const beta = (await workspaces.create({ name: "Beta" }, ana.id)).id;
  const other = await t.auth.upsertUser({ provider: "github", subject: "2", login: "bo", name: "Bo", avatar_url: null });
  const third = (await workspaces.create({ name: "Third" }, other.id)).id;
  const publish = async (ws: WorkspaceId, title: string) =>
    ((await (await t.req("/api/artifacts", json({ title, html: "<h1>x</h1>" }, (await t.auth.createKey(ws, "agent", ana.id)).key))).json()) as { id: string }).id;
  const alphaPage = await publish(alpha, "alpha-page");
  await publish(beta, "beta-page");

  expect((await shell(cookie)).workspace!.list.map((w) => w.name)).toEqual(["Alpha", "Beta"]);
  expect(await titles(cookie)).toEqual(["alpha-page"]);
  expect(await screen(cookie, "switchWorkspace", { id: beta })).toEqual({ ok: true });
  expect((await shell(cookie)).workspace!.current).toBe("Beta");
  expect(await titles(cookie)).toEqual(["beta-page"]);

  expect(await screen(cookie, "switchWorkspace", { id: third })).toEqual({ error: expect.stringContaining("aren't in") });
  expect((await shell(cookie)).workspace!.current).toBe("Beta");

  // A link to a page in Alpha, opened while in Beta, opens it and moves the session to Alpha.
  expect((await t.req(`/a/${alphaPage}`, { headers: { cookie } })).status).toBe(200);
  expect((await shell(cookie)).workspace!.current).toBe("Alpha");
  expect(await titles(cookie)).toEqual(["alpha-page"]);
});

test("inviting an email that already has an account adds the workspace when that account accepts", async () => {
  const t = await setup({ WORKSPACES: "many" });
  const workspaces = new Workspaces(t.db);
  const ana = await t.auth.upsertUser({ provider: "github", subject: "1", login: "ana", name: "Ana", avatar_url: null });
  const alpha = (await workspaces.create({ name: "Alpha" }, ana.id)).id;
  const beta = (await workspaces.create({ name: "Beta" }, ana.id)).id;
  // Bo has an email and password account in Alpha.
  const first = await t.app.accounts.invite(alpha, "bo@example.com", "member", ana);
  const bo = await t.app.accounts.acceptInvite(first.link.split("/").pop()!, { name: "Bo", password: "correct horse battery" });
  const boCookie = (await t.req("/auth/password", form({ email: "bo@example.com", password: "correct horse battery" }))).headers.getSetCookie()[0]!.split(";")[0]!;
  const caCookie = await t.session("ca", { subject: "3" });

  await expect(t.app.accounts.invite(alpha, "bo@example.com", "member", ana)).rejects.toThrow(/already in this workspace/);
  const { link } = await t.app.accounts.invite(beta, "bo@example.com", "admin", ana);
  const path = new URL(link).pathname;
  const page = await (await t.req(path, { headers: { cookie: boCookie } })).text();
  expect(page).toContain("Join Beta");
  expect(page).not.toContain('name="password"');

  expect(await (await t.req(path, form({}))).text()).toContain("Sign in as bo@example.com");
  expect(await (await t.req(path, form({}, caCookie))).text()).toContain("This invite is for bo@example.com");
  const ok = await t.req(path, form({}, boCookie));
  expect(ok.status).toBe(302);
  expect(await t.db`select workspace_id::int as ws, role from memberships where user_id = ${bo.id} order by workspace_id`).toEqual([
    { ws: alpha, role: "member" },
    { ws: beta, role: "admin" },
  ]);
  // Bo goes on in Beta, with the same session.
  const shell = ((await screenResult(await callScreen(t.req, "keysData", boCookie))) as { shell: Shell }).shell;
  expect(shell.workspace!.current).toBe("Beta");
});

test("agent names only need to be unique inside a workspace", async () => {
  const t = await setup({ WORKSPACES: "many" });
  const ana = await t.auth.upsertUser({ provider: "github", subject: "1", login: "ana", name: "Ana", avatar_url: null });
  const workspaces = new Workspaces(t.db);
  const alpha = (await workspaces.create({ name: "Alpha" }, ana.id)).id;
  const beta = (await workspaces.create({ name: "Beta" }, ana.id)).id;
  await t.auth.createKey(alpha, "claude-code", ana.id);
  await t.auth.createKey(beta, "claude-code", ana.id);
  await expect(t.auth.createKey(beta, "claude-code", ana.id)).rejects.toThrow(/already exists/);
});

test("workspace settings: owners and admins rename it and change its address; members can't", async () => {
  const t = await setup({ WORKSPACES: "many" });
  const { screen } = helpers(t);
  const anaCookie = await t.session("ana", { subject: "1" });
  const boCookie = await t.session("bo", { subject: "2" });
  const [ana, bo] = await t.db`select id::int as id from users order by id`;
  const workspaces = new Workspaces(t.db);
  const alpha = (await workspaces.create({ name: "Alpha" }, ana.id)).id;
  await workspaces.create({ name: "Taken" }, ana.id);
  await workspaces.join(alpha, bo.id, "member");
  await screen(anaCookie, "switchWorkspace", { id: alpha });

  expect(await screen(boCookie, "saveWorkspace", { name: "Mine now", slug: "mine" })).toEqual({ error: expect.stringContaining("owners and admins") });
  expect(await screen(anaCookie, "saveWorkspace", { name: "Alpha", slug: "taken" })).toEqual({ error: expect.stringContaining("taken") });
  expect(await screen(anaCookie, "saveWorkspace", { name: "Alpha Team", slug: "Not An Address" })).toEqual({ error: expect.stringContaining("lowercase") });
  expect(await screen(anaCookie, "saveWorkspace", { name: "Alpha Team", slug: "alpha-team" })).toEqual({ ok: true });
  expect(await t.db`select name, slug from workspaces where id = ${alpha}`).toEqual([{ name: "Alpha Team", slug: "alpha-team" }]);
});
