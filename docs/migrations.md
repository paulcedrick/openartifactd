# Database migrations

The schema lives in `src/migrations`, one file per change, named `NNNN_what_it_does.sql` and numbered from
`0001` with no gaps. Each server records what it has applied in the `schema_migrations` table.

## What happens at start

1. The app takes a Postgres advisory lock, so instances starting at the same time take turns. This matters
   during an update, when the new release starts beside the running one.
2. It reads `schema_migrations` and runs every migration it doesn't find there, in order, all in **one
   transaction**. If any statement fails, Postgres rolls the whole transaction back and the app exits with the
   migration's name in the error. The database is exactly as it was, and the old release keeps working.
3. If the database has migrations from a newer release, the app still starts, because those only add (below),
   unless one of them is marked `-- breaks-older`. Then it refuses to start and says which release to run.

`/healthz` reports the highest migration in the database as `schema`.

## Rules for a new migration

Going back to the previous release has to work after any update: the updater does it automatically when a new
release fails its health check. So the previous release must still run on the database after your migration.
`./compat-check` tests exactly that in CI: it starts the latest release, updates to the new image, goes back and
updates again, publishing a page at every step.

- **Only add.** New tables, new columns that are nullable or have a default, new indexes, new constraints that
  existing rows already meet. Backfill data in the same file if needed.
- **Removing or renaming waits two releases.** First release: stop using the column. Release after that: drop it,
  in a migration whose first line is `-- breaks-older`. Releases that don't know that migration refuse to start
  on the database instead of failing on a missing column. A test rejects `drop`, `rename` and type changes in a
  migration without that line.
- **Never edit or rename a released migration.** Add a new one. The app checks names against `schema_migrations`.
- **A new workspace table gets the row rule.** A table with a `workspace_id` column enables row-level security
  with `using (oa_in_workspace(workspace_id))`, as in `0011_row_level_security.sql`, and the app queries it with
  `db.in(ws)` (`src/db.ts`).
- **Everything must run inside a transaction.** No `create index concurrently`, no `vacuum`.
- `0001_baseline.sql` is the schema from 0.1.0, when the whole file ran at every start. It is written so it
  adopts a database 0.1.0 set up without changing its data.

## Restoring after a bad update

A migration that fails changes nothing. If a problem with the data shows up later, stop the app, restore your
`pg_dump` from before the update with `psql` or `pg_restore`, and start the release you had then.
