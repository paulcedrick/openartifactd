-- Sign-in codes sent by email (src/accounts.ts), when the server's extension turns them on and has a mailer. One live
-- code per address: asking again replaces it. Only the code's hash is kept, and a code takes a few wrong tries at most.
-- Accounts come before any workspace, so this table is the server's, like users and sessions.
create table if not exists sign_in_codes (
  email text primary key,              -- lowercase
  code_hash text not null,             -- sha256 of the code
  tries int not null default 0,        -- wrong codes entered so far
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
