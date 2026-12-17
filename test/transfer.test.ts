// Export and import (src/transfer.ts): a workspace leaves one server as a file and arrives on another whole, an
// import stopped halfway carries on without doubling anything, and only a workspace's owners and admins can do either.

import { afterEach, expect, test } from "bun:test";
import { APP, contentHost, json, setup } from "./helpers.ts";
import { makeViewToken } from "../src/crypto.ts";
import { makeStorage } from "../src/storage.ts";
import { FIRST_WORKSPACE as W1, Workspaces, type WorkspaceId } from "../src/workspaces.ts";
import type { Extension } from "../src/extension.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const tokenOf = (cookie: string) => () => cookie.slice(cookie.indexOf("=") + 1);
// A real PNG header, so a file that is changed on the way can't pass as the same.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3, 250, 251, 252, 253, 254, 255]);

async function server(env: Record<string, string> = {}, extension?: Extension) {
  const t = await setup(env, { extension });
  cleanups.push(() => t.app.docs.close());
  const storage = makeStorage(t.cfg.storage);
  /** A person signed in, with this role in workspace 1. */
  const person = async (login: string, subject: string, role: "owner" | "admin" | "member", email?: string) => {
    const cookie = await t.session(login, { subject, email });
    await t.db`insert into memberships (workspace_id, user_id, role) select ${W1}, id, ${role} from users where login = ${login}
               on conflict (workspace_id, user_id) do update set role = excluded.role`;
    return cookie;
  };
  const api = async (path: string, body: unknown, key: string) => {
    const r = await t.req(path, json(body, key));
    expect(r.status).toBeLessThan(300);
    return (await r.json()) as Record<string, unknown> & { id: string };
  };
  const exportOf = (cookie: string) => t.req("/api/export", { headers: { cookie } });
  /** Imports an export file the way the Import screen does: one request per version or image, with its artifact. */
  const importFile = async (cookie: string, gz: Uint8Array) => {
    const lines = new TextDecoder().decode(Bun.gunzipSync(gz as Uint8Array<ArrayBuffer>)).split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const header = lines[0];
    let artifact: unknown = null;
    const out: { status: number; body: Record<string, unknown> }[] = [];
    for (const l of lines.slice(1)) {
      if (l.type === "artifact") artifact = l;
      if (l.type !== "version" && l.type !== "image" && l.type !== "memory") continue;
      const body = l.type === "memory" ? { source: header.source, memory: l } : { source: header.source, artifact, item: l };
      const r = await t.req("/api/import", { method: "POST", headers: { cookie, origin: APP, "content-type": "application/json" }, body: JSON.stringify(body) });
      out.push({ status: r.status, body: (await r.json()) as Record<string, unknown> });
    }
    return out;
  };
  const served = async (id: string, version: number, path = "index.html") => {
    const r = await t.req(`/t/${makeViewToken(t.cfg.secret, id, version)}/${path}`, { host: contentHost(id), headers: { "sec-fetch-dest": "empty", accept: "*/*" } });
    return r.status === 200 ? new Uint8Array(await r.arrayBuffer()) : r.status;
  };
  return { ...t, storage, person, api, exportOf, importFile, served };
}

