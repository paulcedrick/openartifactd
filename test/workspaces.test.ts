// Two workspaces on one server never see or change each other's data.
//
// Workspace 1 holds pages, a doc with a comment and an image, an agent, a pending invite and a second person, all
// named with the word "zebra", workspace 1's own name included. The server runs with many workspaces, the way a
// shared server does. Mallory owns workspace 2 and has a session and an agent there. Every route, MCP
// tool and screen function is called as Mallory with workspace 1's ids: no answer may contain "zebra", and
// afterwards workspace 1's data must be exactly as it was. Read calls are also made as workspace 1's own person, who
// must see "zebra", so a call that reaches nothing can't pass for a safe one.
//
// The tables below are checked against the app itself (its routes, its tools, the screen functions in the UI
// build), so a new route, tool or screen function fails this test until it has a row here.

import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { APP, callScreen, json, screenFunctions, setup } from "./helpers.ts";
import { tools } from "../src/mcp.ts";
import { makeStorage } from "../src/storage.ts";
import { FIRST_WORKSPACE as W1, Workspaces } from "../src/workspaces.ts";

const MARK = "zebra";

type Ctx = Awaited<ReturnType<typeof world>>;
type Who = { cookie: string; key: string };
/** One call as someone. Returns the response, whose body is searched for the mark. */
type Call = (who: Who, ctx: Ctx) => Promise<Response>;
/** A call to make as Mallory; `reads` also makes it as workspace 1's person, who must see the mark. */
type Probe = { call: Call; reads?: boolean };
type Row = Probe[] | { reason: string };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function world() {
  const ctx = await setup({ WORKSPACES: "many" });
  cleanups.push(() => ctx.app.docs.close());
  const { auth, db, req, app } = ctx;
  const workspaces = new Workspaces(db);

  // Workspace 1: Yuki (the first person, so a server admin) and Yuki's data.
  await db`update workspaces set name = ${`${MARK} team`} where id = ${W1}`;
  const yukiCookie = await ctx.session("yuki");
  const yuki = await auth.upsertUser({ provider: "github", subject: "42", login: "yuki", name: "Yuki", avatar_url: null });
  await workspaces.join(W1, yuki.id);
  const yukiKey = (await auth.createKey(W1, `${MARK}-agent`, yuki.id)).key;
  const [member] = await db`insert into users (provider, subject, login, email) values ('local', ${`${MARK}-member@example.com`}, ${`${MARK}-member@example.com`}, ${`${MARK}-member@example.com`}) returning id`;
  await workspaces.join(W1, Number(member.id));
  const [removed] = await db`insert into users (provider, subject, login) values ('github', '77', ${`${MARK}-removed`}) returning id`;
  await db`insert into memberships (workspace_id, user_id, removed_at) values (${W1}, ${removed.id}, now())`;
  const invite = await app.accounts.invite(W1, `${MARK}-invitee@example.com`, "member", yuki);
  const page = (await (await req("/api/artifacts", json({ title: `${MARK} roadmap`, html: "<h1>kiwi</h1>", project: `${MARK}-proj`, tags: [`${MARK}tag`] }, yukiKey))).json()) as { id: string };
  // A second version, so there is an old one to try deleting.
  await req(`/api/artifacts/${page.id}/versions`, json({ html: "<h1>kiwi two</h1>" }, yukiKey));
  const md = (await (await req("/api/artifacts", json({ markdown: `# ${MARK} readme\n\nkiwi ${MARK} text`, project: `${MARK}-proj` }, yukiKey))).json()) as { id: string };
  const doc = (await (await req("/api/docs", json({ markdown: `# ${MARK} notes\n\nkiwi ${MARK} paragraph`, project: `${MARK}-proj` }, yukiKey))).json()) as { id: string };
  const read = (await (await req(`/api/docs/${doc.id}`, { headers: { authorization: `Bearer ${yukiKey}` } })).json()) as { blocks: { id: string; hash: string }[] };
  const block = read.blocks[1]!;
  const thread = (await (await req(`/api/docs/${doc.id}/comments`, json({ block: block.id, markdown: `${MARK} comment` }, yukiKey))).json()) as { thread: string };
  const image = new FormData();
  image.set("file", new File([`not really a png, ${MARK}`], "pic.png", { type: "image/png" }));
  const { url: imageUrl } = (await (await req(`/api/docs/${doc.id}/files`, { method: "POST", body: image, headers: { cookie: yukiCookie, origin: APP } })).json()) as { url: string };
  const deck = (await (await req("/api/decks", json({ html: `<section><h1>${MARK} deck</h1><aside class="notes">kiwi ${MARK} notes</aside></section>`, project: `${MARK}-proj` }, yukiKey))).json()) as { id: string };
  const slide = ((await (await req(`/api/decks/${deck.id}`, { headers: { authorization: `Bearer ${yukiKey}` } })).json()) as { slides: { id: string; hash: string }[] }).slides[0]!;
  const deckThread = (await (await req(`/api/decks/${deck.id}/comments`, json({ slide: slide.id, markdown: `${MARK} slide comment` }, yukiKey))).json()) as { thread: string };
  // Memory: project kiwi-proj (so a call naming it from workspace 2 doesn't echo the mark), and zebra-proj.
  const putMemory = async (project: string, name: string, text: string) =>
    (await req(`/api/projects/${project}/memory/${name}`, { method: "PUT", headers: { ...bearer(yukiKey), "if-none-match": "*", "content-type": "text/markdown" }, body: text })).headers.get("etag")!.replaceAll('"', "");
  await putMemory("kiwi-proj", "MEMORY.md", `# ${MARK} memory\n- [Notes](notes.md): ${MARK} notes\n`);
  const notesVersion = await putMemory("kiwi-proj", "notes.md", `---\nname: Notes\ndescription: ${MARK} notes\n---\n- kiwi ${MARK} fact\n`);
  const oldVersion = await putMemory("kiwi-proj", "old.md", `---\nname: Old\ndescription: old\n---\n- ${MARK} old fact\n`);
  await req("/api/projects/kiwi-proj/memory/old.md", { method: "DELETE", headers: { ...bearer(yukiKey), "if-match": oldVersion, "content-type": "application/json" }, body: JSON.stringify({ reason: `${MARK} reason` }) });
  const [{ id: forgottenId }] = await db`select id::int as id from memory_notebooks where name = 'old.md'`;
  await putMemory(`${MARK}-proj`, "MEMORY.md", `# ${MARK}\n`);
  const [{ id: keyId }] = await db`select id::int as id from api_keys where label = ${`${MARK}-agent`}`;
  const [{ id: inviteId }] = await db`select id::int as id from account_links where kind = 'invite'`;

  // Workspace 2: Mallory, an admin there and of the server, with her own agent.
  const malloryCookie = await ctx.session("mallory", { subject: "43" });
  const [mal] = await db`update users set role = 'admin' where login = 'mallory' returning id::int as id`;
  await db`delete from memberships where user_id = ${mal.id}`;
  const w2 = await workspaces.create({ name: "Other", slug: "other" }, mal.id);
  const malloryKey = (await auth.createKey(w2.id, "mallory-agent", mal.id)).key;

  return {
    ...ctx,
    w2: w2.id,
    yuki: { cookie: yukiCookie, key: yukiKey } as Who,
    mallory: { cookie: malloryCookie, key: malloryKey } as Who,
    ids: { page: page.id, md: md.id, doc: doc.id, deck: deck.id, slide: slide.id, slideHash: slide.hash, deckThread: deckThread.thread, block: block.id, hash: block.hash, thread: thread.thread, key: keyId, notesVersion, forgottenId, invite: inviteId, member: Number(member.id), removed: Number(removed.id) },
    imagePath: new URL(imageUrl).pathname,
    inviteToken: invite.link.split("/").pop()!,
  };
}

