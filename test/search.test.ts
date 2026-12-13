import { describe, expect, test } from "bun:test";
import { Artifacts, COUNT_CAP, pageText } from "../src/artifacts.ts";
import { makeStorage } from "../src/storage.ts";
import { json, setup } from "./helpers.ts";
import { FIRST_WORKSPACE as W1 } from "../src/workspaces.ts";

const page = (title: string, body = "") => `<!doctype html><title>${title}</title><p>${body}</p>`;

async function library() {
  const ctx = await setup();
  const key = await ctx.apiKey("claude-yuki");
  const other = await ctx.apiKey("codex-ci");
  const publish = async (body: Record<string, unknown>, k = key) => ((await (await ctx.req("/api/artifacts", json(body, k))).json()) as { id: string }).id;
  const ids = {
    plan: await publish({ html: page("Q1 infra plan", "Move backups to week 2."), project: "infra", tags: ["plan"] }),
    report: await publish({ html: page("Weekly metrics report", "Signups and churn."), project: "metrics", tags: ["report"] }, other),
    notes: await publish({ html: page("Loose notes", "Pricing ideas for later.") }),
  };
  const artifacts = new Artifacts(ctx.appDb, makeStorage(ctx.cfg.storage), ctx.cfg.maxUploadBytes);
  return { ...ctx, key, other, ids, artifacts, publish };
}

describe("search", () => {
  test("matches title, summary and project, any case, and ignores punctuation-only searches", async () => {
    const { artifacts, ids } = await library();
    const ids_ = async (q: string) => (await artifacts.search(W1, { q })).items.map((a) => a.id).sort();
    expect(await ids_("INFRA PLAN")).toEqual([ids.plan]);
    expect(await ids_("churn")).toEqual([ids.report]); // in the summary only
    expect(await ids_("metrics")).toEqual([ids.report]);
    expect(await ids_("%")).toEqual([]);
    expect(await ids_("_")).toEqual([]);
  });

  test("filters by project, no project, agent and tag, and says who published the latest version", async () => {
    const { artifacts, ids, req, other } = await library();
    await req(`/api/artifacts/${ids.plan}/versions`, json({ html: page("Q1 infra plan", "v2") }, other));
    const one = async (f: Parameters<Artifacts["search"]>[1]) => (await artifacts.search(W1, f)).items.map((a) => a.id).sort();
    expect(await one({ projects: ["metrics"] })).toEqual([ids.report]);
    expect(await one({ noProject: true })).toEqual([ids.notes]);
    expect(await one({ projects: ["infra"], noProject: true })).toEqual([ids.notes, ids.plan].sort());
    expect(await one({ agents: ["codex-ci"] })).toEqual([ids.report]); // who created the page, not who updated it
    expect(await one({ tags: ["plan", "report"] })).toEqual([ids.plan, ids.report].sort());
    const [plan] = (await artifacts.search(W1, { q: "infra plan" })).items;
    expect(plan).toMatchObject({ id: ids.plan, agent: "claude-yuki", by: "codex-ci", latest_version: 2 });
  });

  test("pages through results in each sort order", async () => {
    const { artifacts } = await library();
    const titles = async (sort: "updated" | "created" | "title", offset = 0) => (await artifacts.search(W1, { sort, limit: 2, offset, count: true }));
    const first = await titles("title");
    expect(first.items.map((a) => a.title)).toEqual(["Loose notes", "Q1 infra plan"]);
    expect(first).toMatchObject({ more: true, total: 3, capped: false });
    const second = await titles("title", 2);
    expect(second.items.map((a) => a.title)).toEqual(["Weekly metrics report"]);
    expect(second.more).toBe(false);
    expect((await titles("updated")).items.map((a) => a.title)).toEqual(["Loose notes", "Weekly metrics report"]);
    expect((await titles("created")).items.map((a) => a.title)).toEqual(["Loose notes", "Weekly metrics report"]);
    // Without count, nothing is counted.
    expect((await artifacts.search(W1, { limit: 1 })).total).toBeNull();
  });

  test("a broad search stops counting at the cap, and the pages say so", async () => {
    const { db, artifacts, req, session } = await library();
    await db`insert into artifacts (workspace_id, id, title, summary) select ${W1}, 'bulk' || g, 'Bulk page ' || g, 'Bulk' from generate_series(1, ${COUNT_CAP + 5}) g`;
    const r = await artifacts.search(W1, { q: "bulk", limit: 24, count: true });
    expect(r).toMatchObject({ total: COUNT_CAP, capped: true, more: true });
    expect(r.items).toHaveLength(24);
    const cookie = await session();
    const html = await (await req("/everything?q=bulk", { headers: { cookie } })).text();
    expect(html).toContain("1,000+");
    // Unfiltered, the exact number comes from the facets.
    const all = await (await req("/everything", { headers: { cookie } })).text();
    expect(all).toMatch(new RegExp(`of (<!-- -->)?${COUNT_CAP + 8}<`));
  });

  test("facets and project lists refresh as soon as something is published", async () => {
    const { artifacts, publish } = await library();
    expect((await artifacts.facets(W1)).total).toBe(3);
    expect((await artifacts.projectSummaries(W1)).map((p) => p.name)).toContain("infra");
    // Another instance's publish (here, the app's) shows up once the cache expires or this instance publishes.
    const app = artifacts;
    await publish({ html: page("Design review"), project: "design" });
    expect((await app.facets(W1)).total).toBe(3);
    await app.publish(W1, { files: [{ path: "index.html", data: new TextEncoder().encode(page("Another")) }] }, {});
    expect((await app.facets(W1)).total).toBe(5);
    expect((await app.projectSummaries(W1)).map((p) => p.name)).toContain("design");
    expect(await app.projectSummary(W1, "design")).toMatchObject({ name: "design", pages: 1 });
    expect(await app.projectSummary(W1, "nope")).toBeNull();
  });

  test("the search index exists and Postgres uses it", async () => {
    const { db } = await library();
    const names = (await db`select indexname from pg_indexes where tablename = 'artifacts'`).map((r: { indexname: string }) => r.indexname);
    expect(names).toContain("artifacts_search_idx");
    expect(names).not.toContain("artifacts_search_trgm");
    // Three rows are cheaper to read than an index, so make the planner prefer the index, as it would with many.
    const plan = await db.begin(async (tx) => {
      await tx`set local enable_seqscan = off`;
      const rows = await tx.unsafe(`explain select id from artifacts a where a.search @@ to_tsquery('english', 'infra:*')`);
      return rows.map((r: { "QUERY PLAN": string }) => r["QUERY PLAN"]).join("\n");
    });
    expect(plan).toContain("artifacts_search_idx");
  });
});

