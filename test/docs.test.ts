import { afterEach, expect, test } from "bun:test";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { APP, json, setup } from "./helpers.ts";
import { Docs } from "../src/docs.ts";
import { Artifacts } from "../src/artifacts.ts";
import { makeStorage } from "../src/storage.ts";
import { FRAGMENT, readBlocks } from "../src/doc-blocks.ts";
import { FIRST_WORKSPACE as W1 } from "../src/workspaces.ts";

const PLAN = "# Q1 plan\n\nGoals for the quarter, written so the team can see them.\n\nShip docs to every team by March 31.\n\nRisks are listed below.\n";

type Read = { rev: number; blocks: { id: string; type: string; hash: string; markdown: string }[]; markdown: string };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function withDoc() {
  const ctx = await setup();
  cleanups.push(() => ctx.app.docs.close());
  const key = await ctx.apiKey("claude-yuki");
  const res = await ctx.req("/api/docs", json({ markdown: PLAN, project: "roadmap", tags: ["plan"] }, key));
  expect(res.status).toBe(201);
  const { id } = (await res.json()) as { id: string };
  const read = async () => (await (await ctx.req(`/api/docs/${id}`, { headers: { authorization: `Bearer ${key}` } })).json()) as Read;
  const edit = (body: unknown) => ctx.req(`/api/docs/${id}/edits`, json(body, key));
  return { ...ctx, key, id, read, edit };
}

test("an agent creates a doc: v1 is saved as Markdown and blocks, and it is found by its text", async () => {
  const { id, req, key } = await withDoc();
  const a = (await (await req(`/api/artifacts/${id}`, { headers: { authorization: `Bearer ${key}` } })).json()) as {
    kind: string; title: string; version: number; project: string; versions: { entry: string; files: { path: string }[]; by: string }[];
  };
  expect(a.kind).toBe("doc");
  expect(a.title).toBe("Q1 plan");
  expect(a.project).toBe("roadmap");
  expect(a.version).toBe(1);
  expect(a.versions[0]!.entry).toBe("index.md");
  expect(a.versions[0]!.files.map((f) => f.path).sort()).toEqual(["doc.json", "index.md"]);
  expect(a.versions[0]!.by).toBe("claude-yuki");

  const found = (await (await req("/api/artifacts?q=march&kind=doc", { headers: { authorization: `Bearer ${key}` } })).json()) as { artifacts: { id: string }[] };
  expect(found.artifacts.map((x) => x.id)).toEqual([id]);
  const pages = (await (await req("/api/artifacts?kind=page", { headers: { authorization: `Bearer ${key}` } })).json()) as { artifacts: unknown[] };
  expect(pages.artifacts).toEqual([]);
  // BlockNote's Markdown conversions need a DOM; they run in a worker so the UI's server rendering never sees one.
  expect(typeof (globalThis as { window?: unknown }).window).toBe("undefined");
  expect(typeof (globalThis as { document?: unknown }).document).toBe("undefined");
});