/** Workspace 1 of a server, with a page of three versions and an image, a deck with a comment, and a doc with an image and a comment. */
async function filled() {
  const t = await server();
  const admin = await t.person("ana", "1", "admin", "ana@example.com");
  const key = (await t.auth.createKey(W1, "claude-code-ana", null)).key;
  const other = (await t.auth.createKey(W1, "hermes", null)).key;
  const files = (n: number) => [
    { path: "index.html", content: `<title>Costs</title><h1>Costs v${n}</h1><img src="img/chart.png">` },
    { path: "img/chart.png", content: Buffer.from(PNG).toString("base64"), encoding: "base64" },
  ];
  const page = await t.api("/api/artifacts", { title: "Costs", project: "cloud", tags: ["managed-cloud", "costs"], note: "First go", files: files(1) }, key);
  await t.api(`/api/artifacts/${page.id}/versions`, { note: "Yearly prices", files: files(2) }, key);
  await t.api(`/api/artifacts/${page.id}/versions`, { note: "Checked", files: files(3) }, other);
  const deck = await t.api("/api/decks", { project: "cloud", html: "<section><h1>Launch</h1></section><section><h2>Pricing</h2></section>" }, key);
  const slides = ((await (await t.req(`/api/decks/${deck.id}`, { headers: { authorization: `Bearer ${key}` } })).json()) as { slides: { id: string }[] }).slides;
  await t.api(`/api/decks/${deck.id}/comments`, { slide: slides[1]!.id, markdown: "Is Team $29?" }, other);
  const doc = await t.api("/api/docs", { markdown: "# Notes\n\nExport lands in 0.27.0.", project: "cloud" }, key);
  const f = new FormData();
  f.set("file", new File([PNG], "pic.png", { type: "image/png" }));
  const image = ((await (await t.req(`/api/docs/${doc.id}/files`, { method: "POST", body: f, headers: { cookie: admin, origin: APP } })).json()) as { url: string }).url;
  const blocks = ((await (await t.req(`/api/docs/${doc.id}`, { headers: { authorization: `Bearer ${key}` } })).json()) as { blocks: { id: string }[] }).blocks;
  await t.api(`/api/docs/${doc.id}/edits`, { ops: [{ op: "insert", after: blocks[1]!.id, markdown: `![Chart](${image})` }] }, key);
  await t.api(`/api/docs/${doc.id}/save`, { note: "With the chart" }, key);
  await t.api(`/api/docs/${doc.id}/comments`, { block: blocks[1]!.id, markdown: "Check the version" }, other);
  const before = {
    pages: await t.db`select id, kind, title, summary, project, tags, latest_version, created_at, updated_at from artifacts order by id`,
    versions: await t.db`select artifact_id, version, note, total_bytes, created_at, (select label from api_keys k where k.id = published_by_key) as agent from versions order by 1, 2`,
  };
  return { t, admin, key, ids: { page: page.id, deck: deck.id, doc: doc.id }, image, before };
}

test("a workspace exported from one server and imported on another arrives whole: ids, versions, files, agents, comments and doc images", async () => {
  const { t: old, admin, ids, image, before } = await filled();
  const res = await old.exportOf(admin);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="openartifactd-main-\d{4}-\d{2}-\d{2}\.ndjson\.gz"$/);
  const gz = new Uint8Array(await res.arrayBuffer());

  // A new server: a fresh database and storage, where Ana is admin of a workspace that has nothing yet.
  const t = await server();
  const ana = await t.person("ana", "1", "admin");
  const results = await t.importFile(ana, gz);
  expect(results.every((r) => r.status === 200 && r.body.status === "added" && r.body.renamed === false)).toBe(true);
  // 3 page versions, the deck, 2 doc versions and the doc's image.
  expect(results).toHaveLength(7);

  expect(await t.db`select id, kind, title, summary, project, tags, latest_version, created_at, updated_at from artifacts order by id`).toEqual(before.pages);
  expect(await t.db`select artifact_id, version, note, total_bytes, created_at, (select label from api_keys k where k.id = published_by_key) as agent from versions order by 1, 2`).toEqual(before.versions);
  // Every file of every version comes back byte for byte.
  for (const v of [1, 2, 3]) {
    expect(new TextDecoder().decode((await t.served(ids.page, v)) as Uint8Array)).toContain(`Costs v${v}`);
    expect(await t.served(ids.page, v, "img/chart.png")).toEqual(PNG);
  }
  // The agents keep their names, as keys that can't be used here.
  expect(await t.db`select label, revoked_at is not null as revoked from api_keys order by label`).toEqual([
    { label: "claude-code-ana", revoked: true },
    { label: "hermes", revoked: true },
  ]);
  // The deck's comment and the doc's text, comment and image.
  const reader = (await t.auth.createKey(W1, "reader", null)).key;
  const read = async (path: string) => (await t.req(path, { headers: { authorization: `Bearer ${reader}` } })).text();
  expect(await read(`/api/decks/${ids.deck}/comments`)).toContain("Is Team $29?");
  expect(await read(`/api/docs/${ids.doc}`)).toContain("Export lands in 0.27.0.");
  expect(await read(`/api/docs/${ids.doc}/comments`)).toContain("Check the version");
  const imagePath = new URL(image).pathname;
  expect((await t.req(imagePath, { headers: { cookie: ana } })).status).toBe(200);
  expect(new Uint8Array(await (await t.req(imagePath, { headers: { cookie: ana } })).arrayBuffer())).toEqual(PNG);
});

