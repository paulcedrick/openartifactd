-- Workspaces: every page, doc, agent, upload link and invite belongs to one. A server starts with workspace 1, and
-- everything from before this migration moves into it, so an upgraded server looks exactly as it did. See
-- src/workspaces.ts.
--
-- workspace_id columns default to 1 so the release before this one keeps working on the database: it doesn't know
-- the column, and everything it adds lands in workspace 1. The default goes away two releases after this one.

create table if not exists workspaces (
  id bigserial primary key,
  slug text not null unique,          -- lowercase, for addresses
  name text not null,
  created_by bigint references users(id) on delete set null,
  created_at timestamptz not null default now()
);
insert into workspaces (id, slug, name) values (1, 'main', 'Main') on conflict (id) do nothing;
select setval(pg_get_serial_sequence('workspaces', 'id'), greatest((select max(id) from workspaces), 1));

-- People are global: one account can belong to several workspaces, with a role in each.
create table if not exists memberships (
  workspace_id bigint not null references workspaces(id) on delete cascade,
  user_id bigint not null references users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'admin', 'member')),
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index if not exists memberships_user_idx on memberships (user_id);
insert into memberships (workspace_id, user_id, role)
  select 1, id, case when role = 'admin' then 'admin' else 'member' end from users
  on conflict do nothing;

alter table artifacts add column if not exists workspace_id bigint not null default 1 references workspaces(id) on delete cascade;
alter table api_keys add column if not exists workspace_id bigint not null default 1 references workspaces(id) on delete cascade;
alter table upload_tokens add column if not exists workspace_id bigint not null default 1 references workspaces(id) on delete cascade;
alter table account_links add column if not exists workspace_id bigint not null default 1 references workspaces(id) on delete cascade;

-- A version and a doc's live state always sit in their page's workspace: the pair must match a page.
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'artifacts_id_workspace_key') then
    alter table artifacts add constraint artifacts_id_workspace_key unique (id, workspace_id);
  end if;
end $$;
alter table versions add column if not exists workspace_id bigint not null default 1;
alter table doc_states add column if not exists workspace_id bigint not null default 1;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'versions_artifact_workspace_fkey') then
    alter table versions add constraint versions_artifact_workspace_fkey
      foreign key (artifact_id, workspace_id) references artifacts (id, workspace_id) on delete cascade;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'doc_states_artifact_workspace_fkey') then
    alter table doc_states add constraint doc_states_artifact_workspace_fkey
      foreign key (artifact_id, workspace_id) references artifacts (id, workspace_id) on delete cascade;
  end if;
end $$;

-- The workspace a person is looking at. Null: their first one.
alter table sessions add column if not exists active_workspace_id bigint references workspaces(id) on delete set null;

-- Agent names are unique within a workspace. The server-wide rule from 0001 stays until many workspaces arrive.
create unique index if not exists api_keys_workspace_label_idx on api_keys (workspace_id, label);

-- Lists are always inside one workspace.
create index if not exists artifacts_workspace_updated_idx on artifacts (workspace_id, updated_at desc);
create index if not exists artifacts_workspace_project_updated_idx on artifacts (workspace_id, project, updated_at desc);
create index if not exists versions_workspace_idx on versions (workspace_id, created_at desc);
