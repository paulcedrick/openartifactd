-- People can be removed from a workspace. The membership row stays, marked removed, so that someone who signs in
-- again with GitHub or single sign-on isn't added back as if they were new, and so an admin can add them back.
-- See Accounts.removePerson in src/accounts.ts.
--
-- Only adds a column: the release before this one ignores it and keeps working on the database.

alter table memberships add column if not exists removed_at timestamptz;
