-- Accounts the app keeps itself, with an email and a password, so a new server starts with no GitHub app or SSO.
-- They are users with provider 'local'; subject and login are the lowercase email. See src/accounts.ts.
alter table users add column if not exists password_hash text;   -- argon2id; null for GitHub and OIDC people

-- 'admin' or 'member'. ADMIN_USERS and the first person who signed in are admins too (src/auth.ts), so this
-- column only adds admins: the first-run setup account, and people invited as admins. When workspaces arrive,
-- the role moves to workspace membership and this server's people become the members of its first workspace.
alter table users add column if not exists role text not null default 'member';

-- One-time links an admin hands out: an invite makes a new account for that email, a reset sets a new password
-- for an existing one. Only the hash of the link's token is kept, so a link is shown once, like an API key.
create table if not exists account_links (
  id bigserial primary key,
  token_hash text not null unique,    -- sha256 of the token in the link
  kind text not null,                 -- invite or reset
  email text not null,                -- lowercase; an invite is for this address only
  role text not null default 'member',
  user_id bigint references users(id) on delete cascade,   -- reset: whose password
  created_by bigint references users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index if not exists account_links_open_idx on account_links (kind, email) where used_at is null;