/** Everything about workspace 1 that a call from workspace 2 could change. */
async function snapshot(ctx: Ctx) {
  const { db, ids } = ctx;
  const doc = await (await ctx.req(`/api/docs/${ids.doc}`, { headers: { authorization: `Bearer ${ctx.yuki.key}` } })).json();
  const comments = await (await ctx.req(`/api/docs/${ids.doc}/comments?resolved=1`, { headers: { authorization: `Bearer ${ctx.yuki.key}` } })).json();
  return {
    pages: await db`select id, title, latest_version, project, tags from artifacts where workspace_id = ${W1} order by id`,
    versions: await db`select artifact_id, version, note from versions where workspace_id = ${W1} order by 1, 2`,
    doc: (doc as { markdown: string }).markdown,
    comments,
    slideComments: await db`select t.slide, t.resolved, c.author, c.body from deck_threads t join deck_comments c on c.thread_id = t.id where t.workspace_id = ${W1} order by c.created_at`,
    keys: await db`select label, revoked_at from api_keys where workspace_id = ${W1} order by label`,
    links: await db`select kind, email, used_at from account_links where workspace_id = ${W1} order by id`,
    resetLinks: await db`select count(*)::int as n from account_links where user_id = ${ids.member}`,
    members: await db`select user_id, role, removed_at from memberships where workspace_id = ${W1} order by user_id`,
    workspace: await db`select name, slug from workspaces where id = ${W1}`,
    memory: await db`select project, name, text, version, forgotten_at is not null as forgotten from memory_notebooks where workspace_id = ${W1} order by project, name`,
    memoryChanges: await db`select count(*)::int as n from memory_changes where workspace_id = ${W1}`,
    image: (await ctx.req(ctx.imagePath, { headers: { cookie: ctx.yuki.cookie } })).status,
    files: [...(await makeStorage(ctx.cfg.storage).list(`a/${ids.page}/`)), ...(await makeStorage(ctx.cfg.storage).list(`a/${ids.doc}/`)), ...(await makeStorage(ctx.cfg.storage).list(`a/${ids.deck}/`))],
  };
}

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });
const get = (path: (c: Ctx) => string): Call => (who, c) => c.req(path(c), { headers: bearer(who.key) });
const post = (path: (c: Ctx) => string, body: (c: Ctx) => unknown): Call => (who, c) => c.req(path(c), json(body(c), who.key));
const patch = (path: (c: Ctx) => string, body: (c: Ctx) => unknown): Call => (who, c) => c.req(path(c), { ...json(body(c), who.key), method: "PATCH" });
const del = (path: (c: Ctx) => string): Call => (who, c) => c.req(path(c), { method: "DELETE", headers: bearer(who.key) });
const page = (path: (c: Ctx) => string): Call => (who, c) => c.req(path(c), { headers: { cookie: who.cookie } });
const tool = (name: string, args: (c: Ctx) => Record<string, unknown>): Call => (who, c) =>
  c.req("/mcp", json({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args(c) } }, who.key));
const screen = (name: string, data?: (c: Ctx) => unknown): Call => (who, c) => callScreen(c.req, name, who.cookie, data?.(c));

