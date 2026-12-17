-- Project memory (src/memory.ts): for each project, a MEMORY.md index and small Markdown notebooks that agents read
-- at the start of a session and keep up to date. The text lives here, not in file storage.
--
-- A notebook that is forgotten keeps its row, hidden from agents, so people can restore it for 30 days. Only one
-- notebook of a name is live in a project at a time; forgotten ones of the same name may sit beside it.
--
-- Only adds tables: the release before this one ignores them and keeps working on the database.

create table if not exists memory_notebooks (
  id bigserial primary key,
  workspace_id bigint not null references workspaces (id) on delete cascade,
  project text not null,
  name text not null,                           -- lowercase-words.md, or MEMORY.md for the index
  title text,                                   -- front matter name
  description text,                             -- front matter description: when to read it
  text text not null,
  version text not null,                        -- changes with every save; a change must name the one it read
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by_key bigint references api_keys (id) on delete set null,
  updated_by_user bigint references users (id) on delete set null,
  forgotten_at timestamptz,
  forgotten_reason text,
  forgotten_by_key bigint references api_keys (id) on delete set null,
  forgotten_by_user bigint references users (id) on delete set null,
  index_line text                               -- the MEMORY.md lines that pointed to it, put back on restore
);

create unique index if not exists memory_notebooks_live_idx
  on memory_notebooks (workspace_id, lower(project), name) where forgotten_at is null;
create index if not exists memory_notebooks_forgotten_idx on memory_notebooks (workspace_id, forgotten_at) where forgotten_at is not null;

-- Every save, forget and restore, with the text it left and who did it.
create table if not exists memory_changes (
  id bigserial primary key,
  workspace_id bigint not null references workspaces (id) on delete cascade,
  notebook_id bigint not null references memory_notebooks (id) on delete cascade,
  kind text not null check (kind in ('create', 'write', 'edit', 'append', 'forget', 'restore')),
  text text,
  reason text,
  by_key bigint references api_keys (id) on delete set null,
  by_user bigint references users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists memory_changes_notebook_idx on memory_changes (notebook_id, created_at desc);

alter table memory_notebooks enable row level security;
drop policy if exists in_workspace on memory_notebooks;
create policy in_workspace on memory_notebooks using (oa_in_workspace(workspace_id));

alter table memory_changes enable row level security;
drop policy if exists in_workspace on memory_changes;
create policy in_workspace on memory_changes using (oa_in_workspace(workspace_id));
