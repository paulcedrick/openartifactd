import { describe, expect, test } from "bun:test";
import { Artifacts, COUNT_CAP } from "../src/artifacts.ts";
import { makeStorage } from "../src/storage.ts";
import { json, setup } from "./helpers.ts";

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
  const artifacts = new Artifacts(ctx.db, makeStorage(ctx.cfg.storage), ctx.cfg.maxUploadBytes);
  return { ...ctx, key, other, ids, artifacts, publish };
}

describe("search", () => {
  test("matches title, summary and project, any case, and escapes LIKE wildcards", async () => {
    const { artifacts, ids } = await library();
    const ids_ = async (q: string) => (await artifacts.search({ q })).items.map((a) => a.id).sort();
    expect(await ids_("INFRA PLAN")).toEqual([ids.plan]);
    expect(await ids_("churn")).toEqual([ids.report]); // in the summary only
    expect(await ids_("metrics")).toEqual([ids.report]);
    expect(await ids_("%")).toEqual([]);
    expect(await ids_("_")).toEqual([]);
  });

  test("filters by project, no project, agent and tag, and says who published the latest version", async () => {
    const { artifacts, ids, req, other } = await library();
    await req(`/api/artifacts/${ids.plan}/versions`, json({ html: page("Q1 infra plan", "v2") }, other));
    const one = async (f: Parameters<Artifacts["search"]>[0]) => (await artifacts.search(f)).items.map((a) => a.id).sort();
    expect(await one({ projects: ["metrics"] })).toEqual([ids.report]);
    expect(await one({ noProject: true })).toEqual([ids.notes]);
    expect(await one({ projects: ["infra"], noProject: true })).toEqual([ids.notes, ids.plan].sort());
    expect(await one({ agents: ["codex-ci"] })).toEqual([ids.report]); // who created the page, not who updated it
    expect(await one({ tags: ["plan", "report"] })).toEqual([ids.plan, ids.report].sort());
    const [plan] = (await artifacts.search({ q: "infra plan" })).items;
    expect(plan).toMatchObject({ id: ids.plan, agent: "claude-yuki", by: "codex-ci", latest_version: 2 });
  });

  test("pages through results in each sort order", async () => {
    const { artifacts } = await library();
    const titles = async (sort: "updated" | "created" | "title", offset = 0) => (await artifacts.search({ sort, limit: 2, offset, count: true }));
    const first = await titles("title");
    expect(first.items.map((a) => a.title)).toEqual(["Loose notes", "Q1 infra plan"]);
    expect(first).toMatchObject({ more: true, total: 3, capped: false });
    const second = await titles("title", 2);
    expect(second.items.map((a) => a.title)).toEqual(["Weekly metrics report"]);
    expect(second.more).toBe(false);
    expect((await titles("updated")).items.map((a) => a.title)).toEqual(["Loose notes", "Weekly metrics report"]);
    expect((await titles("created")).items.map((a) => a.title)).toEqual(["Loose notes", "Weekly metrics report"]);
    // Without count, nothing is counted.
    expect((await artifacts.search({ limit: 1 })).total).toBeNull();
  });

  test("a broad search stops counting at the cap, and the pages say so", async () => {
    const { db, artifacts, req, session } = await library();
    await db`insert into artifacts (id, title, summary) select 'bulk' || g, 'Bulk page ' || g, 'Bulk' from generate_series(1, ${COUNT_CAP + 5}) g`;
    const r = await artifacts.search({ q: "bulk", limit: 24, count: true });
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
    expect((await artifacts.facets()).total).toBe(3);
    expect((await artifacts.projectSummaries()).map((p) => p.name)).toContain("infra");
    // Another instance's publish (here, the app's) shows up once the cache expires or this instance publishes.
    const app = artifacts;
    await publish({ html: page("Design review"), project: "design" });
    expect((await app.facets()).total).toBe(3);
    await app.publish({ files: [{ path: "index.html", data: new TextEncoder().encode(page("Another")) }] }, {});
    expect((await app.facets()).total).toBe(5);
    expect((await app.projectSummaries()).map((p) => p.name)).toContain("design");
    expect(await app.projectSummary("design")).toMatchObject({ name: "design", pages: 1 });
    expect(await app.projectSummary("nope")).toBeNull();
  });

  test("the search index exists and Postgres uses it", async () => {
    const { db } = await library();
    const [idx] = await db`select indexname from pg_indexes where tablename = 'artifacts' and indexname = 'artifacts_search_trgm'`;
    expect(idx?.indexname).toBe("artifacts_search_trgm");
    // Three rows are cheaper to read than an index, so make the planner prefer the index, as it would with many.
    const plan = await db.begin(async (tx) => {
      await tx`set local enable_seqscan = off`;
      const rows = await tx.unsafe(`explain select id from artifacts a where (a.title || ' ' || a.summary || ' ' || coalesce(a.project, '')) ilike '%infra%'`);
      return rows.map((r: { "QUERY PLAN": string }) => r["QUERY PLAN"]).join("\n");
    });
    expect(plan).toContain("artifacts_search_trgm");
  });
});