const SIGN_IN = { reason: "Signing in: it comes before any workspace, and makes no workspace data." };
const SERVER = { reason: "The server's own state (version, updates): no workspace data." };
/** Mallory is a server admin here, so these show her every workspace: that is their job. */
const SERVER_AREA = { reason: "The Server area: every workspace on purpose, for superadmins only; everyone else gets Not found (server-admin.test.ts)." };

/** Every route of the app (method and path, as Hono lists them). */
const ROUTES: Record<string, Row> = {
  "ALL /*": [
    // The middleware, and the screens. Screens get their data from screen functions (below); these load whole pages.
    { call: page(() => "/"), reads: true },
    { call: page(() => "/everything?q=kiwi"), reads: true },
    { call: page((c) => `/a/${c.ids.page}`), reads: true },
    { call: page((c) => `/a/${c.ids.doc}`), reads: true },
    { call: page((c) => `/a/${c.ids.deck}?slide=1`), reads: true },
    { call: page((c) => `/a/${c.ids.deck}/present`), reads: true },
    { call: page(() => "/agents"), reads: true },
    { call: page(() => "/settings/keys"), reads: true },
    { call: page(() => "/settings/people"), reads: true },
  ],
  "GET /healthz": SERVER,
  "GET /login": SIGN_IN,
  "GET /auth/:provider": SIGN_IN,
  "GET /auth/:provider/callback": SIGN_IN,
  "POST /auth/password": SIGN_IN,
  "GET /auth/code": SIGN_IN,
  "POST /auth/code": { reason: "Before sign-in: emails a sign-in code for an account, which belongs to no workspace." },
  "POST /auth/code/verify": SIGN_IN,
  "GET /setup": SIGN_IN,
  "POST /setup": SIGN_IN,
  "POST /logout": SIGN_IN,
  "GET /server/export/:what": SERVER_AREA,
  "POST /_errors": { reason: "Takes a browser's error report for the extension's error tracker; reads and writes no workspace data." },
  "GET /invite/:token": { reason: "The invite's token is the credential, and the invite names its workspace: whoever holds it may join." },
  "POST /invite/:token": { reason: "The invite's token is the credential, and the invite names its workspace: whoever holds it may join." },
  "GET /reset/:token": { reason: "A reset link's token is the credential, for one account's password." },
  "POST /reset/:token": { reason: "A reset link's token is the credential, for one account's password." },
  "GET /forgot": SIGN_IN,
  "POST /forgot": { reason: "Before sign-in: emails a reset link for an account's password, which belongs to no workspace." },
  "GET /signup": SIGN_IN,
  "POST /signup": { reason: "Before sign-in: emails a link to make an account, which comes before any workspace." },
  "GET /signup/:token": { reason: "A sign-up link's token is the credential, for making one account." },
  "POST /signup/:token": { reason: "A sign-up link's token is the credential, for making one account; it joins no workspace but the first, on a one-workspace server." },
  "GET /": { reason: "Only redirects old links to /everything or a project; those screens are checked." },
  "POST /u/:token": { reason: "The upload link is the credential and carries its workspace; start_upload (below) can't make one for another workspace's page." },
  "GET /api/updates": SERVER,
  "POST /api/updates/check": SERVER,
  "GET /api/updates/progress": SERVER,
  "POST /api/updates/install": SERVER,
  "POST /api/updates/go-back": SERVER,
  "POST /api/artifacts": [{ call: post(() => "/api/artifacts", () => ({ title: "Mallory's page", html: "<h1>kiwi</h1>" })) }],
  "POST /api/artifacts/:id/versions": [{ call: post((c) => `/api/artifacts/${c.ids.page}/versions`, () => ({ html: "<h1>taken over</h1>" })) }],
  "GET /api/artifacts": [{ call: get(() => "/api/artifacts?q=kiwi"), reads: true }, { call: get(() => "/api/artifacts"), reads: true }],
  "GET /api/projects": [{ call: get(() => "/api/projects"), reads: true }],
  "GET /api/memory": [{ call: get(() => "/api/memory"), reads: true }],
  "GET /api/projects/:project/memory": [{ call: get(() => "/api/projects/kiwi-proj/memory?forgotten=1"), reads: true }],
  "GET /api/projects/:project/memory/start": [{ call: get(() => "/api/projects/kiwi-proj/memory/start"), reads: true }],
  "GET /api/projects/:project/memory/:name": [{ call: get(() => "/api/projects/kiwi-proj/memory/notes.md?changes=1"), reads: true }, { call: get(() => "/api/projects/kiwi-proj/memory/MEMORY.md"), reads: true }],
  "PUT /api/projects/:project/memory/:name": [
    { call: (who, c) => c.req("/api/projects/kiwi-proj/memory/notes.md", { method: "PUT", headers: { ...bearer(who.key), "if-match": `"${c.ids.notesVersion}"`, "content-type": "text/markdown" }, body: "---\nname: Taken\ndescription: over\n---\n- x\n" }) },
  ],
  "DELETE /api/projects/:project/memory/:name": [
    { call: (who, c) => c.req("/api/projects/kiwi-proj/memory/notes.md", { method: "DELETE", headers: { ...bearer(who.key), "if-match": c.ids.notesVersion, "content-type": "application/json" }, body: JSON.stringify({ reason: "gone" }) }) },
  ],
  "POST /api/projects/:project/memory/forgotten/:id/restore": [{ call: post((c) => `/api/projects/kiwi-proj/memory/forgotten/${c.ids.forgottenId}/restore`, () => ({})) }],
  "GET /api/artifacts/:id": [{ call: get((c) => `/api/artifacts/${c.ids.page}`), reads: true }],
  "GET /api/tags": [{ call: get(() => "/api/tags"), reads: true }, { call: get(() => `/api/tags?project=${MARK}-proj`), reads: true }],
  "PATCH /api/artifacts/:id": [{ call: patch((c) => `/api/artifacts/${c.ids.page}`, () => ({ tags: ["stolen"], title: "stolen" })) }],
  "DELETE /api/artifacts/:id": [{ call: del((c) => `/api/artifacts/${c.ids.page}`) }, { call: del((c) => `/api/artifacts/${c.ids.doc}`) }],
  "DELETE /api/artifacts/:id/versions/:version": [{ call: del((c) => `/api/artifacts/${c.ids.page}/versions/1`) }],
  "POST /api/docs": [{ call: post(() => "/api/docs", () => ({ markdown: "# Mallory's doc" })) }],
  "GET /api/docs/:id": [{ call: get((c) => `/api/docs/${c.ids.doc}`), reads: true }],
  "POST /api/docs/:id/edits": [{ call: post((c) => `/api/docs/${c.ids.doc}/edits`, (c) => ({ ops: [{ op: "delete", id: c.ids.block, if_hash: c.ids.hash }] })) }],
  "POST /api/docs/:id/save": [{ call: post((c) => `/api/docs/${c.ids.doc}/save`, () => ({ note: "mine" })) }],
  "GET /api/docs/:id/comments": [{ call: get((c) => `/api/docs/${c.ids.doc}/comments`), reads: true }],
  "POST /api/docs/:id/comments": [{ call: post((c) => `/api/docs/${c.ids.doc}/comments`, (c) => ({ block: c.ids.block, markdown: "mine" })) }],
  "POST /api/docs/:id/comments/:thread/replies": [{ call: post((c) => `/api/docs/${c.ids.doc}/comments/${c.ids.thread}/replies`, () => ({ markdown: "mine" })) }],
  "POST /api/docs/:id/comments/:thread/resolve": [{ call: post((c) => `/api/docs/${c.ids.doc}/comments/${c.ids.thread}/resolve`, () => ({})) }],
  "POST /api/docs/:id/restore": [{ call: post((c) => `/api/docs/${c.ids.doc}/restore`, () => ({ version: 1 })) }],
  "GET /api/docs/:id/export.md": [{ call: get((c) => `/api/docs/${c.ids.doc}/export.md`), reads: true }],
  "POST /api/docs/:id/files": [
    {
      call: (who, c) => {
        const f = new FormData();
        f.set("file", new File(["x"], "x.png", { type: "image/png" }));
        return c.req(`/api/docs/${c.ids.doc}/files`, { method: "POST", body: f, headers: { cookie: who.cookie, origin: APP } });
      },
    },
  ],
  "GET /api/decks/:id": [{ call: get((c) => `/api/decks/${c.ids.deck}`), reads: true }],
  "POST /api/decks": [{ call: post(() => "/api/decks", () => ({ html: "<section><h1>Mallory's deck</h1></section>" })) }],
  "POST /api/decks/:id/edits": [{ call: post((c) => `/api/decks/${c.ids.deck}/edits`, (c) => ({ ops: [{ op: "delete", id: c.ids.slide, if_hash: c.ids.slideHash }] })) }],
  "POST /api/decks/:id/save": [{ call: post((c) => `/api/decks/${c.ids.deck}/save`, () => ({ note: "mine" })) }],
  "GET /api/decks/:id/comments": [{ call: get((c) => `/api/decks/${c.ids.deck}/comments`), reads: true }],
  "POST /api/decks/:id/comments": [{ call: post((c) => `/api/decks/${c.ids.deck}/comments`, (c) => ({ slide: c.ids.slide, markdown: "mine" })) }],
  "POST /api/decks/:id/comments/:thread/replies": [{ call: post((c) => `/api/decks/${c.ids.deck}/comments/${c.ids.deckThread}/replies`, () => ({ markdown: "mine" })) }],
  "POST /api/decks/:id/comments/:thread/resolve": [{ call: post((c) => `/api/decks/${c.ids.deck}/comments/${c.ids.deckThread}/resolve`, () => ({})) }],
  // The export is gzipped: unzipped here, so the mark can be looked for.
  "GET /api/export": [
    {
      call: async (who, c) => {
        const r = await c.req("/api/export", { headers: { cookie: who.cookie } });
        return new Response(r.ok ? Bun.gunzipSync(new Uint8Array(await r.arrayBuffer())) : await r.text(), { status: r.status });
      },
      reads: true,
    },
  ],
  // Workspace 1's page id and its exact date, so only the workspace check tells it apart from a page being imported again.
  "POST /api/import": [
    {
      call: async (who, c) => {
        const [p] = await c.db`select created_at from artifacts where id = ${c.ids.page}`;
        const at = new Date(p.created_at).toISOString();
        const artifact = { type: "artifact", id: c.ids.page, kind: "page", title: "taken over", summary: "", body: "", project: null, tags: [], latest_version: 3, created_at: at, updated_at: at, agent: null, user: null, doc: null, threads: [], versions: [3], images: [] };
        const item = { type: "version", artifact: c.ids.page, version: 3, entry: "index.html", note: null, created_at: at, agent: null, user: null, files: [{ path: "index.html", data: btoa("<h1>taken over</h1>") }] };
        return c.req("/api/import", { method: "POST", headers: { cookie: who.cookie, origin: APP, "content-type": "application/json" }, body: JSON.stringify({ source: APP, artifact, item }) });
      },
    },
  ],
  "GET /docs/:id/files/:name": [{ call: (who, c) => c.req(c.imagePath, { headers: { cookie: who.cookie } }), reads: true }],
  "GET /collab/:id": [{ call: (who, c) => c.req(`/collab/${c.ids.doc}`, { headers: { cookie: who.cookie, origin: APP } }) }],
  "OPTIONS /.well-known/oauth-protected-resource": { reason: "MCP sign-in metadata: the same for everyone." },
  "OPTIONS /.well-known/oauth-protected-resource/mcp": { reason: "MCP sign-in metadata: the same for everyone." },
  "OPTIONS /.well-known/oauth-authorization-server": { reason: "MCP sign-in metadata: the same for everyone." },
  "OPTIONS /oauth/register": { reason: "CORS preflight." },
  "OPTIONS /oauth/token": { reason: "CORS preflight." },
  "OPTIONS /oauth/revoke": { reason: "CORS preflight." },
  "GET /.well-known/oauth-protected-resource": { reason: "MCP sign-in metadata: the same for everyone." },
  "GET /.well-known/oauth-protected-resource/mcp": { reason: "MCP sign-in metadata: the same for everyone." },
  "GET /.well-known/oauth-authorization-server": { reason: "MCP sign-in metadata: the same for everyone." },
  "POST /oauth/register": { reason: "Registers an app; apps belong to no workspace." },
  "POST /oauth/token": { reason: "Swaps a code or refresh token for tokens of the agent it was issued to; that agent keeps its workspace." },
  "POST /oauth/revoke": { reason: "Forgets a token the caller holds." },
  "GET /oauth/authorize": { reason: "Makes an agent in the person's workspace: see the MCP sign-in test in oauth.test.ts." },
  "POST /oauth/authorize": { reason: "Makes an agent in the person's workspace: see the MCP sign-in test in oauth.test.ts." },
  "POST /mcp": { reason: "Every MCP tool is checked in TOOLS below." },
  "GET /mcp": { reason: "Answers 405." },
  "DELETE /mcp": { reason: "Answers 405." },
};