test("project memory travels with the workspace: notebooks, forgotten ones, every change and who made it", async () => {
  const old = await server();
  const admin = await old.person("ana", "1", "admin", "ana@example.com");
  const key = (await old.auth.createKey(W1, "claude-code-ana", null)).key;
  const put = async (name: string, text: string, h: Record<string, string>) => {
    const r = await old.req(`/api/projects/cloud/memory/${name}`, { method: "PUT", headers: { authorization: `Bearer ${key}`, "content-type": "text/markdown", ...h }, body: text });
    expect(r.status).toBeLessThan(300);
    return r.headers.get("etag")!;
  };
  await put("MEMORY.md", "# cloud\n- [Deploy](deploy.md): deploys\n- [Old](old.md): old\n", { "if-none-match": "*" });
  const v = await put("deploy.md", "---\nname: Deploy\ndescription: Read before deploying\n---\n- Coolify.\n", { "if-none-match": "*" });
  await put("deploy.md", "---\nname: Deploy\ndescription: Read before deploying\n---\n- Coolify, eu-west.\n", { "if-match": v });
  const o = await put("old.md", "---\nname: Old\ndescription: Old notes\n---\n- Stale.\n", { "if-none-match": "*" });
  await old.req("/api/projects/cloud/memory/old.md", { method: "DELETE", headers: { authorization: `Bearer ${key}`, "if-match": o, "content-type": "application/json" }, body: JSON.stringify({ reason: "Stale" }) });
  const shape = (db: typeof old.db) => db`
    select n.project, n.name, n.title, n.text, n.version, n.created_at, n.forgotten_reason, n.index_line,
           (select label from api_keys k where k.id = n.updated_by_key) as by,
           (select array_agg(c.kind || ':' || coalesce((select label from api_keys k where k.id = c.by_key), '-') order by c.created_at, c.id) from memory_changes c where c.notebook_id = n.id) as changes
    from memory_notebooks n order by n.name`;
  const before = await shape(old.db);

  const gz = new Uint8Array(await (await old.exportOf(admin)).arrayBuffer());
  const header = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(gz)).split("\n")[0]!);
  // Releases before memory refuse a version 2 file with "update this server", rather than failing halfway.
  expect([header.version, header.notebooks]).toEqual([2, 3]);

  const t = await server();
  const ana = await t.person("ana", "1", "admin");
  expect((await t.importFile(ana, gz)).map((r) => [r.status, r.body.status])).toEqual([[200, "added"], [200, "added"], [200, "added"]]);
  expect(await shape(t.db)).toEqual(before);
  expect((await t.importFile(ana, gz)).every((r) => r.body.status === "already")).toBe(true);
  expect(await t.db`select count(*)::int as n from memory_changes`).toEqual([{ n: before.reduce((s: number, r: { changes: string[] }) => s + r.changes.length, 0) }]);
});

test("importing the same file again adds nothing, and an import stopped halfway carries on where it stopped", async () => {
  const { t: old, admin } = await filled();
  const gz = new Uint8Array(await (await old.exportOf(admin)).arrayBuffer());
  const t = await server();
  const ana = await t.person("ana", "1", "owner");

  // The first three requests only: the page's three versions.
  const lines = new TextDecoder().decode(Bun.gunzipSync(gz)).split("\n").filter(Boolean);
  const half = Bun.gzipSync(new TextEncoder().encode(lines.slice(0, 5).join("\n")));
  expect((await t.importFile(ana, half)).map((r) => r.body.status)).toEqual(["added", "added", "added"]);

  const rest = await t.importFile(ana, gz);
  expect(rest.map((r) => r.body.status)).toEqual(["already", "already", "already", "added", "added", "added", "added"]);
  const again = await t.importFile(ana, gz);
  expect(again.every((r) => r.body.status === "already")).toBe(true);
  expect(await t.db`select count(*)::int as n from artifacts`).toEqual([{ n: 3 }]);
  expect(await t.db`select count(*)::int as n from versions`).toEqual([{ n: 6 }]);
  expect(await t.db`select count(*)::int as n from deck_comments`).toEqual([{ n: 1 }]);
});

