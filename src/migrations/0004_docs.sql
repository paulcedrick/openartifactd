-- Docs: artifacts that people and agents edit together, as blocks, live. A page is a set of files; a doc is a live
-- Yjs document, and each of its versions is a snapshot of it (doc.json and index.md in storage, like a page's files).

-- 'page' for everything that exists, so the release before this one keeps working on the database.
alter table artifacts add column if not exists kind text not null default 'page';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'artifacts_kind_check') then
    alter table artifacts add constraint artifacts_kind_check check (kind in ('page', 'doc'));
  end if;
end $$;
create index if not exists artifacts_kind_idx on artifacts (kind);

-- The live document. Saved a second after edits stop; loaded when someone opens the doc or an agent edits it.
create table if not exists doc_states (
  artifact_id text primary key references artifacts(id) on delete cascade,
  state bytea not null,               -- Yjs update holding the whole document
  rev bigint not null default 0,      -- changes since the doc was made; agents see it in read_doc
  dirty_since timestamptz,            -- the first change not yet in a version, if any
  dirty_users bigint[] not null default '{}', -- who made those changes (signed-in people)
  updated_at timestamptz not null default now()
);
create index if not exists doc_states_dirty_idx on doc_states (dirty_since) where dirty_since is not null;
