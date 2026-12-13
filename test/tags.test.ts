// Browsing by tag: the tags index, a tag's page across projects, and renaming or merging tags.

import { describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Artifacts, similarTags } from "../src/artifacts.ts";
import { makeStorage } from "../src/storage.ts";
import { callScreen, json, screenResult, setup } from "./helpers.ts";
import { FIRST_WORKSPACE as W1 } from "../src/workspaces.ts";

const page = (title: string) => `<!doctype html><title>${title}</title><p>${title}</p>`;

/** Five pages over two projects; a sixth in another workspace that shares a tag. */
async function library() {
  const t = await setup({ ADMIN_USERS: "boss" });
  const key = await t.apiKey("claude-code");
  const publish = async (title: string, project: string | null, tags: string[]) =>
    ((await (await t.req("/api/artifacts", json({ html: page(title), title, project, tags }, key))).json()) as { id: string }).id;
  const ids = {
    plan: await publish("Cloud plan", "openartifactd", ["cloud", "plan"]),
    p1: await publish("Phase 1 walkthrough", "openartifactd", ["managed-cloud", "walkthrough"]),
    p2: await publish("Phase 2 walkthrough", "openartifactd", ["managed-cloud", "walkthrough"]),
    both: await publish("Billing notes", "billing", ["cloud", "managed-cloud"]),
    home: await publish("Home walkthrough", "tasq", ["home", "walkthrough"]),
  };
  const [w2] = await t.db`insert into workspaces (slug, name) values ('two', 'Two') returning id`;
  await t.db`insert into artifacts (workspace_id, id, title, summary, tags) values (${w2.id}, 'elsewhere1', 'Elsewhere', '', '{cloud,secret-tag}')`;
  const artifacts = new Artifacts(t.db, makeStorage(t.cfg.storage), t.cfg.maxUploadBytes);
  const tagsOf = async (id: string) => (await t.db`select tags from artifacts where id = ${id}`)[0].tags as string[];
  return { ...t, key, publish, ids, artifacts, tagsOf, w2: Number(w2.id) };
}

