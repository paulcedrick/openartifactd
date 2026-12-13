// Server-side commands for admins, run next to the app:
//   docker compose exec app bun src/cli.ts reset-link you@example.com
// prints a one-time link that sets a new password for that email and password account. For the case where the
// only admin forgot theirs, so nobody can make the link from the People page.

import { Accounts, AccountError } from "./accounts.ts";
import { Auth } from "./auth.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { openDb } from "./db.ts";

const [cmd, arg] = process.argv.slice(2);
const usage = "Usage: bun src/cli.ts reset-link <email>";

if (cmd !== "reset-link" || !arg) {
  console.error(usage);
  process.exit(2);
}
try {
  const cfg = loadConfig();
  const db = await openDb(cfg.databaseUrl, { migrationUrl: cfg.migrationDatabaseUrl });
  const r = await new Accounts(db, cfg, new Auth(db, cfg)).resetLinkFor(arg);
  console.log(`Password reset link for ${r.email} (works once, until ${r.expires_at.toISOString()}):\n${r.link}`);
  await db.close();
} catch (e) {
  if (e instanceof AccountError || e instanceof ConfigError) {
    console.error(e.message);
    process.exit(1);
  }
  throw e;
}
