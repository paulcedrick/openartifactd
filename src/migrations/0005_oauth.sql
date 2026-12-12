-- MCP sign-in: MCP clients such as Claude Code sign in through the browser (OAuth 2.1 with PKCE) instead of
-- sending an API key. Each sign-in acts as an agent, which is a row in api_keys like any other, so pages still
-- say which agent published them and revoking that agent ends its sign-ins.

-- Apps that registered themselves (dynamic client registration). They are public clients: no secret.
create table if not exists oauth_clients (
  id text primary key,                -- the client_id we handed out
  name text not null,                 -- what the app calls itself, shown on the consent page
  redirect_uris text[] not null,
  created_at timestamptz not null default now()
);

-- One-time codes from the consent page, swapped for tokens within minutes.
create table if not exists oauth_codes (
  code_hash text primary key,         -- sha256 of the code
  client_id text not null references oauth_clients(id) on delete cascade,
  key_id bigint not null references api_keys(id) on delete cascade,
  redirect_uri text not null,
  challenge text not null,            -- PKCE S256 code challenge
  expires_at timestamptz not null
);

-- Signed-in apps. The access token is short-lived; the refresh token changes every time it's used.
create table if not exists oauth_tokens (
  id bigserial primary key,
  client_id text not null references oauth_clients(id) on delete cascade,
  key_id bigint not null references api_keys(id) on delete cascade,
  access_hash text not null unique,   -- sha256 of the access token
  access_expires_at timestamptz not null,
  refresh_hash text not null unique,  -- sha256 of the refresh token
  refresh_expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists oauth_tokens_key_idx on oauth_tokens (key_id);

-- Agents made by signing in have no key to paste; this names the app they signed in from.
alter table api_keys add column if not exists signed_in_from text;
