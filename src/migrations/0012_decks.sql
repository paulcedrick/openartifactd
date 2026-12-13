-- Decks: slide shows written as HTML (src/decks.ts). Stored like pages, files and versions, with kind 'deck'.
-- Every row meets the wider check, and the release before this one only ever writes 'page' and 'doc'.
alter table artifacts drop constraint if exists artifacts_kind_check;
alter table artifacts add constraint artifacts_kind_check check (kind in ('page', 'doc', 'deck'));
