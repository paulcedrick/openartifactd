-- The Server area's audit log (src/server-admin.ts): what each superadmin looked at or did across workspaces. Rows
-- are only ever added. The server's own table, like users: it names workspaces but belongs to none, so it outlives
-- the workspaces and people it mentions.
--
-- Only adds a table: the release before this one ignores it and keeps working on the database.

create table if not exists admin_audit (
  id bigserial primary key,
  at timestamptz not null default now(),
  user_id bigint references users (id) on delete set null,
  who text not null,                   -- the superadmin's login then, kept if the account goes
  action text not null,                -- workspace.open, export
  target text,                         -- what it was about, as shown: "Northwind Labs (#12)", "people"
  workspace_id bigint,                 -- no reference: the row stays after the workspace is deleted
  reason text
);
create index if not exists admin_audit_at_idx on admin_audit (at desc, id desc);
