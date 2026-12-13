-- Images in docs get a row each, so a workspace's storage can be counted and a deleted doc's images found.
-- Docs from before this, or made by an older release, have files_counted false: at start the app lists their
-- images in storage once and adds the rows (Artifacts.countDocFiles in src/artifacts.ts).
--
-- Only adds a table and a column: the release before this one ignores both and keeps working on the database.

create table if not exists doc_files (
  workspace_id bigint not null,
  artifact_id text not null,
  name text not null,                  -- the file name under a/<id>/files/
  size bigint not null,
  created_at timestamptz not null default now(),
  primary key (artifact_id, name),
  foreign key (artifact_id, workspace_id) references artifacts (id, workspace_id) on delete cascade
);
create index if not exists doc_files_workspace_idx on doc_files (workspace_id);

alter table artifacts add column if not exists files_counted boolean not null default false;
