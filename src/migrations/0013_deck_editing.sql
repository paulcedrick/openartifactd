-- People edit decks in the browser and comment on slides (src/decks.ts).
--
-- A person's edits go into one version while they keep at it: the version they started is open to them
-- (versions.open_by) until they save it, someone else changes the deck, or they stop for ten minutes
-- (versions.edited_at is their last edit). So a few typo fixes make one version, not ten.
--
-- Comments on a slide are threads pinned to the slide's id, which survives edits and moves.
--
-- Only adds columns and tables: the release before this one ignores them and keeps working on the database.

alter table versions add column if not exists open_by bigint references users(id) on delete set null;
alter table versions add column if not exists edited_at timestamptz;

create table if not exists deck_threads (
  id text primary key,
  workspace_id bigint not null,
  artifact_id text not null,
  slide text not null,                 -- the slide's data-id
  quote text,                          -- words on the slide the thread is about, if any
  resolved boolean not null default false,
  resolved_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (artifact_id, workspace_id) references artifacts (id, workspace_id) on delete cascade
);
create index if not exists deck_threads_artifact_idx on deck_threads (artifact_id, created_at);
create index if not exists deck_threads_workspace_idx on deck_threads (workspace_id);

create table if not exists deck_comments (
  id text primary key,
  workspace_id bigint not null,
  thread_id text not null references deck_threads (id) on delete cascade,
  author text not null,                -- a person's login, or "agent:" and the agent's name
  body text not null,                  -- Markdown
  created_at timestamptz not null default now()
);
create index if not exists deck_comments_thread_idx on deck_comments (thread_id, created_at);
create index if not exists deck_comments_workspace_idx on deck_comments (workspace_id);

alter table deck_threads enable row level security;
drop policy if exists in_workspace on deck_threads;
create policy in_workspace on deck_threads using (oa_in_workspace(workspace_id));

alter table deck_comments enable row level security;
drop policy if exists in_workspace on deck_comments;
create policy in_workspace on deck_comments using (oa_in_workspace(workspace_id));
