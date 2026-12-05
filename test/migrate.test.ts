import { expect, test } from "bun:test";
import { SQL } from "bun";
import { openDb } from "../src/db.ts";

const DB_URL = process.env.TEST_DATABASE_URL!;

test("a database from before sign-in providers keeps its users and their sessions", async () => {
  // A database of its own, so the shared test schema isn't touched.
  const name = `oa_migrate_${process.pid}_${Date.now()}`;
  const admin = new SQL(DB_URL);
  await admin.unsafe(`create database ${name}`);
  const url = new URL(DB_URL);
  url.pathname = `/${name}`;
  try {
    const old = new SQL(url.toString());
    await old.unsafe(`
      create table users (
        id bigserial primary key, github_id bigint not null unique, login text not null, name text, avatar_url text,
        created_at timestamptz not null default now(), last_login_at timestamptz not null default now());
      create table sessions (id text primary key, user_id bigint not null references users(id) on delete cascade,
        expires_at timestamptz not null, created_at timestamptz not null default now());
      insert into users (github_id, login, name) values (9999948, 'octo', 'Octo Cat');
      insert into sessions (id, user_id, expires_at) values ('s1', 1, now() + interval '1 day');`);
    await old.close();

    const db = await openDb(url.toString());
    await (await openDb(url.toString())).close(); // the schema runs again at every start
    const users = await db`select id::int, provider, subject, login, email from users`;
    expect(users).toEqual([{ id: 1, provider: "github", subject: "9999948", login: "octo", email: null }]);
    const [{ n }] = await db`select count(*)::int as n from sessions`;
    expect(n).toBe(1);
    const cols = await db`select column_name from information_schema.columns where table_name = 'users' and column_name = 'github_id'`;
    expect(cols.length).toBe(0);
    await db.close();
  } finally {
    await admin.unsafe(`drop database if exists ${name} with (force)`);
    await admin.close();
  }
});
