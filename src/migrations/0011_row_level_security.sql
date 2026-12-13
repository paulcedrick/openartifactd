-- The second lock: the database itself keeps each workspace's rows to that workspace. The first lock is in the app,
-- where every query filters by its workspace; this one holds even if a query forgets to.
--
-- The app names the workspace for each query by setting app.workspace for its transaction (src/db.ts): a workspace
-- id, or 'any' for the few queries marked any-workspace that must see them all. With nothing set, these tables
-- return nothing and accept nothing.
--
-- Postgres skips these rules for superusers and for the tables' owner, so a server whose app user owns the tables
-- (the bundled database, or one database user for everything) works exactly as before. They apply when the app
-- connects as an ordinary user and the migrations run as the owner (MIGRATION_DATABASE_URL); see
-- docs/configuration.md.
--
-- Only adds rules: the release before this one keeps working on the database as the owner.

create or replace function oa_in_workspace(ws bigint) returns boolean
  language sql stable
  as $$ select coalesce(current_setting('app.workspace', true), '') in ('any', ws::text) $$;

alter table workspaces enable row level security;
drop policy if exists in_workspace on workspaces;
create policy in_workspace on workspaces using (oa_in_workspace(id));

alter table memberships enable row level security;
drop policy if exists in_workspace on memberships;
create policy in_workspace on memberships using (oa_in_workspace(workspace_id));

alter table artifacts enable row level security;
drop policy if exists in_workspace on artifacts;
create policy in_workspace on artifacts using (oa_in_workspace(workspace_id));

alter table versions enable row level security;
drop policy if exists in_workspace on versions;
create policy in_workspace on versions using (oa_in_workspace(workspace_id));

alter table doc_states enable row level security;
drop policy if exists in_workspace on doc_states;
create policy in_workspace on doc_states using (oa_in_workspace(workspace_id));

alter table doc_files enable row level security;
drop policy if exists in_workspace on doc_files;
create policy in_workspace on doc_files using (oa_in_workspace(workspace_id));

alter table api_keys enable row level security;
drop policy if exists in_workspace on api_keys;
create policy in_workspace on api_keys using (oa_in_workspace(workspace_id));

alter table upload_tokens enable row level security;
drop policy if exists in_workspace on upload_tokens;
create policy in_workspace on upload_tokens using (oa_in_workspace(workspace_id));

alter table account_links enable row level security;
drop policy if exists in_workspace on account_links;
create policy in_workspace on account_links using (oa_in_workspace(workspace_id));