describe("tags", () => {
  test("the index lists this workspace's tags with counts and projects, most used first", async () => {
    const { artifacts } = await library();
    const tags = await artifacts.tags(W1);
    expect(tags.map((x) => x.tag)).not.toContain("secret-tag");
    expect(tags.slice(0, 2).map((x) => [x.tag, x.artifacts])).toEqual([
      ["managed-cloud", 3],
      ["walkthrough", 3],
    ]);
    expect(tags.find((x) => x.tag === "walkthrough")!.projects.sort()).toEqual(["openartifactd", "tasq"]);
  });

  test("a tag's page spans projects, narrows by another tag (all of them) and 404s for an unknown tag", async () => {
    const { req, session } = await library();
    const cookie = await session("yuki");
    const get = async (path: string) => (await req(path, { headers: { cookie } })).text();

    const cloud = await get("/t/managed-cloud");
    expect(cloud).toContain("Phase 1 walkthrough");
    expect(cloud).toContain("Billing notes"); // another project
    expect(cloud).not.toContain("Home walkthrough");
    expect(cloud).toContain("2 projects");

    // managed-cloud and walkthrough: both, not either.
    const narrowed = await screenResult<{ items: { title: string }[]; total: number }>(
      await callScreen(req, "tagData", cookie, { tag: "managed-cloud", search: { tag: ["walkthrough"] } }),
    );
    expect("items" in narrowed && narrowed.items.map((i) => i.title).sort()).toEqual(["Phase 1 walkthrough", "Phase 2 walkthrough"]);
    expect("total" in narrowed && narrowed.total).toBe(2);

    expect((await req("/t/secret-tag", { headers: { cookie } })).status).toBe(404);
    expect((await req("/t/nope", { headers: { cookie } })).status).toBe(404);
  });

  test("the tag page suggests similar tags, and the tags index links to each tag's page", async () => {
    const { req, session } = await library();
    const cookie = await session("yuki");
    const cloud = await (await req("/t/managed-cloud", { headers: { cookie } })).text();
    expect(cloud).toContain("Similar tags");
    expect(cloud).toContain('href="/t/cloud"');
    const index = await (await req("/tags", { headers: { cookie } })).text();
    expect(index).toContain('href="/t/walkthrough"');
    const found = await (await req("/tags?q=walk", { headers: { cookie } })).text();
    expect(found).toContain('href="/t/walkthrough"');
    expect(found).not.toContain('href="/t/home"');
  });

  test("merging moves a tag onto every artifact that had it, keeps one copy, and makes no new version", async () => {
    const { artifacts, ids, tagsOf, db, w2 } = await library();
    const r = await artifacts.renameTag(W1, "cloud", "Managed-Cloud ");
    expect(r).toEqual({ tag: "managed-cloud", artifacts: 2 });
    expect(await tagsOf(ids.plan)).toEqual(["managed-cloud", "plan"]);
    expect(await tagsOf(ids.both)).toEqual(["managed-cloud"]);
    expect((await artifacts.tags(W1)).find((x) => x.tag === "managed-cloud")!.artifacts).toBe(4);
    expect((await artifacts.tags(W1)).map((x) => x.tag)).not.toContain("cloud");
    // Another workspace's tags stay as they were.
    expect((await artifacts.tags(w2 as never)).map((x) => x.tag).sort()).toEqual(["cloud", "secret-tag"]);
    const [{ n }] = await db`select count(*)::int as n from versions where artifact_id = ${ids.plan}`;
    expect(n).toBe(1);
  });

  test("only owners and admins can rename tags", async () => {
    const { req, session, db, tagsOf, ids } = await library();
    const sam = await session("sam", { subject: "2" });
    const refused = await screenResult(await callScreen(req, "renameTag", sam, { from: "walkthrough", to: "demo" }));
    expect(refused).toEqual({ error: "Only the workspace's owners and admins can rename tags." });
    expect(await tagsOf(ids.p1)).toContain("walkthrough");

    const ana = await session("ana", { subject: "1" });
    await db`update memberships set role = 'admin' where user_id = (select id from users where login = 'ana')`;
    const done = await screenResult(await callScreen(req, "renameTag", ana, { from: "walkthrough", to: "demo" }));
    expect(done).toEqual({ tag: "demo", artifacts: 3 });
    expect(await tagsOf(ids.p1)).toEqual(["managed-cloud", "demo"]);
    expect(await screenResult(await callScreen(req, "renameTag", ana, { from: "demo", to: "  " }))).toEqual({ error: "A tag needs a name." });
  });

  test("similar tags: another spelling or a whole hyphenated part, not any shared letters", () => {
    expect(similarTags("deploy", ["deploys", "de-ploy", "deployment"]).sort()).toEqual(["de-ploy", "deploys"]);
    expect(similarTags("managed-cloud", ["cloud", "managed", "clouds", "home"]).sort()).toEqual(["cloud", "managed"]);
    expect(similarTags("cloud", ["managed-cloud", "cloudflare"])).toEqual(["managed-cloud"]);
    expect(similarTags("home", ["homepage", "home"])).toEqual([]);
  });
});

describe("search by tag", () => {
  test("allTags needs every tag, where tags needs any; oldest lists the first made first", async () => {
    const { artifacts, ids } = await library();
    const found = async (f: Parameters<Artifacts["search"]>[1]) => (await artifacts.search(W1, f)).items.map((a) => a.id).sort();
    expect(await found({ allTags: ["managed-cloud", "walkthrough"] })).toEqual([ids.p1, ids.p2].sort());
    expect(await found({ tags: ["managed-cloud", "walkthrough"] })).toEqual([ids.p1, ids.p2, ids.both, ids.home].sort());
    const oldest = (await artifacts.search(W1, { allTags: ["managed-cloud"], sort: "oldest" })).items.map((a) => a.id);
    expect(oldest).toEqual([ids.p1, ids.p2, ids.both]);
  });
});

/** The official MCP client, connected with an agent's key. */
async function agent(t: Awaited<ReturnType<typeof library>>) {
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost:8787/mcp"), {
    requestInit: { headers: { authorization: `Bearer ${t.key}` } },
    fetch: (input, init) => t.app.fetch(new Request(input, init)) as Promise<Response>,
  });
  const client = new Client({ name: "test-agent", version: "1.0.0" });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    return { error: !!r.isError, text: (r.content as { text: string }[])[0]!.text, data: r.structuredContent as Record<string, unknown> };
  };
  return call;
}

