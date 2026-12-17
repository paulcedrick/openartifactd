// The second lock: the database itself keeps each workspace's rows to that workspace (migration 0011, src/db.ts).
// Every other test runs the app as an ordinary database user too (see helpers.ts), so the whole app works with it;
// these check the lock itself. With the owner (the bundled database), the whole suite passes as before: TEST_AS_OWNER=1.

import { expect, test as bunTest } from "bun:test";
import { runChecks } from "../src/setup-check.ts";
import { Updates } from "../src/updates.ts";
import { Installer } from "../src/installer.ts";
import { FIRST_WORKSPACE as W1, Workspaces, type WorkspaceId } from "../src/workspaces.ts";
import { json, setup } from "./helpers.ts";

// TEST_AS_OWNER=1 runs the app as the tables' owner, which the lock doesn't apply to.
const test = bunTest.skipIf(!!process.env.TEST_AS_OWNER);

const TABLES = ["workspaces", "memberships", "artifacts", "versions", "doc_states", "doc_files", "api_keys", "upload_tokens", "account_links", "memory_notebooks", "memory_changes"];

/** Two workspaces with a row of their own in every workspace table. */
async function twoWorkspaces() {
  const t = await setup({ WORKSPACES: "many" });
  const owner = await t.auth.upsertUser({ provider: "github", subject: "1", login: "ana", name: "Ana", email: null, avatar_url: null });
  const w2 = (await new Workspaces(t.db).create({ name: "Two" }, owner.id)).id;
  const keys = { [W1]: await t.apiKey("agent-one"), [w2]: (await t.auth.createKey(w2, "agent-two", owner.id)).key };
  const pages: Record<number, string> = {};
  for (const ws of [W1, w2]) {
    const page = await t.req("/api/artifacts", json({ html: `<title>Page ${ws}</title>` }, keys[ws]));
    pages[ws] = ((await page.json()) as { id: string }).id;
    const doc = ((await (await t.req("/api/docs", json({ markdown: `# Doc ${ws}` }, keys[ws]))).json()) as { id: string }).id;
    await t.db`insert into doc_files (workspace_id, artifact_id, name, size) values (${ws}, ${doc}, 'a.png', 10)`;
    await t.db`insert into upload_tokens (workspace_id, id, meta, expires_at) values (${ws}, ${`u${ws}`}, '{}', now() + interval '1 hour')`;
    await t.db`insert into account_links (workspace_id, token_hash, kind, email, expires_at) values (${ws}, ${`l${ws}`}, 'invite', 'x@example.com', now() + interval '1 day')`;
    await t.db`insert into memberships (workspace_id, user_id, role) values (${ws}, ${owner.id}, 'owner') on conflict do nothing`;
    const [n] = await t.db`insert into memory_notebooks (workspace_id, project, name, text, version) values (${ws}, 'cloud', 'MEMORY.md', ${`# Memory ${ws}`}, 'v1') returning id`;
    await t.db`insert into memory_changes (workspace_id, notebook_id, kind, text) values (${ws}, ${n.id}, 'create', ${`# Memory ${ws}`})`;
  }
  return { ...t, w2, pages, owner };
}

test("the app's database user with no workspace named gets nothing from any workspace table, and can add nothing", async () => {
  const t = await twoWorkspaces();
  expect(t.appDb.locked).toBe(true);
  for (const table of TABLES) {
    const [{ n: all }] = await t.db.unsafe(`select count(*)::int as n from ${table}`);
    const [{ n: seen }] = await t.appDb.unsafe(`select count(*)::int as n from ${table}`);
    expect({ table, all: all > 1, seen }).toEqual({ table, all: true, seen: 0 });
  }
  await expect(t.appDb`insert into memberships (workspace_id, user_id) values (${t.w2}, ${t.owner.id})`).rejects.toThrow(/row-level security/);
});

test("a query that forgets its workspace filter still gets and changes only its own workspace's rows", async () => {
  const t = await twoWorkspaces();
  const ids = async (ws: WorkspaceId) => (await t.appDb.in(ws)`select id from artifacts where kind = 'page'`).map((r: { id: string }) => r.id);
  expect(await ids(W1)).toEqual([t.pages[W1]]);
  expect(await ids(t.w2)).toEqual([t.pages[t.w2]]);
  // Another workspace's page by its id, as a query missing `and workspace_id = …` would reach it.
  expect(await t.appDb.in(W1)`update artifacts set title = 'taken' where id = ${t.pages[t.w2]} returning id`).toEqual([]);
  expect(await t.appDb.in(W1)`delete from versions where artifact_id = ${t.pages[t.w2]} returning artifact_id`).toEqual([]);
  await expect(t.appDb.in(W1)`insert into api_keys (workspace_id, label, key_hash, prefix) values (${t.w2}, 'sneak', 'h', 'p')`).rejects.toThrow(/row-level security/);
  expect((await t.db`select title from artifacts where id = ${t.pages[t.w2]}`)[0].title).toBe(`Page ${t.w2}`);
  // The few queries marked any-workspace see them all.
  expect((await t.appDb.any`select id from artifacts where kind = 'page' order by id`).length).toBe(2);
  // The workspace is named for one transaction: pooled connections, used many at once, never keep it.
  await Promise.all(Array.from({ length: 30 }, (_, i) => t.appDb.in(i % 2 ? W1 : t.w2)`select 1 from artifacts`));
  const after = await Promise.all(Array.from({ length: 30 }, () => t.appDb`select count(*)::int as n from artifacts`));
  expect(after.map(([r]) => r.n)).toEqual(Array(30).fill(0));
});

test("the setup check says when the database keeps workspaces apart", async () => {
  // No updater to ask: the check would wait on it.
  const t = await setup({ UPDATER_URL: "off" });
  const updates = new Updates(t.cfg.updates, t.cfg.version);
  const parts = { cfg: t.cfg, storage: t.storage, accounts: t.app.accounts, updates, installer: new Installer(t.cfg.updater, updates) };
  const summary = async (db: typeof t.db) =>
    (await runChecks({ ...parts, db }, (async () => Response.json({ error: "bad_verification_code" })) as unknown as typeof fetch)).groups
      .flatMap((g) => g.checks)
      .find((c) => c.id === "database")!.summary;
  expect(await summary(t.appDb)).toContain("keeps each workspace's rows to itself");
  expect(await summary(t.db)).not.toContain("row-level security");
});
