// Deleting pages, old versions and workspaces, and the usage screen that counts what a workspace holds.

import { afterEach, expect, test } from "bun:test";
import { APP, callScreen, contentHost, json, screenResult, setup } from "./helpers.ts";
import { makeViewToken } from "../src/crypto.ts";
import { makeStorage } from "../src/storage.ts";
import { Artifacts } from "../src/artifacts.ts";
import { FIRST_WORKSPACE as W1, Workspaces, type WorkspaceId } from "../src/workspaces.ts";

/** Reads the session token out of a cookie header, for switching a session's workspace directly. */
const tokenOf = (cookie: string) => () => cookie.slice(cookie.indexOf("=") + 1);

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function world(env: Record<string, string> = {}) {
  const t = await setup(env);
  cleanups.push(() => t.app.docs.close());
  const storage = makeStorage(t.cfg.storage);
  const screen = <T = Record<string, unknown>>(cookie: string, name: string, data?: unknown) => callScreen(t.req, name, cookie, data).then((r) => screenResult<T>(r));
  const del = (path: string, auth: { key?: string; cookie?: string }) =>
    t.req(path, { method: "DELETE", headers: auth.key ? { authorization: `Bearer ${auth.key}` } : { cookie: auth.cookie!, origin: APP } });
  const publish = async (key: string, title: string, files: Record<string, string> = { "index.html": `<h1>${title}</h1>` }) => {
    const r = await t.req("/api/artifacts", json({ title, files: Object.entries(files).map(([path, content]) => ({ path, content })) }, key));
    return ((await r.json()) as { id: string }).id;
  };
  const republish = (key: string, id: string, html: string) => t.req(`/api/artifacts/${id}/versions`, json({ html }, key));
  const mcp = async (key: string, name: string, args: Record<string, unknown>) => {
    const r = await t.req("/mcp", json({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, key));
    return ((await r.json()) as { result: { isError?: boolean; content: { text: string }[] } }).result;
  };
  const image = async (cookie: string, doc: string, bytes: string) => {
    const f = new FormData();
    f.set("file", new File([bytes], "pic.png", { type: "image/png" }));
    const r = await t.req(`/api/docs/${doc}/files`, { method: "POST", body: f, headers: { cookie, origin: APP } });
    return new URL(((await r.json()) as { url: string }).url).pathname;
  };
  const files = async (...ids: string[]) => (await Promise.all(ids.map((id) => storage.list(`a/${id}/`)))).flat();
  const served = (id: string, version: number) => t.req(`/t/${makeViewToken(t.cfg.secret, id, version)}/index.html`, { host: contentHost(id) });
  return { ...t, storage, screen, del, publish, republish, mcp, image, files, served };
}

test("deleting a page removes its rows and every file it had, and it is gone everywhere", async () => {
  const t = await world();
  const key = await t.apiKey("agent");
  const id = await t.publish(key, "Old plan", { "index.html": "<h1>v1</h1>", "app.css": "h1{}" });
  await t.republish(key, id, "<h1>v2</h1>");
  const keep = await t.publish(key, "Keep me");
  expect((await t.files(id)).map((f) => f.key)).toEqual([`a/${id}/v1/app.css`, `a/${id}/v1/index.html`, `a/${id}/v2/index.html`]);

  const r = await t.del(`/api/artifacts/${id}`, { key });
  expect(r.status).toBe(200);
  expect(await t.files(id)).toEqual([]);
  expect(await t.db`select 1 from artifacts where id = ${id} union all select 1 from versions where artifact_id = ${id}`).toEqual([]);
  expect((await t.req(`/api/artifacts/${id}`, { headers: { authorization: `Bearer ${key}` } })).status).toBe(404);
  expect((await t.served(id, 2)).status).toBe(404);
  // Only that page.
  expect((await t.served(keep, 1)).status).toBe(200);
  expect((await t.del(`/api/artifacts/${id}`, { key })).status).toBe(404);
});

test("deleting a doc removes its versions, live state, images and their files, and closes it for whoever has it open", async () => {
  const t = await world();
  const cookie = await t.session("yuki");
  const doc = ((await (await t.req("/api/docs", { ...json({ markdown: "# Notes\n\nhello" }), headers: { "content-type": "application/json", cookie, origin: APP } })).json()) as { id: string }).id;
  const pic = await t.image(cookie, doc, "png bytes");
  await t.app.docs.read(W1, doc); // loaded in memory, as when someone has it open
  expect((await t.files(doc)).length).toBe(3); // v1's doc.json and index.md, and the image

  expect(await t.screen(cookie, "deletePage", { id: doc })).toEqual({ ok: true });
  expect(await t.files(doc)).toEqual([]);
  expect(await t.db`select 1 from doc_states where artifact_id = ${doc} union all select 1 from doc_files where artifact_id = ${doc}`).toEqual([]);
  expect((await t.req(pic, { headers: { cookie } })).status).toBe(404);
  // The live copy went with it: the doc can't be read or edited back into existence.
  await expect(t.app.docs.read(W1, doc)).rejects.toThrow(/No doc/);
});

test("only the workspace's owners and admins, and whoever published a page, may delete it; an agent only what it published", async () => {
  const t = await world();
  const yuki = await t.session("yuki"); // the first person: an admin
  const bo = await t.session("bo", { subject: "2" });
  const [{ id: boId }] = await t.db`select id::int as id from users where login = 'bo'`;
  const yukiAgent = await t.apiKey("yuki-agent");
  const boAgent = (await t.auth.createKey(W1, "bo-agent", boId)).key;
  const yukis = await t.publish(yukiAgent, "Yuki's page");
  const bos = await t.publish(boAgent, "Bo's agent's page");
  const canDelete = async (cookie: string, id: string) => ((await t.screen(cookie, "viewerData", { id, search: {} })) as { canDelete: boolean }).canDelete;

  // Bo, a member, can't delete someone else's page, by screen or API, and isn't offered to.
  expect(await canDelete(bo, yukis)).toBe(false);
  expect(await t.screen(bo, "deletePage", { id: yukis })).toEqual({ error: expect.stringContaining("Only the workspace's owners and admins") });
  expect((await t.del(`/api/artifacts/${yukis}`, { cookie: bo })).status).toBe(403);
  // An agent can't delete another agent's page, even the agent of an admin.
  expect(await t.mcp(yukiAgent, "delete_artifact", { id: bos })).toMatchObject({ isError: true });
  expect((await t.del(`/api/artifacts/${bos}`, { key: yukiAgent })).status).toBe(403);
  expect(await t.db`select id from artifacts order by id`).toHaveLength(2);

  // Bo may delete what Bo's agent published; Yuki, an admin, may delete anything.
  expect(await canDelete(bo, bos)).toBe(true);
  expect(await canDelete(yuki, bos)).toBe(true);
  expect(await t.screen(bo, "deletePage", { id: bos })).toEqual({ ok: true });
  expect(await t.mcp(yukiAgent, "delete_artifact", { id: yukis })).toMatchObject({ content: [{ text: `Deleted ${yukis}.` }] });
  expect(await t.db`select id from artifacts`).toEqual([]);
});

test("deleting an old version keeps the others; the latest can't be deleted on its own", async () => {
  const t = await world();
  const key = await t.apiKey("agent");
  const id = await t.publish(key, "Report");
  await t.republish(key, id, "<h1>v2</h1>");
  await t.republish(key, id, "<h1>v3</h1>");

  expect((await t.del(`/api/artifacts/${id}/versions/2`, { key })).status).toBe(200);
  expect((await t.files(id)).map((f) => f.key)).toEqual([`a/${id}/v1/index.html`, `a/${id}/v3/index.html`]);
  expect((await t.db`select version from versions where artifact_id = ${id} order by version`).map((r: { version: number }) => r.version)).toEqual([1, 3]);
  expect((await t.served(id, 1)).status).toBe(200);
  expect((await t.served(id, 2)).status).toBe(404);

  const latest = await t.del(`/api/artifacts/${id}/versions/3`, { key });
  expect(latest.status).toBe(400);
  expect(((await latest.json()) as { error: string }).error).toContain("latest version");
  expect((await t.del(`/api/artifacts/${id}/versions/2`, { key })).status).toBe(404);
  expect(await t.mcp(key, "delete_artifact", { id, version: 1 })).toMatchObject({ content: [{ text: `Deleted version 1 of ${id}.` }] });
  expect((await t.files(id)).map((f) => f.key)).toEqual([`a/${id}/v3/index.html`]);
});

test("deleting a workspace deletes everything in it; only its owner can, typing its name, and never the first workspace", async () => {
  const t = await world({ WORKSPACES: "many" });
  const ana = await t.session("ana", { subject: "1" });
  const bo = await t.session("bo", { subject: "2" });
  const [a, b] = await t.db`select id::int as id from users order by id`;
  const workspaces = new Workspaces(t.db);
  const doomed = (await workspaces.create({ name: "Doomed" }, a.id)).id;
  const other = (await workspaces.create({ name: "Other" }, a.id)).id;
  await t.db`insert into memberships (workspace_id, user_id, role) values (${doomed}, ${b.id}, 'admin')`;
  const key = (await t.auth.createKey(doomed, "agent", a.id)).key;
  const page = await t.publish(key, "In doomed");
  const kept = await t.publish((await t.auth.createKey(other, "agent", a.id)).key, "In other");
  await t.auth.switchWorkspace(tokenOf(ana), doomed);
  await t.auth.switchWorkspace(tokenOf(bo), doomed);

  expect(await t.screen(bo, "deleteWorkspace", { name: "Doomed" })).toEqual({ error: "Only the workspace's owners can delete it." });
  expect(await t.screen(ana, "deleteWorkspace", { name: "doomed" })).toEqual({ error: expect.stringContaining("Type the workspace's name") });
  expect(await t.db`select 1 from workspaces where id = ${doomed}`).toHaveLength(1);

  expect(await t.screen(ana, "deleteWorkspace", { name: "Doomed" })).toEqual({ ok: true });
  expect(await t.db`select 1 from workspaces where id = ${doomed}`).toEqual([]);
  for (const table of ["artifacts", "versions", "api_keys", "memberships"]) expect(await t.db`select 1 from ${t.db(table)} where workspace_id = ${doomed}`).toEqual([]);
  expect(await t.files(page)).toEqual([]);
  expect((await t.req("/api/artifacts", { headers: { authorization: `Bearer ${key}` } })).status).toBe(401);
  // The other workspace is untouched, and Ana now works there.
  expect((await t.files(kept)).length).toBe(1);
  expect(((await t.screen(ana, "workspaceData")) as { workspace: { name: string } }).workspace.name).toBe("Other");

  // Workspace 1 can't be deleted, even by an owner of it.
  await t.db`insert into memberships (workspace_id, user_id, role) values (${W1}, ${a.id}, 'owner')`;
  await t.auth.switchWorkspace(tokenOf(ana), W1);
  expect(await t.screen(ana, "deleteWorkspace", { name: "Main" })).toEqual({ error: expect.stringContaining("can't be deleted") });
});

test("usage counts people, agents, pages and bytes, and matches a fresh count from the database and storage", async () => {
  const t = await world({ WORKSPACES: "many" });
  const ana = await t.session("ana", { subject: "1" });
  await t.session("bo", { subject: "2" });
  const [a, b] = await t.db`select id::int as id from users order by id`;
  const ws = (await new Workspaces(t.db).create({ name: "Team" }, a.id)).id;
  await t.db`insert into memberships (workspace_id, user_id) values (${ws}, ${b.id})`;
  await t.auth.switchWorkspace(tokenOf(ana), ws);
  const key = (await t.auth.createKey(ws, "agent", a.id)).key;
  await t.auth.createKey(ws, "old-agent", a.id);
  await t.db`update api_keys set revoked_at = now() where label = 'old-agent'`;
  const big = await t.publish(key, "Big", { "index.html": "<h1>big</h1>", "data.json": JSON.stringify({ rows: "x".repeat(5000) }) });
  await t.republish(key, big, "<h1>big v2</h1>");
  const small = await t.publish(key, "Small");
  const doc = ((await (await t.req("/api/docs", json({ markdown: "# Notes" }, key))).json()) as { id: string }).id;
  await t.image(ana, doc, "an image, ".repeat(30));
  // Another workspace's pages count only there.
  await t.publish(await t.apiKey("w1-agent"), "Elsewhere", { "index.html": "y".repeat(9000) });

  const usage = async () => ((await t.screen(ana, "usageData")) as { usage: { people: number; agents: number; pages: number; docs: number; versions: number; bytes: number; imageBytes: number; largest: { id: string; bytes: number }[] } }).usage;
  const stored = async (...ids: string[]) => (await t.files(...ids)).reduce((n, f) => n + f.size, 0);
  const u = await usage();
  expect(u).toMatchObject({ people: 2, agents: 1, pages: 2, docs: 1, versions: 4 });
  expect(u.bytes).toBe(await stored(big, small, doc));
  expect(u.imageBytes).toBe(300);
  expect(u.largest.map((p) => p.id)).toEqual([big, doc, small]);
  expect(u.largest[0]!.bytes).toBe(await stored(big));

  await t.del(`/api/artifacts/${big}`, { key });
  const after = await usage();
  expect(after).toMatchObject({ pages: 1, versions: 2 });
  expect(after.bytes).toBe(await stored(small, doc));
});

test("doc images from before this release are counted from storage once, at start", async () => {
  const t = await world();
  const key = await t.apiKey("agent");
  const doc = ((await (await t.req("/api/docs", json({ markdown: "# Old doc" }, key))).json()) as { id: string }).id;
  // As an older release left it: images in storage, no rows, not counted.
  await t.db`update artifacts set files_counted = false where id = ${doc}`;
  await t.storage.put(`a/${doc}/files/aaaaaaaaaaaaaaaaaaaa.png`, new Uint8Array(120), "image/png");
  await t.storage.put(`a/${doc}/files/bbbbbbbbbbbbbbbbbbbb.png`, new Uint8Array(80), "image/png");

  const artifacts = new Artifacts(t.appDb, t.storage, 1e6);
  expect(await artifacts.countDocFiles()).toBe(1);
  expect((await artifacts.usage(W1 as WorkspaceId)).imageBytes).toBe(200);
  expect(await artifacts.countDocFiles()).toBe(0);
  expect((await artifacts.usage(W1 as WorkspaceId)).imageBytes).toBe(200);
});
