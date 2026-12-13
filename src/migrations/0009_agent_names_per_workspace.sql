-- Agent names only need to be unique inside a workspace now that a server can have many (WORKSPACES=many).
-- 0007 added the per-workspace rule (workspace_id, label); this drops the server-wide one beside it. Loosening a
-- rule only: the release before this one keeps working on the database.

alter table api_keys drop constraint if exists api_keys_label_key;