describe("full-text search", () => {
  const long = "Background. ".repeat(40); // pushes later words past the 220-character summary
  async function texts() {
    const ctx = await library();
    const more = {
      body: await ctx.publish({ html: page("Storage costs review", `${long} The kubernetes clusters are oversized for the nightly batch.`), project: "infra" }),
      phrase: await ctx.publish({ html: page("Launch checklist", `${long} Rollout plans for the mobile app, and a pricing page.`) }),
    };
    return { ...ctx, ids: { ...ctx.ids, ...more } };
  }
  const found = async (a: Artifacts, q: string, f: Parameters<Artifacts["search"]>[1] = {}) => (await a.search(W1, { q, ...f })).items.map((x) => x.id);

  test("finds words in any order, as prefixes, in other forms, and in the page text", async () => {
    const { artifacts, ids } = await texts();
    expect(await found(artifacts, "plan infra")).toEqual([ids.plan]);
    expect(await found(artifacts, "pri")).toEqual(expect.arrayContaining([ids.notes, ids.phrase]));
    expect(await found(artifacts, "kubernetes")).toEqual([ids.body]); // only in the page text, past the summary
    expect(await found(artifacts, "kubernetes cluster")).toEqual([ids.body]); // "clusters" in the page
    expect(await found(artifacts, "nightly kubernetes")).toEqual([ids.body]);
    expect(await found(artifacts, "kubernetes pricing")).toEqual([]);
  });

  test("reads quotes, or and minus as a web search", async () => {
    const { artifacts, ids } = await texts();
    expect(await found(artifacts, '"rollout plans"')).toEqual([ids.phrase]);
    expect(await found(artifacts, '"plans rollout"')).toEqual([]);
    expect((await found(artifacts, "kubernetes or churn")).sort()).toEqual([ids.body, ids.report].sort());
    expect(await found(artifacts, "pricing -launch")).toEqual([ids.notes]);
  });

  test("puts the best match first, and marks matches in the page text", async () => {
    const { artifacts, ids } = await texts();
    // "pricing" is in the notes' summary (weight B) but only in the launch checklist's page text (weight C).
    const r = await artifacts.search(W1, { q: "pricing" });
    expect(r.items.map((x) => x.id)).toEqual([ids.notes, ids.phrase]);
    const body = (await artifacts.search(W1, { q: "kubernetes" })).items[0]!;
    expect(body.snippet).toContain("\u27e6kubernetes\u27e7");
    // A match in the title alone has no passage of page text to show.
    const title = (await artifacts.search(W1, { q: "storage" })).items.find((x) => x.id === ids.body)!;
    expect(title.snippet).toBeNull();
    // Other orders still apply when asked for, and the API keeps newest first unless told otherwise.
    expect((await artifacts.search(W1, { q: "pricing", sort: "updated" })).items.map((x) => x.id)).toEqual([ids.phrase, ids.notes]);
  });

  test("the API and the Everything page search the page text", async () => {
    const { req, key, ids, session } = await texts();
    const api = async (qs: string) => ((await (await req(`/api/artifacts?${qs}`, { headers: { authorization: `Bearer ${key}` } })).json()) as { artifacts: { id: string }[] }).artifacts.map((a) => a.id);
    expect(await api("q=pricing")).toEqual([ids.phrase, ids.notes]);
    expect(await api("q=pricing&sort=relevance")).toEqual([ids.notes, ids.phrase]);
    const cookie = await session();
    const html = await (await req("/everything?q=kubernetes", { headers: { cookie } })).text();
    expect(html).toContain("Storage costs review");
    expect(html).toContain("<mark");
    expect(html).toContain("Best match");
  });

  test("pages without stored text are filled in from their files", async () => {
    const { artifacts, db, ids } = await texts();
    await db`update artifacts set body = '', body_version = null`;
    expect(await found(artifacts, "kubernetes")).toEqual([]);
    expect(await artifacts.fillPageText(2)).toBe(5);
    expect(await found(artifacts, "kubernetes")).toEqual([ids.body]);
    expect(await artifacts.fillPageText()).toBe(0);
  });

  test("page text leaves out markup, scripts and styles", () => {
    const text = pageText(`<!doctype html><title>Plan</title><html><head><title>T</title><style>.a{color:red}</style></head><body><!-- note --><h1>Q3&nbsp;plan</h1>
      <script>var secret = 1</script><p>Costs &amp; risks &#8211; &lt;draft&gt;</p><svg><text>chart</text></svg></body></html>`);
    expect(text).toBe("Q3 plan Costs & risks \u2013 <draft>");
  });
});
