import { SQL } from "bun";
import { appVersion } from "./config.ts";
import { loadMigrations, migrate, type Migration } from "./migrate.ts";

export type Db = SQL;

/** Connects and brings the schema up to date (see migrate.ts). */
export async function openDb(url: string, opts: { migrations?: Migration[]; version?: string } = {}): Promise<Db> {
  const sql = new SQL(url);
  try {
    const s = await migrate(sql, opts.migrations ?? loadMigrations(), opts.version ?? appVersion());
    if (s.applied.length) console.log(`Database migrated to ${s.schema}: ${s.applied.join(", ")}`);
    if (s.ahead.length) console.log(`Database has migrations from a newer release (${s.ahead.join(", ")}); they only add, so this version runs on it`);
  } catch (e) {
    await sql.close();
    throw e;
  }
  return sql;
}