/** Every MCP tool. */
const TOOLS: Record<string, Row> = {
  guide: { reason: "The same text for everyone." },
  memory_list: [{ call: tool("memory_list", () => ({ project: "kiwi-proj" })), reads: true }, { call: tool("memory_list", () => ({})), reads: true }],
  memory_read: [{ call: tool("memory_read", () => ({ project: "kiwi-proj", name: "notes.md" })), reads: true }],
  memory_write: [{ call: tool("memory_write", (c) => ({ project: "kiwi-proj", name: "notes.md", text: "---\nname: Taken\ndescription: over\n---\n- x\n", if_version: c.ids.notesVersion })) }],
  memory_edit: [{ call: tool("memory_edit", (c) => ({ project: "kiwi-proj", name: "notes.md", old_text: "kiwi", new_text: "taken", if_version: c.ids.notesVersion })) }],
  memory_append: [{ call: tool("memory_append", (c) => ({ project: "kiwi-proj", name: "notes.md", text: "- taken", if_version: c.ids.notesVersion })) }],
  memory_forget: [{ call: tool("memory_forget", (c) => ({ project: "kiwi-proj", name: "notes.md", reason: "gone", if_version: c.ids.notesVersion })) }],
  publish_artifact: [{ call: tool("publish_artifact", (c) => ({ id: c.ids.page, html: "<h1>taken over</h1>" })) }, { call: tool("publish_artifact", () => ({ title: "Mallory's", html: "<h1>kiwi</h1>" })) }],
  start_upload: [{ call: tool("start_upload", (c) => ({ id: c.ids.page })) }],
  read_artifact: [{ call: tool("read_artifact", (c) => ({ id: c.ids.page })), reads: true }],
  list_artifacts: [{ call: tool("list_artifacts", () => ({ query: "kiwi" })), reads: true }, { call: tool("list_artifacts", () => ({})), reads: true }],
  get_artifact: [{ call: tool("get_artifact", (c) => ({ id: c.ids.page })), reads: true }],
  list_tags: [{ call: tool("list_tags", () => ({})), reads: true }, { call: tool("list_tags", () => ({ project: `${MARK}-proj` })), reads: true }],
  update_artifact: [{ call: tool("update_artifact", (c) => ({ id: c.ids.page, tags: ["stolen"], project: "stolen" })) }, { call: tool("update_artifact", (c) => ({ id: c.ids.doc, tags: ["stolen"] })) }],
  delete_artifact: [{ call: tool("delete_artifact", (c) => ({ id: c.ids.page, version: 1 })) }, { call: tool("delete_artifact", (c) => ({ id: c.ids.doc })) }],
  create_doc: [{ call: tool("create_doc", () => ({ markdown: "# Mallory's notes" })) }],
  read_doc: [{ call: tool("read_doc", (c) => ({ id: c.ids.doc })), reads: true }],
  edit_doc: [{ call: tool("edit_doc", (c) => ({ id: c.ids.doc, ops: [{ op: "insert", markdown: "mine" }] })) }],
  list_comments: [{ call: tool("list_comments", (c) => ({ id: c.ids.doc })), reads: true }, { call: tool("list_comments", (c) => ({ id: c.ids.deck })), reads: true }],
  add_comment: [{ call: tool("add_comment", (c) => ({ id: c.ids.doc, block: c.ids.block, markdown: "mine" })) }, { call: tool("add_comment", (c) => ({ id: c.ids.deck, slide: c.ids.slide, markdown: "mine" })) }],
  reply_comment: [{ call: tool("reply_comment", (c) => ({ id: c.ids.doc, thread: c.ids.thread, markdown: "mine" })) }, { call: tool("reply_comment", (c) => ({ id: c.ids.deck, thread: c.ids.deckThread, markdown: "mine" })) }],
  resolve_comment: [{ call: tool("resolve_comment", (c) => ({ id: c.ids.doc, thread: c.ids.thread })) }, { call: tool("resolve_comment", (c) => ({ id: c.ids.deck, thread: c.ids.deckThread })) }],
  create_deck: [{ call: tool("create_deck", () => ({ html: "<section><h1>Mallory's deck</h1></section>" })) }],
  read_deck: [{ call: tool("read_deck", (c) => ({ id: c.ids.deck })), reads: true }],
  edit_deck: [{ call: tool("edit_deck", (c) => ({ id: c.ids.deck, ops: [{ op: "notes", id: c.ids.slide, if_hash: c.ids.slideHash, notes: "mine" }] })) }],
};

