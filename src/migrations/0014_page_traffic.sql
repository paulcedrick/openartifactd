-- Page traffic: bytes the pages domain served for each workspace, one row per month (src/traffic.ts). Shown on the
-- usage screen; an extension may cap it.
--
-- Only adds a table: the release before this one ignores it and keeps working on the database.

create table if not exists page_traffic (
  workspace_id bigint not null references workspaces (id) on delete cascade,
  month date not null,                 -- the first day of the month, UTC
  bytes bigint not null default 0,
  primary key (workspace_id, month)
);

alter table page_traffic enable row level security;
drop policy if exists in_workspace on page_traffic;
create policy in_workspace on page_traffic using (oa_in_workspace(workspace_id));
