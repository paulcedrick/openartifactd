// Numbered schema migrations, applied once each and recorded in schema_migrations.
//
// Rules (see docs/migrations.md):
// - One file per change in src/migrations, named NNNN_what_it_does.sql, numbered from 0001 with no gaps.
// - A migration only adds: tables, nullable columns or columns with defaults, indexes. The release before it must
//   still run on the database afterwards, because the updater tries a new release beside the old one and goes back
//   to the old one if the new one fails.
// - Removing or renaming something waits two releases, and its file starts with a `-- breaks-older` line. Releases
//   that don't know that migration then refuse to start on the database instead of misbehaving.
// - Never edit a migration that has been released. Add a new one.

import { readdirSync, readFileSync } from "node:fs";
import type { SQL } from "bun";

export type Migration = {
  id: number;
  /** File name without .sql, e.g. 0001_baseline. */
  name: string;
  sql: string;
  /** Releases that don't know this migration can't run on a database that has it. */
  breaksOlder: boolean;
};

export type SchemaState = {
  /** Highest migration applied to the database. */
  schema: number;
  /** Highest migration this build knows. */
  known: number;
  /** Migrations this run applied. */
  applied: string[];
  /** Migrations in the database from a newer release. This build runs on them because they only add. */
  ahead: string[];
};

export class SchemaTooNewError extends Error {}

/** Any fixed number works, as long as nothing else in the database takes the same advisory lock. */
const LOCK = 7_276_861_543;

const FILE = /^(\d{4})_[a-z0-9_]+\.sql$/;

export function loadMigrations(dir: URL = new URL("./migrations/", import.meta.url)): Migration[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  return files.map((file, i) => {
    const m = FILE.exec(file);
    if (!m) throw new Error(`Migration file ${file} must be named like 0001_what_it_does.sql`);
    const id = Number(m[1]);
    if (id !== i + 1) throw new Error(`Migrations must be numbered 0001, 0002, … with no gaps or repeats; ${file} is number ${i + 1}`);
    const sql = readFileSync(new URL(file, dir), "utf8");
    return { id, name: file.slice(0, -4), sql, breaksOlder: /^--\s*breaks-older\b/m.test(sql) };
  });
}

/** Where an extension's own migrations are recorded (src/extension.ts), apart from the app's. */
export const EXTENSION_TABLE = "extension_migrations";

/**
 * Brings the database up to date. Every instance calls this at start; an advisory lock makes them take turns, so a
 * release tried beside a running one, or two replicas starting together, never migrate twice. All pending migrations
 * run in one transaction: if any fails, the database is left exactly as it was.
 * `table` records which ran: schema_migrations for the app's, extension_migrations for an extension's.
 */
export async function migrate(sql: SQL, migrations: Migration[], appVersion: string, table: "schema_migrations" | typeof EXTENSION_TABLE = "schema_migrations"): Promise<SchemaState> {
  const known = migrations.at(-1)?.id ?? 0;
  const state = await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${LOCK})`;
    await tx.unsafe(`
      create table if not exists ${table} (
        id int primary key,
        name text not null,
        breaks_older boolean not null default false,
        app_version text not null,
        applied_at timestamptz not null default now()
      )`);
    const rows: { id: number; name: string; breaks_older: boolean }[] = await tx.unsafe(`select id, name, breaks_older from ${table} order by id`);

    const blocker = rows.find((r) => r.id > known && r.breaks_older);
    if (blocker) {
      throw new SchemaTooNewError(
        `The database was migrated by a newer release (${blocker.name}), and openartifactd ${appVersion} can't run on it. ` +
          `Start that release or a newer one, or restore the backup taken before the update.`,
      );
    }
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const m of migrations) {
      const r = byId.get(m.id);
      if (r && r.name !== m.name) {
        throw new Error(`Migration ${m.id} is ${r.name} in the database but ${m.name} in this build. Released migrations must not be renamed.`);
      }
    }

    const applied: string[] = [];
    for (const m of migrations) {
      if (byId.has(m.id)) continue;
      try {
        await tx.unsafe(m.sql);
      } catch (e) {
        throw new Error(`Migration ${m.name} failed, so none were applied: ${(e as Error).message}`, { cause: e });
      }
      await tx.unsafe(`insert into ${table} (id, name, breaks_older, app_version) values ($1, $2, $3, $4)`, [m.id, m.name, m.breaksOlder, appVersion]);
      applied.push(m.name);
    }
    const ahead = rows.filter((r) => r.id > known).map((r) => r.name);
    return { schema: Math.max(known, ...rows.map((r) => r.id)), known, applied, ahead };
  });
  return state;
}