/** Every screen function in src/web/server/data.ts. */
const SCREENS: Record<string, Row> = {
  shellData: [{ call: screen("shellData") }],
  homeData: [{ call: screen("homeData", () => ({})), reads: true }],
  projectData: [{ call: screen("projectData", () => ({ name: `${MARK}-proj`, search: {} })), reads: true }, { call: screen("projectData", () => ({ name: null, search: { q: "kiwi" } })) }],
  everythingData: [{ call: screen("everythingData", () => ({ q: "kiwi" })), reads: true }, { call: screen("everythingData", () => ({})), reads: true }],
  tagsData: [{ call: screen("tagsData", () => ({})), reads: true }],
  tagData: [{ call: screen("tagData", () => ({ tag: `${MARK}tag`, search: {} })), reads: true }],
  renameTag: [{ call: screen("renameTag", () => ({ from: `${MARK}tag`, to: "stolen" })) }],
  saveTags: [{ call: screen("saveTags", (c) => ({ id: c.ids.page, tags: ["stolen"] })) }],
  agentsData: [{ call: screen("agentsData"), reads: true }],
  viewerData: [
    { call: screen("viewerData", (c) => ({ id: c.ids.page, search: {} })), reads: true },
    { call: screen("viewerData", (c) => ({ id: c.ids.doc, search: { v: 1 } })), reads: true },
    { call: screen("viewerData", (c) => ({ id: c.ids.deck, search: {} })), reads: true },
  ],
  editDeck: [{ call: screen("editDeck", (c) => ({ id: c.ids.deck, ops: [{ op: "notes", id: c.ids.slide, if_hash: c.ids.slideHash, notes: "mine" }] })) }, { call: screen("editDeck", (c) => ({ id: c.ids.deck, ops: [{ op: "duplicate", id: c.ids.slide }] })) }],
  saveDeckVersion: [{ call: screen("saveDeckVersion", (c) => ({ id: c.ids.deck, note: "mine" })) }],
  deckComment: [
    { call: screen("deckComment", (c) => ({ id: c.ids.deck, action: "add", slide: c.ids.slide, markdown: "mine" })) },
    { call: screen("deckComment", (c) => ({ id: c.ids.deck, action: "reply", thread: c.ids.deckThread, markdown: "mine" })) },
    { call: screen("deckComment", (c) => ({ id: c.ids.deck, action: "resolve", thread: c.ids.deckThread, resolved: true })) },
  ],
  deckHistory: [{ call: screen("deckHistory", (c) => ({ id: c.ids.deck })), reads: true }],
  deckCompare: [{ call: screen("deckCompare", (c) => ({ id: c.ids.deck, from: 1, to: 1 })), reads: true }],
  saveDocVersion: [{ call: screen("saveDocVersion", (c) => ({ id: c.ids.doc, note: "mine" })) }],
  restoreDocVersion: [{ call: screen("restoreDocVersion", (c) => ({ id: c.ids.doc, version: 1 })) }],
  deletePage: [{ call: screen("deletePage", (c) => ({ id: c.ids.page, version: 1 })) }, { call: screen("deletePage", (c) => ({ id: c.ids.doc })) }],
  usageData: [{ call: screen("usageData"), reads: true }],
  transferData: [{ call: screen("transferData"), reads: true }],
  keysData: [{ call: screen("keysData"), reads: true }],
  memoryData: [
    { call: screen("memoryData", () => ({ project: "kiwi-proj", search: { n: "notes.md" } })), reads: true },
    { call: screen("memoryData", () => ({ project: "kiwi-proj", search: { forgotten: "1" } })), reads: true },
  ],
  saveMemory: [{ call: screen("saveMemory", (c) => ({ project: "kiwi-proj", name: "notes.md", text: "---\nname: Taken\ndescription: over\n---\n- x\n", version: c.ids.notesVersion })) }],
  forgetMemory: [{ call: screen("forgetMemory", (c) => ({ project: "kiwi-proj", name: "notes.md", reason: "gone", version: c.ids.notesVersion })) }],
  restoreMemory: [{ call: screen("restoreMemory", (c) => ({ project: "kiwi-proj", id: c.ids.forgottenId })) }],
  createKey: [{ call: screen("createKey", () => ({ label: "mallory-second" })) }],
  revokeKey: [{ call: screen("revokeKey", (c) => ({ id: c.ids.key })) }],
  updatesData: SERVER,
  updateProgress: SERVER,
  checkForUpdates: SERVER,
  installUpdate: SERVER,
  goBackUpdate: SERVER,
  consentData: { reason: "Only filled in by /oauth/authorize." },
  loginData: SIGN_IN,
  accountData: { reason: "Only filled in by /setup, /invite and /reset, whose tokens are the credential." },
  peopleData: [{ call: screen("peopleData"), reads: true }],
  inviteSomeone: [{ call: screen("inviteSomeone", () => ({ email: "friend@example.com", role: "member" })) }],
  cancelInvite: [{ call: screen("cancelInvite", (c) => ({ id: c.ids.invite })) }],
  makeResetLink: [{ call: screen("makeResetLink", (c) => ({ id: c.ids.member })) }],
  setPersonRole: [{ call: screen("setPersonRole", (c) => ({ id: c.ids.member, role: "admin" })) }],
  removePerson: [{ call: screen("removePerson", (c) => ({ id: c.ids.member })) }],
  addPersonBack: [{ call: screen("addPersonBack", (c) => ({ id: c.ids.removed })) }],
  newWorkspaceData: [{ call: screen("newWorkspaceData"), reads: true }],
  workspaceData: [{ call: screen("workspaceData"), reads: true }],
  saveWorkspace: [{ call: screen("saveWorkspace", () => ({ name: "Renamed", slug: "renamed" })) }],
  switchWorkspace: [{ call: screen("switchWorkspace", () => ({ id: W1 })) }],
  // Last: from here on Mallory works in a workspace of Mallory's own making, which is still not workspace 1.
  createWorkspace: [{ call: screen("createWorkspace", () => ({ name: "Mallory's second" })) }],
  // And then deletes it: only that one goes.
  deleteWorkspace: [{ call: screen("deleteWorkspace", () => ({ name: "Mallory's second" })) }],
  // After every screen that reads: it files a doc under workspace 1's project name, in Mallory's own workspace, and
  // the sidebar on any later screen would rightly list that project as Mallory's own.
  createDoc: [{ call: screen("createDoc", () => ({ project: `${MARK}-proj` })) }],
  docFromMarkdown: [{ call: screen("docFromMarkdown", (c) => ({ id: c.ids.md, version: 1 })) }],
  serverOverviewData: SERVER_AREA,
  serverWorkspacesData: SERVER_AREA,
  serverPeopleData: SERVER_AREA,
  serverAuditData: SERVER_AREA,
  serverListData: SERVER_AREA,
  openServerWorkspace: SERVER_AREA,
  setupCheckData: { reason: "The server's own setup (domains, sign-in settings): no workspace data." },
};