describe("agents and tags", () => {
  test("a tag has one spelling: case, spaces and underscores all become the same tag", async () => {
    const t = await library();
    const id = await t.publish("Spelled three ways", "openartifactd", ["Managed Cloud", "managed_cloud", "  -Plan-  "]);
    expect(await t.tagsOf(id)).toEqual(["managed-cloud", "plan"]);
  });

  test("list_tags tells an agent which tags exist, counted inside a project when asked", async () => {
    const t = await library();
    const call = await agent(t);
    const all = await call("list_tags", {});
    const counts = Object.fromEntries((all.data.tags as { tag: string; artifacts: number }[]).map((x) => [x.tag, x.artifacts]));
    expect(counts).toMatchObject({ "managed-cloud": 3, walkthrough: 3, cloud: 2 });
    expect(counts["secret-tag"]).toBeUndefined();
    expect(all.text).toContain("- managed-cloud: 3 (billing, openartifactd)");
    const inTasq = await call("list_tags", { project: "tasq" });
    expect((inTasq.data.tags as { tag: string; artifacts: number }[]).map((x) => [x.tag, x.artifacts])).toEqual([
      ["home", 1],
      ["walkthrough", 1],
    ]);
  });

  test("update_artifact replaces tags and moves projects with no new version; refuses a doc's title and unknown ids", async () => {
    const t = await library();
    const call = await agent(t);
    const r = await call("update_artifact", { id: t.ids.plan, tags: ["managed-cloud", "Plan"], project: "cloud" });
    expect(r.error).toBe(false);
    expect(r.data).toMatchObject({ tags: ["managed-cloud", "plan"], project: "cloud" });
    expect(await t.tagsOf(t.ids.plan)).toEqual(["managed-cloud", "plan"]);
    const [{ n }] = await t.db`select count(*)::int as n from versions where artifact_id = ${t.ids.plan}`;
    expect(n).toBe(1);
    // The tag pages follow at once.
    expect((await t.artifacts.tags(W1)).find((x) => x.tag === "managed-cloud")!.artifacts).toBe(4);

    const doc = ((await (await t.req("/api/docs", json({ markdown: "# Notes" }, t.key))).json()) as { id: string }).id;
    const titled = await call("update_artifact", { id: doc, title: "Renamed" });
    expect(titled).toMatchObject({ error: true });
    expect(titled.text).toContain("first heading");
    expect((await call("update_artifact", { id: doc, tags: ["notes"] })).data).toMatchObject({ tags: ["notes"] });
    expect(await call("update_artifact", { id: "nope1234", tags: ["x"] })).toMatchObject({ error: true, text: "No artifact with id nope1234." });
  });

  test("list_artifacts and the API match every tag asked for, not any", async () => {
    const t = await library();
    const call = await agent(t);
    const found = await call("list_artifacts", { tags: ["managed-cloud", "walkthrough"] });
    expect((found.data.artifacts as { id: string }[]).map((a) => a.id).sort()).toEqual([t.ids.p1, t.ids.p2].sort());
    const api = (await (await t.req("/api/artifacts?tag=cloud&tag=managed-cloud", { headers: { authorization: `Bearer ${t.key}` } })).json()) as { artifacts: { id: string }[] };
    expect(api.artifacts.map((a) => a.id)).toEqual([t.ids.both]);
  });

  test("the API lists tags and changes an artifact's tags; it needs a key and a real id", async () => {
    const t = await library();
    const auth = { authorization: `Bearer ${t.key}` };
    const tags = (await (await t.req("/api/tags?project=tasq", { headers: auth })).json()) as { tags: { tag: string }[] };
    expect(tags.tags.map((x) => x.tag)).toEqual(["home", "walkthrough"]);
    const patch = (id: string, body: unknown, headers: Record<string, string> = auth) =>
      t.req(`/api/artifacts/${id}`, { method: "PATCH", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
    const ok = await patch(t.ids.home, { tags: "home, Home Page" });
    expect(ok.status).toBe(200);
    expect(await t.tagsOf(t.ids.home)).toEqual(["home", "home-page"]);
    expect((await patch(t.ids.home, { tags: ["x"] }, {})).status).toBe(401);
    expect(await t.tagsOf(t.ids.home)).toEqual(["home", "home-page"]);
    expect((await patch("nope1234", { tags: ["x"] })).status).toBe(404);
  });

  test("anyone in the workspace can change a page's tags from its details", async () => {
    const t = await library();
    const sam = await t.session("sam", { subject: "2" });
    const r = await screenResult(await callScreen(t.req, "saveTags", sam, { id: t.ids.home, tags: ["home", " Needs Review "] }));
    expect(r).toEqual({ tags: ["home", "needs-review"] });
    expect(await t.tagsOf(t.ids.home)).toEqual(["home", "needs-review"]);
  });
});
