import { SQL, type TransactionSQL } from "bun";
import { appVersion } from "./config.ts";
import { EXTENSION_TABLE, loadMigrations, migrate, type Migration } from "./migrate.ts";
import type { WorkspaceId } from "./workspaces.ts";

/**
 * Queries that the database keeps to one workspace (or, for `db.any`, lets see them all). Called like the client
 * itself, as a tagged template, or with `begin` for a transaction.
 */
export type Scoped = {
  <T = any>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  begin<T>(fn: (tx: TransactionSQL) => Promise<T>): Promise<T>;
};

/**
 * The database, as the services use it. Workspace data has two locks:
 *
 * 1. In the app: every query filters by its workspace (see src/workspaces.ts).
 * 2. In the database: row-level security (migration 0011) returns and accepts only the rows of the workspace named
 *    for the query, and nothing when none is named. So a query on workspace data goes through `db.in(ws)`, which
 *    names its workspace for its transaction, or `db.any` for the few marked `// any-workspace:` that must see every
 *    workspace. Called directly, `db` is for server-wide tables (users, sessions, sign-in): workspace tables
 *    return nothing to it.
 *
 * The second lock is on when the app's database user doesn't own the tables (MIGRATION_DATABASE_URL runs the
 * migrations as the owner). Superusers and owners skip it, so for them `in` and `any` are the plain client, with no
 * extra cost: a server on the bundled database runs exactly as before.
 */
export type Db = SQL & {
  in(ws: WorkspaceId): Scoped;
  readonly any: Scoped;
  /** Whether the database keeps workspaces apart for this connection's user. */
  readonly locked: boolean;
};

/** The setting migration 0011's rules read. */
const SETTING = "app.workspace";

function scoped(sql: SQL, workspace: string): Scoped {
  // set_config(..., true) lasts until the transaction ends, so a pooled connection never carries it to another query.
  const begin = <T>(fn: (tx: TransactionSQL) => Promise<T>): Promise<T> =>
    sql.begin(async (tx) => {
      await tx`select set_config(${SETTING}, ${workspace}, true)`;
      return fn(tx);
    }) as Promise<T>;
  const query = (strings: TemplateStringsArray, ...values: unknown[]) => begin((tx) => tx(strings, ...values));
  return Object.assign(query, { begin }) as Scoped;
}

/**
 * Inside a `db.in(ws)` transaction, lets the rest of it see every workspace: for the step that must look past the
 * workspace, marked `// any-workspace:` like any such query.
 */
export async function seeEveryWorkspace(tx: TransactionSQL): Promise<void> {
  await tx`select set_config(${SETTING}, 'any', true)`;
}

/** Wraps a client: checks once whether the database keeps workspaces apart for its user. */
export async function withLocks(sql: SQL): Promise<Db> {
  const [{ locked }] = await sql`select coalesce(row_security_active(to_regclass('artifacts')), false) as locked`;
  const plain = sql as unknown as Scoped;
  const any = locked ? scoped(sql, "any") : plain;
  return Object.assign(sql, {
    in: (ws: WorkspaceId) => (locked ? scoped(sql, String(ws)) : plain),
    any,
    locked: Boolean(locked),
  });
}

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
  try {
    const db = await withLocks(sql);
    if (db.locked) console.log("Database: workspaces kept apart by row-level security");
    return db;
  } catch (e) {
    await sql.close();
    throw e;
  }
}