test("every route, MCP tool and screen function has a row in the cross-workspace check", async () => {
  const ctx = await setup();
  const routes = [...new Set(ctx.app.routes.map((r) => `${r.method} ${r.path}`))].sort();
  expect(routes).toEqual(Object.keys(ROUTES).sort());
  expect(tools("x").map((t) => t.name).sort()).toEqual(Object.keys(TOOLS).sort());
  expect([...screenFunctions().keys()].sort()).toEqual(Object.keys(SCREENS).sort());
});

test("a workspace's people and agents can't see or change another workspace's data", async () => {
  const ctx = await world();
  // Mallory's own session and agent work, so the refusals below aren't a broken sign-in.
  expect(await (await screen("shellData")(ctx.mallory, ctx)).text()).toContain("mallory");
  expect((await get(() => "/api/artifacts")(ctx.mallory, ctx)).status).toBe(200);

  const before = await snapshot(ctx);
  const leaks: string[] = [];
  const blind: string[] = [];
  const all = [...Object.entries(ROUTES), ...Object.entries(TOOLS).map(([k, v]) => [`tool ${k}`, v] as const), ...Object.entries(SCREENS).map(([k, v]) => [`screen ${k}`, v] as const)];
  for (const [name, row] of all) {
    if (!Array.isArray(row)) continue;
    for (const [i, p] of row.entries()) {
      const theirs = await (await p.call(ctx.mallory, ctx)).text();
      if (theirs.toLowerCase().includes(MARK)) leaks.push(`${name} #${i + 1}: ${theirs.slice(0, 300)}`);
      if (p.reads) {
        const ours = await (await p.call(ctx.yuki, ctx)).text();
        if (!ours.toLowerCase().includes(MARK)) blind.push(`${name} #${i + 1}: ${ours.slice(0, 300)}`);
      }
    }
  }
  expect(leaks).toEqual([]);
  // Workspace 1's own person sees its data through the same calls.
  expect(blind).toEqual([]);
  // Nothing in workspace 1 changed.
  expect(await snapshot(ctx)).toEqual(before);
  // What Mallory made is in her workspace.
  const [{ n }] = await ctx.db`select count(*)::int as n from artifacts where workspace_id = ${ctx.w2}`;
  expect(n).toBeGreaterThanOrEqual(4);
  const [{ k }] = await ctx.db`select count(*)::int as k from api_keys where workspace_id = ${ctx.w2} and label = 'mallory-second'`;
  expect(k).toBe(1);
  const [{ i }] = await ctx.db`select count(*)::int as i from account_links where workspace_id = ${ctx.w2} and email = 'friend@example.com'`;
  expect(i).toBe(1);
});

