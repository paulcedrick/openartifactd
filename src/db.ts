import { SQL } from "bun";
import { appVersion } from "./config.ts";
import { EXTENSION_TABLE, loadMigrations, migrate, type Migration } from "./migrate.ts";

export type Db = SQL;

export type OpenOptions = {
  migrations?: Migration[];
  version?: string;
  /**
   * Runs the migrations as another database user (MIGRATION_DATABASE_URL), so the app itself can connect as a user
   * that may read and write rows but not change tables.
   */
  migrationUrl?: string | null;
  /** An extension's own migrations, run after the app's and recorded in extension_migrations. */
  extensionMigrations?: Migration[];
};

/** Connects and brings the schema up to date (see migrate.ts). */
export async function openDb(url: string, opts: OpenOptions = {}): Promise<Db> {
  const sql = new SQL(url);
  const owner = opts.migrationUrl ? new SQL(opts.migrationUrl) : sql;
  try {
    const version = opts.version ?? appVersion();
    const s = await migrate(owner, opts.migrations ?? loadMigrations(), version);
    if (s.applied.length) console.log(`Database migrated to ${s.schema}: ${s.applied.join(", ")}`);
    if (s.ahead.length) console.log(`Database has migrations from a newer release (${s.ahead.join(", ")}); they only add, so this version runs on it`);
    if (opts.extensionMigrations?.length) {
      const x = await migrate(owner, opts.extensionMigrations, version, EXTENSION_TABLE);
      if (x.applied.length) console.log(`Extension migrated to ${x.schema}: ${x.applied.join(", ")}`);
    }
  } catch (e) {
    await sql.close();
    throw e;
  } finally {
    if (owner !== sql) await owner.close();
  }
  return sql;
}
