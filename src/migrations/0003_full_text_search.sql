-- Full-text search: words in any order, quoted phrases and -exclusions, ranked by where the words appear, and the
-- page's own text searched as well as its title, summary and project.

-- The text of the latest version's entry page, without tags, scripts or styles. publish() fills it; pages from
-- before this migration, or published by an older release during an update, are filled in the background at start.
alter table artifacts add column if not exists body text not null default '';
alter table artifacts add column if not exists body_version int;

-- Title and project weigh most, then the summary, then the page text. 'english' finds "plans" from "plan".
alter table artifacts add column if not exists search tsvector generated always as (
  setweight(to_tsvector('english', title), 'A') ||
  setweight(to_tsvector('english', coalesce(project, '')), 'A') ||
  setweight(to_tsvector('english', summary), 'B') ||
  setweight(to_tsvector('english', body), 'C')
) stored;

-- The same without the page text, for ranking. Ranking reads the vector of every match, and the page text's vector
-- is large and stored apart from the row, so ranking on this one is many times cheaper. Matches only in the page
-- text rank after those in the title, project or summary, newest first.
alter table artifacts add column if not exists search_head tsvector generated always as (
  setweight(to_tsvector('english', title), 'A') ||
  setweight(to_tsvector('english', coalesce(project, '')), 'A') ||
  setweight(to_tsvector('english', summary), 'B')
) stored;

-- fastupdate = off for the reason given in 0002.
create index if not exists artifacts_search_idx on artifacts using gin (search) with (fastupdate = off);

-- Search no longer uses the trigram index from 0002.
drop index if exists artifacts_search_trgm;