test("agents edit blocks: insert, replace, delete, find and move, each call a version", async () => {
  const { read, edit, id, req, key } = await withDoc();
  const d = await read();
  expect(d.blocks.map((b) => b.type)).toEqual(["heading", "paragraph", "paragraph", "paragraph"]);
  const [title, goals, ship, risks] = d.blocks;

  let res = await edit({
    ops: [
      { op: "insert", after: title!.id, markdown: "## Owners\n\n- Yuki: editor\n- Claude: agent tools" },
      { op: "replace", id: ship!.id, if_hash: ship!.hash, markdown: "Ship docs to every team by **April 7**." },
      { op: "delete", id: risks!.id, if_hash: risks!.hash },
      { op: "find", text: "written so the team can see them", with: "for everyone" },
      { op: "move", id: goals!.id, after: ship!.id },
    ],
    note: "Owners, new date",
  });
  expect(res.status).toBe(200);
  expect(((await res.json()) as { version: number }).version).toBe(2);

  const after = await read();
  expect(after.markdown).toBe(
    "# Q1 plan\n\n## Owners\n\n* Yuki: editor\n* Claude: agent tools\n\nShip docs to every team by **April 7**.\n\nGoals for the quarter, for everyone.",
  );
  // One block for one keeps its id.
  expect(after.blocks.some((b) => b.id === ship!.id)).toBe(true);

  const hist = (await (await req(`/api/artifacts/${id}`, { headers: { authorization: `Bearer ${key}` } })).json()) as { versions: { version: number; note: string }[] };
  expect(hist.versions.map((v) => [v.version, v.note] as const)).toEqual([[2, "Owners, new date"], [1, null as never]]);

  // A bad op changes nothing.
  res = await edit({ ops: [{ op: "insert", markdown: "Kept?" }, { op: "delete", id: "nope" }] });
  expect(res.status).toBe(400);
  expect((await read()).markdown).toBe(after.markdown);
});

