import { expect, test } from "bun:test";
import { SQL } from "bun";
import { openDb } from "../src/db.ts";
import { loadMigrations, migrate, SchemaTooNewError, type Migration } from "../src/migrate.ts";

const DB_URL = process.env.TEST_DATABASE_URL!;

/** Runs `fn` with the URL of a database of its own, so the shared test schema isn't touched. */
async function withDatabase(fn: (url: string) => Promise<void>) {
  const name = `oa_migrate_${process.pid}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const admin = new SQL(DB_URL);
  await admin.unsafe(`create database ${name}`);
  const url = new URL(DB_URL);
  url.pathname = `/${name}`;
  try {
    await fn(url.toString());
  } finally {
    await admin.unsafe(`drop database if exists ${name} with (force)`);
    await admin.close();
  }
}

const baseline = loadMigrations()[0]!;
const add = (id: number, name: string, sql: string, breaksOlder = false): Migration => ({
  id,
  name: `${String(id).padStart(4, "0")}_${name}`,
  sql,
  breaksOlder,
});

async function tables(sql: SQL): Promise<string[]> {
  const rows = await sql`select table_name from information_schema.tables where table_schema = current_schema() order by 1`;
  return rows.map((r: { table_name: string }) => r.table_name);
}

test("the bundled migrations are numbered from 1 with no gaps, and released ones only add", () => {
  const all = loadMigrations();
  expect(all.map((m) => m.id)).toEqual(all.map((_, i) => i + 1));
  // The baseline carries the one-time users.github_id conversion from before migrations existed; after it, removing
  // or changing anything needs a `-- breaks-older` line (docs/migrations.md).
  for (const m of all.slice(1)) {
    if (m.breaksOlder) continue;
    const body = m.sql.replace(/--.*$/gm, "");
    expect({ name: m.name, removes: /\b(drop\s+(table|column)|rename\b|alter\s+column\s+\w+\s+(type|set\s+not\s+null|drop\s+default))/i.test(body) }).toEqual({
      name: m.name,
      removes: false,
    });
  }
});

test("a database from before sign-in providers keeps its users and their sessions", async () => {
  await withDatabase(async (url) => {
    const old = new SQL(url);
    await old.unsafe(`
      create table users (
        id bigserial primary key, github_id bigint not null unique, login text not null, name text, avatar_url text,
        created_at timestamptz not null default now(), last_login_at timestamptz not null default now());
      create table sessions (id text primary key, user_id bigint not null references users(id) on delete cascade,
        expires_at timestamptz not null, created_at timestamptz not null default now());
      insert into users (github_id, login, name) values (9999948, 'octo', 'Octo Cat');
      insert into sessions (id, user_id, expires_at) values ('s1', 1, now() + interval '1 day');`);
    await old.close();

    const db = await openDb(url);
    await (await openDb(url)).close(); // a second start applies nothing
    const users = await db`select id::int, provider, subject, login, email from users`;
    expect(users).toEqual([{ id: 1, provider: "github", subject: "9999948", login: "octo", email: null }]);
    const [{ n }] = await db`select count(*)::int as n from sessions`;
    expect(n).toBe(1);
    const cols = await db`select column_name from information_schema.columns where table_name = 'users' and column_name = 'github_id'`;
    expect(cols.length).toBe(0);
    const applied = await db`select id, name from schema_migrations order by id`;
    expect(applied).toEqual(loadMigrations().map((m) => ({ id: m.id, name: m.name })));
    await db.close();
  });
});

test("a database set up by 0.1.0's schema.sql is adopted without touching its data", async () => {
  await withDatabase(async (url) => {
    // 0.1.0 ran the baseline's statements at every start with nothing recorded.
    const old = new SQL(url);
    await old.unsafe(baseline.sql);
    await old`insert into api_keys (label, key_hash, prefix) values ('claude', 'h', 'oa_')`;
    await old.close();

    const sql = new SQL(url);
    const s = await migrate(sql, loadMigrations(), "0.2.0");
    expect(s.applied).toEqual(loadMigrations().map((m) => m.name));
    const [{ n }] = await sql`select count(*)::int as n from api_keys`;
    expect(n).toBe(1);
    const [row] = await sql`select app_version from schema_migrations where id = 1`;
    expect(row.app_version).toBe("0.2.0");
    await sql.close();
  });
});

test("instances starting together take turns: each migration runs once", async () => {
  await withDatabase(async (url) => {
    // Slow enough that the second instance arrives while the first holds the lock.
    const slow = [baseline, add(2, "slow", "select pg_sleep(0.3); create table extra (id int)")];
    const a = new SQL(url);
    const b = new SQL(url);
    const [sa, sb] = await Promise.all([migrate(a, slow, "a"), migrate(b, slow, "b")]);
    expect([sa.applied.length, sb.applied.length].sort()).toEqual([0, 2]);
    expect(sa.schema).toBe(2);
    expect(sb.schema).toBe(2);
    const [{ n }] = await a`select count(*)::int as n from schema_migrations`;
    expect(n).toBe(2);
    await a.close();
    await b.close();
  });
});

test("a failing migration leaves the database exactly as it was", async () => {
  await withDatabase(async (url) => {
    const sql = new SQL(url);
    await migrate(sql, [baseline], "0.1.1");
    const before = await tables(sql);
    const broken = [baseline, add(2, "good", "create table good (id int)"), add(3, "bad", "alter table nope add column x int")];
    await expect(migrate(sql, broken, "0.2.0")).rejects.toThrow(/Migration 0003_bad failed, so none were applied/);
    expect(await tables(sql)).toEqual(before);
    const [{ max }] = await sql`select max(id)::int as max from schema_migrations`;
    expect(max).toBe(1);
    await sql.close();
  });
});

test("an older release runs on a schema a newer one only added to", async () => {
  await withDatabase(async (url) => {
    const sql = new SQL(url);
    await migrate(sql, [baseline, add(2, "tags_color", "alter table artifacts add column color text")], "0.3.0");
    // Rolling back to the release before: it knows only the baseline.
    const s = await migrate(sql, [baseline], "0.2.0");
    expect(s).toEqual({ schema: 2, known: 1, applied: [], ahead: ["0002_tags_color"] });
    await sql.close();
  });
});

test("an older release refuses a schema a newer one changed in a breaking way", async () => {
  await withDatabase(async (url) => {
    const sql = new SQL(url);
    await migrate(sql, [baseline, add(2, "drop_summary", "-- breaks-older\nalter table artifacts drop column summary", true)], "0.5.0");
    await expect(migrate(sql, [baseline], "0.2.0")).rejects.toBeInstanceOf(SchemaTooNewError);
    await expect(migrate(sql, [baseline], "0.2.0")).rejects.toThrow(/newer release \(0002_drop_summary\).*0\.2\.0 can't run on it/);
    await sql.close();
  });
});

test("a released migration that was renamed is caught", async () => {
  await withDatabase(async (url) => {
    const sql = new SQL(url);
    await migrate(sql, [baseline, add(2, "first_name", "select 1")], "0.2.0");
    await expect(migrate(sql, [baseline, add(2, "other_name", "select 1")], "0.2.1")).rejects.toThrow(/must not be renamed/);
    await sql.close();
  });
});

test("a 0.9.0 database moves into workspace 1: every page, version, doc, agent, link and person, with their roles", async () => {
  await withDatabase(async (url) => {
    const sql = new SQL(url);
    const all = loadMigrations();
    await migrate(sql, all.slice(0, 6), "0.9.0");
    await sql.unsafe(`
      insert into users (provider, subject, login, role) values ('local', 'a@x.io', 'a@x.io', 'admin'), ('github', '7', 'octo', 'member');
      insert into api_keys (label, key_hash, prefix, created_by) values ('claude-a', 'h1', 'oa_1', 1);
      insert into artifacts (id, title, created_by_key) values ('page1', 'A page', 1);
      insert into versions (artifact_id, version, entry, files, total_bytes) values ('page1', 1, 'index.html', '[]', 0);
      insert into artifacts (id, kind, title) values ('doc1', 'doc', 'A doc');
      insert into doc_states (artifact_id, state) values ('doc1', '\\x00');
      insert into upload_tokens (id, key_id, expires_at) values ('t1', 1, now() + interval '1 hour');
      insert into account_links (token_hash, kind, email, expires_at) values ('l1', 'invite', 'c@x.io', now() + interval '1 day');`);

    expect((await migrate(sql, all, "0.10.0")).applied).toEqual(all.slice(6).map((m) => m.name));
    expect(await sql`select user_id::int, workspace_id::int, role from memberships order by user_id`).toEqual([
      { user_id: 1, workspace_id: 1, role: "admin" },
      { user_id: 2, workspace_id: 1, role: "member" },
    ]);
    for (const table of ["artifacts", "versions", "doc_states", "api_keys", "upload_tokens", "account_links"]) {
      expect({ table, rows: await sql.unsafe(`select distinct workspace_id::int as ws from ${table}`) }).toEqual({ table, rows: [{ ws: 1 }] });
    }
    // The release before still writes without knowing the column: what it adds lands in workspace 1.
    await sql`insert into versions (artifact_id, version, entry, files, total_bytes) values ('page1', 2, 'index.html', '[]', 0)`;
    await sql`insert into api_keys (label, key_hash, prefix) values ('claude-b', 'h2', 'oa_2')`;
    expect((await sql`select workspace_id::int as ws from api_keys where label = 'claude-b'`)[0]).toEqual({ ws: 1 });
    // A version can't sit in another workspace than its page.
    const [w] = await sql`insert into workspaces (slug, name) values ('two', 'Two') returning id::int as id`;
    expect(w.id).toBe(2);
    await expect(sql`insert into versions (workspace_id, artifact_id, version, entry, files, total_bytes) values (2, 'page1', 3, 'index.html', '[]', 0)`).rejects.toThrow(/foreign key/);
    await sql.close();
  });
});
