-- Indexes behind search and its filters.
-- The GIN indexes write each publish straight into the index (fastupdate = off). With the default, new rows wait in a
-- pending list that every search reads in full until autovacuum merges it, which made searches slow after a burst of
-- publishing. Publishing is rare next to searching, so the slightly slower insert is the better trade.

-- Searching matches title, summary and project with ILIKE '%…%'. A trigram index serves that directly.
-- pg_trgm ships with Postgres (the postgres images include it) and is a trusted extension, so the database owner can
-- create it. Where it can't be created, search still works, only without the index.
do $$ begin
  create extension if not exists pg_trgm;
exception when others then
  raise notice 'pg_trgm is not available (%), so searches will read every page', sqlerrm;
end $$;

do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_trgm') then
    -- The expression must match the one in Artifacts.where() exactly, or Postgres won't use the index.
    create index if not exists artifacts_search_trgm on artifacts
      using gin ((title || ' ' || summary || ' ' || coalesce(project, '')) gin_trgm_ops) with (fastupdate = off);
  end if;
end $$;

-- A project's pages, newest first (project pages, and the three recent pages per project on the home page).
create index if not exists artifacts_project_updated_idx on artifacts (project, updated_at desc);

-- Filters by tag and by agent.
create index if not exists artifacts_tags_idx on artifacts using gin (tags) with (fastupdate = off);
create index if not exists artifacts_created_by_key_idx on artifacts (created_by_key);