test("an edit on a block someone changed since the agent read it is refused, and their words stay", async () => {
  const { read, edit, app, id } = await withDoc();
  const d = await read();
  const ship = d.blocks[2]!;
  // A person types into that block (as the browser would, through the live doc).
  const room = await app.docs.open(W1, id);
  const text = (((room.doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(2) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlText;
  text.insert(text.length, " Maybe sooner.");

  const res = await edit({ ops: [{ op: "replace", id: ship.id, if_hash: ship.hash, markdown: "Ship by April 14." }] });
  expect(res.status).toBe(409);
  const body = (await res.json()) as { error: string; block: { id: string; hash: string; markdown: string } };
  expect(body.error).toContain("changed since you read it");
  expect(body.block.markdown).toBe("Ship docs to every team by March 31. Maybe sooner.");
  expect((await read()).markdown).toContain("Maybe sooner.");

  // With the fresh hash it goes through.
  expect((await edit({ ops: [{ op: "replace", id: ship.id, if_hash: body.block.hash, markdown: "Ship by April 14." }] })).status).toBe(200);
});

test("pages and docs don't mix: publish refuses a doc id, doc routes refuse a page", async () => {
  const { req, key, id } = await withDoc();
  let res = await req(`/api/artifacts/${id}/versions`, json({ html: "<h1>x</h1>" }, key));
  expect(res.status).toBe(400);
  expect(((await res.json()) as { error: string }).error).toContain("is a doc");
  res = await req("/api/artifacts", json({ title: "A page", html: "<h1>Page</h1>" }, key));
  const page = ((await res.json()) as { id: string }).id;
  expect((await req(`/api/docs/${page}`, { headers: { authorization: `Bearer ${key}` } })).status).toBe(404);
  expect((await req(`/api/docs/${page}/edits`, json({ ops: [] }, key))).status).toBe(404);
});

test("MCP: create_doc, read_doc and edit_doc", async () => {
  const ctx = await setup();
  cleanups.push(() => ctx.app.docs.close());
  const key = await ctx.apiKey("claude-yuki");
  const transport = new StreamableHTTPClientTransport(new URL(`${APP}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
    fetch: (input, init) => ctx.app.fetch(new Request(input, init)) as Promise<Response>,
  });
  const client = new Client({ name: "test-agent", version: "1.0.0" });
  await client.connect(transport);

  const made = await client.callTool({ name: "create_doc", arguments: { markdown: PLAN, project: "roadmap" } });
  expect(made.isError).toBeFalsy();
  const { id } = made.structuredContent as { id: string };

  const read = await client.callTool({ name: "read_doc", arguments: { id } });
  const text = (read.content as { text: string }[])[0]!.text;
  expect(text).toContain("Q1 plan (doc");
  expect(text).toMatch(/\[[0-9a-f-]{36} · [0-9a-f]{8} · heading\] # Q1 plan/);
  const blocks = (read.structuredContent as Read).blocks;

  const ed = await client.callTool({ name: "edit_doc", arguments: { id, ops: [{ op: "find", text: "March 31", with: "April 7" }], note: "New date" } });
  expect(ed.isError).toBeFalsy();
  expect((ed.content as { text: string }[])[0]!.text).toContain("Saved version 2");

  const stale = await client.callTool({ name: "edit_doc", arguments: { id, ops: [{ op: "replace", id: blocks[2]!.id, if_hash: blocks[2]!.hash, markdown: "x" }] } });
  expect(stale.isError).toBe(true);
  expect((stale.content as { text: string }[])[0]!.text).toContain("April 7");

  const listed = await client.callTool({ name: "list_artifacts", arguments: { kind: "doc" } });
  expect((listed.structuredContent as { artifacts: { id: string; kind: string }[] }).artifacts).toMatchObject([{ id, kind: "doc" }]);
  const page = await client.callTool({ name: "read_doc", arguments: { id: "nope" } });
  expect(page.isError).toBe(true);
});

/** A minimal Yjs WebSocket client, like the browser's. Resolves once the first sync is done. */
function connect(url: string, headers: Record<string, string>) {
  const doc = new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(doc);
  const ws = new WebSocket(url, { headers } as never);
  ws.binaryType = "arraybuffer";
  const send = (e: encoding.Encoder) => ws.send(encoding.toUint8Array(e));
  doc.on("update", (u: Uint8Array, origin: unknown) => {
    if (origin === ws) return;
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, 0);
    syncProtocol.writeUpdate(e, u);
    send(e);
  });
  const synced = new Promise<void>((resolve, reject) => {
    ws.onerror = () => reject(new Error("socket error"));
    ws.onclose = (ev) => reject(new Error(`closed ${ev.code}`));
    ws.onopen = () => {
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, 0);
      syncProtocol.writeSyncStep1(e, doc);
      send(e);
    };
    ws.onmessage = (ev) => {
      const d = decoding.createDecoder(new Uint8Array(ev.data as ArrayBuffer));
      const type = decoding.readVarUint(d);
      if (type === 1) awarenessProtocol.applyAwarenessUpdate(awareness, decoding.readVarUint8Array(d), ws);
      if (type !== 0) return;
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, 0);
      const kind = syncProtocol.readSyncMessage(d, e, doc, ws);
      if (encoding.length(e) > 1) send(e);
      if (kind === syncProtocol.messageYjsSyncStep2) resolve();
    };
  });
  /** The latest version, as the server announces it to open pages. */
  const version = () => [...awareness.getStates().values()].map((s) => (s as { version?: number }).version).find((v) => typeof v === "number");
  return { doc, ws, synced, version };
}

const until = async (ok: () => boolean | Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
};

test("live: a person types while an agent edits; both are kept, saved, and become a version when it goes quiet", async () => {
  const ctx = await withDoc();
  const server = Bun.serve({ port: 0, fetch: ctx.app.fetch, websocket: ctx.app.websocket });
  cleanups.push(() => server.stop(true));
  const url = `ws://localhost:${server.port}/collab/${ctx.id}`;
  const cookie = await ctx.session("yuki");

  // Refused: no session, or another site's page.
  expect((await fetch(`http://localhost:${server.port}/collab/${ctx.id}`, { headers: { host: "localhost:8787", upgrade: "websocket" } })).status).toBe(401);
  await expect(connect(url, { cookie, origin: "https://evil.example", host: "localhost:8787" }).synced).rejects.toThrow();

  const person = connect(url, { cookie, origin: APP, host: "localhost:8787" });
  await person.synced;
  cleanups.push(() => person.ws.close());
  const blocks = await readBlocks(person.doc);
  expect(blocks.map((b) => b.type)).toEqual(["heading", "paragraph", "paragraph", "paragraph"]);

  // The person types into "Goals…" while the agent inserts above it and rewrites the line below it.
  const goals = (((person.doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(1) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlText;
  goals.insert(goals.length, " (draft)");
  const d = await ctx.read();
  const res = await ctx.edit({
    ops: [
      { op: "insert", after: d.blocks[0]!.id, markdown: "## Owners" },
      { op: "replace", id: d.blocks[2]!.id, markdown: "Ship docs to every team by April 7." },
    ],
  });
  expect(res.status).toBe(200);

  let want = "# Q1 plan\n\n## Owners\n\nGoals for the quarter, written so the team can see them. (draft)\n\nShip docs to every team by April 7.\n\nRisks are listed below.";
  await until(async () => (await ctx.read()).markdown === want);
  // The person's copy has the agent's edits too, and their page hears that v2 exists.
  await until(async () => (await readBlocks(person.doc)).some((b) => b.type === "heading" && JSON.stringify(b.content).includes("Owners")));
  await until(() => person.version() === 2);

  // Renaming is editing the first heading: lists show the new title as soon as it's saved.
  const heading = (((person.doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlText;
  heading.insert(heading.length, " (team)");
  await until(async () => (await ctx.db`select title from artifacts where id = ${ctx.id}`)[0].title === "Q1 plan (team)");

  // The agent's version holds what the person had typed so far. What they type next isn't in a version yet; once the
  // doc is quiet, the sweep makes one with their name.
  goals.insert(goals.length, "!");
  await until(async () => (await ctx.db`select dirty_since from doc_states where artifact_id = ${ctx.id}`)[0].dirty_since !== null);
  const docs = new Docs(ctx.appDb, makeStorage(ctx.cfg.storage), new Artifacts(ctx.appDb, makeStorage(ctx.cfg.storage), 1e6), { autoVersionMs: 0 });
  await ctx.app.docs.close(); // as after a restart: nothing in memory, the state saved
  person.ws.close();
  expect(await docs.sweep()).toBe(1);
  const [v] = await ctx.db`select version, note, published_by_user from versions where artifact_id = ${ctx.id} order by version desc limit 1`;
  expect(v.version).toBe(3);
  expect(v.note).toBe("Edits by yuki");
  expect(v.published_by_user).not.toBeNull();
  expect(await docs.sweep()).toBe(0);
  want = want.replace("(draft)", "(draft)!").replace("# Q1 plan", "# Q1 plan (team)");
  expect((await docs.read(W1, ctx.id)).markdown).toBe(want);
  expect(await Bun.file(`${ctx.cfg.storage.kind === "fs" ? ctx.cfg.storage.dir : ""}/a/${ctx.id}/v3/index.md`).text()).toBe(want + "\n");
  await docs.close();
});

test("Save version: people's edits become a version on request, and only when something changed", async () => {
  const ctx = await withDoc();
  const cookie = await ctx.session("yuki");
  const save = () => ctx.req(`/api/docs/${ctx.id}/save`, { method: "POST", headers: { cookie, origin: APP, "content-type": "application/json" }, body: JSON.stringify({ note: "Reviewed" }) });
  expect(((await (await save()).json()) as { version: number | null }).version).toBeNull();
  const room = await ctx.app.docs.open(W1, ctx.id);
  const t = (((room.doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(1) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlText;
  t.insert(0, "New: ");
  expect(((await (await save()).json()) as { version: number }).version).toBe(2);
  const [v] = await ctx.db`select note from versions where artifact_id = ${ctx.id} and version = 2`;
  expect(v.note).toBe("Reviewed");
});

test("images in docs: signed-in people upload and see them; others don't", async () => {
  const ctx = await withDoc();
  const cookie = await ctx.session("yuki");
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const form = () => {
    const f = new FormData();
    f.append("file", new File([png], "shot.png", { type: "image/png" }));
    return f;
  };
  let res = await ctx.req(`/api/docs/${ctx.id}/files`, { method: "POST", body: form(), headers: { cookie, origin: APP } });
  expect(res.status).toBe(201);
  const { url } = (await res.json()) as { url: string };
  expect(url).toMatch(new RegExp(`^${APP}/docs/${ctx.id}/files/[A-Za-z0-9]{20}\\.png$`));
  const path = new URL(url).pathname;
  res = await ctx.req(path, { headers: { cookie } });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("image/png");
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(png);
  expect((await ctx.req(path)).status).toBe(401);
  // API keys can't upload here, and only images are taken.
  expect((await ctx.req(`/api/docs/${ctx.id}/files`, { method: "POST", body: form(), headers: { authorization: `Bearer ${ctx.key}` } })).status).toBe(401);
  const svg = new FormData();
  svg.append("file", new File(["<svg/>"], "x.svg"));
  expect((await ctx.req(`/api/docs/${ctx.id}/files`, { method: "POST", body: svg, headers: { cookie, origin: APP } })).status).toBe(400);
});

test("the doc screen: the live doc, an old version read-only, a title from its first heading, and the Docs filter", async () => {
  const ctx = await withDoc();
  const cookie = await ctx.session("yuki");
  const page = (path: string) => ctx.req(path, { headers: { cookie } }).then((r) => r.text());

  const live = await page(`/a/${ctx.id}`);
  expect(live).toContain("Save version");
  expect(live).not.toContain("<iframe");

  const d = await ctx.read();
  expect((await ctx.edit({ ops: [{ op: "replace", id: d.blocks[0]!.id, markdown: "# Q2 plan" }] })).status).toBe(200);
  const [a] = await ctx.db`select title from artifacts where id = ${ctx.id}`;
  expect(a.title).toBe("Q2 plan");

  const old = await page(`/a/${ctx.id}?v=1`);
  expect(old).toContain("Old versions can");
  expect(old).not.toContain("Save version");

  await ctx.req("/api/artifacts", { method: "POST", headers: { authorization: `Bearer ${ctx.key}` }, body: (() => {
    const f = new FormData();
    f.set("title", "Dashboard");
    f.set("file", new File(["<h1>hi</h1>"], "index.html", { type: "text/html" }));
    return f;
  })() });
  const docsOnly = await page("/everything?kind=doc");
  expect(docsOnly).toContain("Q2 plan");
  expect(docsOnly).not.toContain("Dashboard");
  expect(await page("/everything")).toContain("Dashboard");
});

test("comments: agents add, list, reply and resolve threads that people see in the editor, and they make no version", async () => {
  const ctx = await withDoc();
  const d = await ctx.read();
  const goals = d.blocks[1]!;
  const auth = { authorization: `Bearer ${ctx.key}` };

  const made = await ctx.req(`/api/docs/${ctx.id}/comments`, json({ block: goals.id, quote: "the team", markdown: "Which **team**?" }, ctx.key));
  expect(made.status).toBe(201);
  const { thread } = (await made.json()) as { thread: string };
  expect((await ctx.req(`/api/docs/${ctx.id}/comments`, json({ block: goals.id, quote: "nowhere", markdown: "x" }, ctx.key))).status).toBe(400);

  // The mark is the one the editor itself writes for a comment, so people see the thread on those words.
  const { blockEditor } = await import("../src/doc-blocks.ts");
  const { updateYFragment } = await import("y-prosemirror");
  const editor = (await blockEditor()).editor;
  const mark = editor.pmSchema.mark("comment", { orphan: false, threadId: thread });
  const ydoc = new Y.Doc();
  updateYFragment(ydoc, ydoc.getXmlFragment("x"), editor.pmSchema.node("paragraph", null, [editor.pmSchema.text("hi", [mark])]), { mapping: new Map(), isOMark: new Map() });
  const editorKey = Object.keys((ydoc.getXmlFragment("x").get(0) as Y.XmlText).toDelta()[0].attributes);
  const r = await ctx.app.docs.open(W1, ctx.id);
  const ours = (r.doc.getXmlFragment(FRAGMENT).toArray() as Y.XmlElement[])
    .flatMap((g) => g.toArray() as Y.XmlElement[])
    .flatMap((c) => ((c.get(0) as Y.XmlElement).get(0) as Y.XmlText).toDelta() as { attributes?: Record<string, unknown> }[])
    .flatMap((x) => Object.keys(x.attributes ?? {}));
  expect(ours).toEqual(editorKey);

  await ctx.req(`/api/docs/${ctx.id}/comments/${thread}/replies`, json({ markdown: "The platform team." }, ctx.key));
  // An agent edit applies blocks through the server's schema: it must keep the commented words and their mark.
  await ctx.edit({ ops: [{ op: "find", text: "Goals", with: "Aims" }, { op: "insert", markdown: "More later." }] });
  let list = (await (await ctx.req(`/api/docs/${ctx.id}/comments`, { headers: auth })).json()) as { threads: { id: string; block: string; quote: string; comments: { by: string; markdown: string }[] }[] };
  expect(list.threads).toMatchObject([{ id: thread, block: goals.id, quote: "the team", comments: [{ by: "agent:claude-yuki", markdown: "Which **team**?" }, { markdown: "The platform team." }] }]);
  expect((await ctx.read()).markdown).toContain("written so the team can see them");

  await ctx.req(`/api/docs/${ctx.id}/comments/${thread}/resolve`, json({}, ctx.key));
  list = (await (await ctx.req(`/api/docs/${ctx.id}/comments`, { headers: auth })).json()) as typeof list;
  expect(list.threads).toEqual([]);
  list = (await (await ctx.req(`/api/docs/${ctx.id}/comments?resolved=1`, { headers: auth })).json()) as typeof list;
  expect(list.threads).toHaveLength(1);

  // Comments aren't content: the quiet-time sweep makes no version for them.
  const docs = new Docs(ctx.appDb, makeStorage(ctx.cfg.storage), new Artifacts(ctx.appDb, makeStorage(ctx.cfg.storage), 1e6), { autoVersionMs: 0 });
  await ctx.app.docs.close();
  expect(await docs.sweep()).toBe(0);
  const [{ n }] = await ctx.db`select count(*)::int as n from versions where artifact_id = ${ctx.id}`;
  expect(n).toBe(2);
  expect((await ctx.db`select dirty_since from doc_states where artifact_id = ${ctx.id}`)[0].dirty_since).toBeNull();
  await docs.close();
});

test("history: an old version restored becomes the live doc and a new version; Markdown export of any version", async () => {
  const ctx = await withDoc();
  const d = await ctx.read();
  await ctx.edit({ ops: [{ op: "delete", id: d.blocks[3]!.id }, { op: "insert", markdown: "Owners: Maya." }] });
  const auth = { authorization: `Bearer ${ctx.key}` };

  const v1 = await ctx.req(`/api/docs/${ctx.id}/export.md?v=1`, { headers: auth });
  expect(v1.headers.get("content-disposition")).toBe('attachment; filename="q1-plan-v1.md"');
  expect(await v1.text()).toBe(PLAN);
  expect(await (await ctx.req(`/api/docs/${ctx.id}/export.md`, { headers: auth })).text()).toContain("Owners: Maya.");

  const res = await ctx.req(`/api/docs/${ctx.id}/restore`, json({ version: 1 }, ctx.key));
  expect(res.status).toBe(200);
  expect(((await res.json()) as { version: number }).version).toBe(3);
  expect((await ctx.read()).markdown + "\n").toBe(PLAN);
  const [v] = await ctx.db`select note from versions where artifact_id = ${ctx.id} and version = 3`;
  expect(v.note).toBe("Restored v1");
  expect((await ctx.req(`/api/docs/${ctx.id}/restore`, json({ version: 9 }, ctx.key))).status).toBe(404);
});

test("two copies of the server on one database, as during a rolling update: neither loses the other's edits", async () => {
  const ctx = await withDoc();
  const server = Bun.serve({ port: 0, fetch: ctx.app.fetch, websocket: ctx.app.websocket });
  cleanups.push(() => server.stop(true));
  const person = connect(`ws://localhost:${server.port}/collab/${ctx.id}`, { cookie: await ctx.session("yuki"), origin: APP, host: "localhost:8787" });
  await person.synced;
  cleanups.push(() => person.ws.close());
  const line = (doc: Y.Doc, n: number) =>
    (((doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(n) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlText;
  const saved = () => ctx.db`select state, dirty_since from doc_states where artifact_id = ${ctx.id}`.then((r: { dirty_since: Date | null }[]) => r[0]!);

  // The other copy has the doc open too, from before the person types on the first one.
  const storage = makeStorage(ctx.cfg.storage);
  const other = new Docs(ctx.appDb, storage, new Artifacts(ctx.appDb, storage, 1e6), { autoVersionMs: 0 });
  cleanups.push(() => other.close());
  const there = await other.open(W1, ctx.id);
  line(person.doc, 1).insert(0, "FIRST ");
  await until(async () => (await saved()).dirty_since !== null);

  // An edit there, saved over the person's: the version made there has both, and still says who typed.
  line(there.doc, 2).insert(0, "SECOND ");
  expect(await other.sweep()).toBe(1);
  const [v] = await ctx.db`select version, note from versions where artifact_id = ${ctx.id} order by version desc limit 1`;
  expect(v).toMatchObject({ version: 2, note: "Edits by yuki" });
  const both = "# Q1 plan\n\nFIRST Goals for the quarter, written so the team can see them.\n\nSECOND Ship docs to every team by March 31.\n\nRisks are listed below.";
  expect((await other.read(W1, ctx.id)).markdown).toBe(both);

  // Reading on the first copy, where the doc was open all along, shows it as well, and so does the person's page.
  expect((await ctx.read()).markdown).toBe(both);
  await until(() => line(person.doc, 2).toString().startsWith("SECOND "));

  // And the other way round: what the person types next is kept when the first copy saves.
  line(person.doc, 3).insert(0, "THIRD ");
  await until(async () => (await saved()).dirty_since !== null);
  expect((await other.read(W1, ctx.id)).markdown).toBe(both.replace("Risks", "THIRD Risks"));
});

test("an edit another copy saves while a version is being written gets a version of its own", async () => {
  const ctx = await withDoc();
  const storage = makeStorage(ctx.cfg.storage);
  const copy = (s = storage) => {
    const docs = new Docs(ctx.appDb, s, new Artifacts(ctx.appDb, s, 1e6), { autoVersionMs: 0 });
    cleanups.push(() => docs.close());
    return docs;
  };
  const append = async (docs: Docs, text: string) => {
    const { blocks } = await docs.read(W1, ctx.id);
    const { doc } = await docs.open(W1, ctx.id);
    const last = ((doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement).get(blocks.length - 1) as Y.XmlElement).get(0) as Y.XmlElement;
    (last.get(0) as Y.XmlText).insert(0, text);
  };
  const late = copy();
  let once = true;
  const first = copy({
    ...storage,
    get: storage.get.bind(storage),
    put: async (...args: Parameters<typeof storage.put>) => {
      if (once) {
        once = false;
        await append(late, "Late. ");
        await late.close(); // saves it and is gone, so only the database knows
      }
      await storage.put(...args);
    },
  } as typeof storage);

  await append(first, "Early. ");
  expect(await first.sweep()).toBe(1);
  expect(await first.sweep()).toBe(1);
  const files = ctx.cfg.storage.kind === "fs" ? ctx.cfg.storage.dir : "";
  expect(await Bun.file(`${files}/a/${ctx.id}/v2/index.md`).text()).not.toContain("Late.");
  expect(await Bun.file(`${files}/a/${ctx.id}/v3/index.md`).text()).toMatch(/Early\. Late\. |Late\. Early\. /);
});
