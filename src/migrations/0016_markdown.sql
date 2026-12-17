-- Markdown artifacts (src/markdown.ts): a .md file stored as published and shown as a reading page. Stored like
-- pages, files and versions, with kind 'markdown'. Every row meets the wider check.
alter table artifacts drop constraint if exists artifacts_kind_check;
alter table artifacts add constraint artifacts_kind_check check (kind in ('page', 'doc', 'deck', 'markdown'));