test("imported into another workspace on the same server, artifacts get new ids, the same ones each time, and the originals are untouched", async () => {
  const { t, admin, ids, before } = await filled();
  const gz = new Uint8Array(await (await t.exportOf(admin)).arrayBuffer());
  const [ana] = await t.db`select id::int as id from users where login = 'ana'`;
  const copy = (await new Workspaces(t.db).create({ name: "Copy" }, ana.id)).id as WorkspaceId;
  await t.auth.switchWorkspace(tokenOf(admin), copy);

  const first = await t.importFile(admin, gz);
  expect(first.every((r) => r.status === 200 && r.body.status === "added" && r.body.renamed === true)).toBe(true);
  const newIds = [...new Set(first.map((r) => r.body.id as string))];
  expect(newIds).toHaveLength(3);
  expect(newIds.some((id) => Object.values(ids).includes(id))).toBe(false);
  expect((await t.importFile(admin, gz)).map((r) => r.body)).toEqual(first.map((r) => ({ ...r.body, status: "already" })));

  // The copy's doc points its image at its own id, and the original is as it was.
  const doc = first[4]!.body.id as string;
  const reader = (await t.auth.createKey(copy, "reader", null)).key;
  const markdown = ((await (await t.req(`/api/docs/${doc}`, { headers: { authorization: `Bearer ${reader}` } })).json()) as { markdown: string }).markdown;
  expect(markdown).toContain(`/docs/${doc}/files/`);
  expect(markdown).not.toContain(`/docs/${ids.doc}/files/`);
  // Its saved versions too, which the history shows.
  const saved = new TextDecoder().decode((await t.storage.get(`a/${doc}/v2/index.md`))!);
  expect(saved).toContain(`/docs/${doc}/files/`);
  expect(saved).not.toContain(`/docs/${ids.doc}/files/`);
  expect(await t.db`select id, kind, title, summary, project, tags, latest_version, created_at, updated_at from artifacts where workspace_id = ${W1} order by id`).toEqual(before.pages);
  expect(await t.db`select count(*)::int as n from versions where workspace_id = ${W1}`).toEqual([{ n: before.versions.length }]);
});

test("only the workspace's owners and admins can export or import; members, agents and visitors are refused", async () => {
  const { t, admin, key } = await filled();
  const gz = new Uint8Array(await (await t.exportOf(admin)).arrayBuffer());
  const member = await t.person("bo", "2", "member");

  expect((await t.exportOf(member)).status).toBe(403);
  expect((await t.req("/api/export", { headers: { authorization: `Bearer ${key}` } })).status).toBe(401);
  expect((await t.req("/api/export")).status).toBe(401);

  await t.db`delete from artifacts`;
  expect((await t.importFile(member, gz)).map((r) => r.status)).toEqual(Array(7).fill(403));
  const asAgent = await t.req("/api/import", { ...json({}, key) });
  expect(asAgent.status).toBe(401);
  expect(await t.db`select count(*)::int as n from artifacts`).toEqual([{ n: 0 }]);
});

test("an import can't write outside its artifact's folder or take a type the server wouldn't publish", async () => {
  const { t, admin } = await filled();
  const gz = new Uint8Array(await (await t.exportOf(admin)).arrayBuffer());
  const lines = new TextDecoder().decode(Bun.gunzipSync(gz)).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const fresh = await server();
  const ana = await fresh.person("ana", "1", "admin");
  const post = (item: unknown) =>
    fresh.req("/api/import", { method: "POST", headers: { cookie: ana, origin: APP, "content-type": "application/json" }, body: JSON.stringify({ source: lines[0].source, artifact: lines[1], item }) });

  const version = lines[2];
  for (const path of ["../../victim/v1/index.html", "/etc/passwd", "run.exe"]) {
    const r = await post({ ...version, files: [...version.files, { path, data: "aGk=" }] });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toContain("Bad file path");
  }
  expect(await fresh.db`select count(*)::int as n from artifacts`).toEqual([{ n: 0 }]);
  expect(await fresh.storage.list("a/")).toEqual([]);
});

test("the server's storage limit refuses an import with its reason, and nothing is written", async () => {
  const { t: old, admin } = await filled();
  const gz = new Uint8Array(await (await old.exportOf(admin)).arrayBuffer());
  const t = await server({}, { name: "small", limits: { check: async (_ws, a) => (a.kind === "storage.add" && a.bytes > 10 ? { ok: false, reason: "This workspace is full." } : { ok: true }) } });
  const ana = await t.person("ana", "1", "admin");
  const [first] = await t.importFile(ana, gz);
  expect(first).toEqual({ status: 403, body: { error: "This workspace is full." } });
  expect(await t.db`select count(*)::int as n from artifacts`).toEqual([{ n: 0 }]);
  expect(await t.storage.list("a/")).toEqual([]);
});