test("a server from before workspaces: everyone and everything is in workspace 1, and nothing looks different", async () => {
  const ctx = await setup();
  const cookie = await ctx.session("yuki");
  // Someone the release before this one added during an update has no membership yet: they join workspace 1.
  const [late] = await ctx.db`insert into users (provider, subject, login) values ('github', '77', 'late') returning id::int as id`;
  await ctx.db`insert into sessions (id, user_id, expires_at) values (encode(sha256('late-token'), 'hex'), ${late.id}, now() + interval '1 day')`;
  const r = await ctx.req("/agents", { headers: { cookie: "oa_session=late-token" } });
  expect(r.status).toBe(200);
  const [m] = await ctx.db`select workspace_id::int as ws from memberships where user_id = ${late.id}`;
  expect(m).toEqual({ ws: W1 });
  // A page published by the previous release (no workspace column in its insert) is in workspace 1 and listed.
  await ctx.db`insert into artifacts (id, title) values ('oldpage', 'From 0.9.0')`;
  await ctx.db`insert into versions (artifact_id, version, entry, files, total_bytes) values ('oldpage', 1, 'index.html', '[]', 0)`;
  expect(await (await ctx.req("/everything", { headers: { cookie } })).text()).toContain("From 0.9.0");
});

/** Tables whose rows belong to a workspace. */
const WORKSPACE_TABLES = ["artifacts", "versions", "doc_states", "api_keys", "upload_tokens", "account_links", "memberships", "doc_files"];

