-- The schema as it was in 0.1.0, when schema.sql ran at every start. Every statement here is safe to run on a
-- database that 0.1.0 already set up, so this one migration both creates a new database and adopts an old one.

create table if not exists users (
  id bigserial primary key,
  provider text not null,             -- github, oidc or dev
  subject text not null,              -- the provider's stable id for the person
  login text not null,                -- GitHub login, or preferred_username / email for OIDC
  name text,
  email text,
  avatar_url text,
  created_at timestamptz not null default now(),
  last_login_at timestamptz not null default now()
);

-- Databases from before there was more than one way to sign in have users(github_id).
do $$ begin
  if exists (select 1 from information_schema.columns
             where table_schema = current_schema() and table_name = 'users' and column_name = 'github_id') then
    alter table users add column if not exists provider text, add column if not exists subject text,
                      add column if not exists email text;
    update users set provider = 'github', subject = github_id::text where provider is null;
    alter table users alter column provider set not null, alter column subject set not null;
    alter table users drop column github_id;
  end if;
end $$;
create unique index if not exists users_provider_subject_idx on users (provider, subject);

create table if not exists sessions (
  id text primary key,                -- sha256 of the cookie value
  user_id bigint not null references users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

-- One key per agent (e.g. "claude-code-yuki"), so every publish says who made it.
create table if not exists api_keys (
  id bigserial primary key,
  label text not null unique,
  key_hash text not null unique,      -- sha256 of the key
  prefix text not null,               -- first characters, shown in the UI
  created_by bigint references users(id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create table if not exists artifacts (
  id text primary key,                -- lowercase, DNS-safe: it becomes a hostname
  title text not null,
  summary text not null default '',
  project text,
  tags text[] not null default '{}',
  latest_version int not null default 1,
  created_by_key bigint references api_keys(id) on delete set null,
  created_by_user bigint references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists artifacts_updated_idx on artifacts (updated_at desc);
create index if not exists artifacts_project_idx on artifacts (project);

create table if not exists versions (
  artifact_id text not null references artifacts(id) on delete cascade,
  version int not null,
  entry text not null,                -- path of the HTML file to open
  files jsonb not null,               -- [{path, size, type}]
  total_bytes int not null,
  note text,
  published_by_key bigint references api_keys(id) on delete set null,
  published_by_user bigint references users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (artifact_id, version)
);

-- One-time upload links from the MCP start_upload tool: an agent gets a URL it can
-- POST files to with curl, so the page's bytes never pass through the model and the
-- shell never needs the API key.
create table if not exists upload_tokens (
  id text primary key,                -- sha256 of the token
  key_id bigint references api_keys(id) on delete cascade,
  user_id bigint references users(id) on delete cascade,
  meta jsonb not null default '{}',   -- title, project, tags, note, artifact id
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