/**
 * Every SQL template (db`…`, db.in(ws)`…`, db.any`…`, tx`…`) in the app's source, with where it starts, the comment
 * lines just above it, how it reaches the database, and whether it is a piece of another template.
 */
function sqlTemplates(): { at: string; sql: string; above: string; via: "in" | "any" | "tx" | "plain"; piece: boolean }[] {
  const out: { at: string; sql: string; above: string; via: "in" | "any" | "tx" | "plain"; piece: boolean }[] = [];
  const files = [...new Bun.Glob("src/**/*.{ts,tsx}").scanSync({ cwd: new URL("..", import.meta.url).pathname })];
  for (const file of files) {
    // db.ts is where db.in and db.any are made; its comments show them.
    if (file.replaceAll("\\", "/") === "src/db.ts") continue;
    const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    const found: { start: number; end: number; at: string; sql: string; above: string; via: "in" | "any" | "tx" | "plain" }[] = [];
    for (const m of src.matchAll(/\b(db|tx|this\.db)(\.in\([^)]*\)|\.any)?`/g)) {
      const start = m.index! + m[0].length;
      const end = templateEnd(src, start);
      const line = src.slice(0, m.index).split("\n").length;
      const above = src.slice(0, m.index).split("\n").slice(-5).join("\n");
      const via = m[2] === ".any" ? "any" : m[2] ? "in" : m[1] === "tx" ? "tx" : "plain";
      found.push({ start, end, at: `${file}:${line}`, sql: src.slice(start, end), above, via });
    }
    for (const t of found) {
      const piece = found.some((o) => o !== t && o.start < t.start && t.end < o.end);
      out.push({ at: t.at, sql: t.sql, above: t.above, via: t.via, piece });
    }
  }
  return out;
}

/** The index of the backtick that closes a template literal starting at `i`, skipping over `${…}`. */
function templateEnd(s: string, i: number): number {
  for (; i < s.length; i++) {
    if (s[i] === "\\") i++;
    else if (s[i] === "`") return i;
    else if (s[i] === "$" && s[i + 1] === "{") i = exprEnd(s, i + 2);
  }
  throw new Error("unterminated template");
}
function exprEnd(s: string, i: number): number {
  for (let depth = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "`") {
      i = templateEnd(s, i + 1);
    } else if (ch === '"' || ch === "'") {
      for (i++; s[i] !== ch; i++) if (s[i] === "\\") i++;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}" && depth-- === 0) {
      return i;
    }
  }
  throw new Error("unterminated expression");
}

test("every SQL statement on a workspace's tables filters by workspace, or says why it doesn't", () => {
  const touches = new RegExp(`\\b(from|join|into|update)\\s+(${WORKSPACE_TABLES.join("|")})\\b`, "i");
  const all = sqlTemplates();
  // The scan finds the app's queries at all (a broken scan would pass everything).
  expect(all.filter((t) => touches.test(t.sql)).length).toBeGreaterThan(60);
  const unfiltered = all.filter((t) => touches.test(t.sql) && !/workspace_id/.test(t.sql) && !/any-workspace:/.test(t.above)).map((t) => t.at);
  expect(unfiltered).toEqual([]);
});

test("every SQL statement on a workspace's tables names its workspace to the database, and every one that sees them all says why", () => {
  const touches = new RegExp(`\\b(from|join|into|update)\\s+(${[...WORKSPACE_TABLES, "workspaces"].join("|")})\\b`, "i");
  const all = sqlTemplates();
  // A plain db`…` on these tables gets nothing back where the database keeps workspaces apart; a piece of a bigger
  // query runs with that query, and a transaction (tx`…`) names its workspace when it begins.
  const plain = all.filter((t) => t.via === "plain" && !t.piece && touches.test(t.sql)).map((t) => t.at);
  expect(plain).toEqual([]);
  const anyAll = all.filter((t) => t.via === "any");
  expect(anyAll.length).toBeGreaterThan(10);
  expect(anyAll.filter((t) => !/any-workspace:/.test(t.above)).map((t) => t.at)).toEqual([]);
});
