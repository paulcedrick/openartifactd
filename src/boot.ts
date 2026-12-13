import { createApp } from "./app.tsx";
import { Artifacts } from "./artifacts.ts";
import { loadConfig, type Config } from "./config.ts";
import { openDb } from "./db.ts";
import { makeStorage } from "./storage.ts";
import { Updates } from "./updates.ts";
import type { Ui } from "./web/context.ts";

/** Config, database and storage from the environment, and the Hono app in front of the UI. */
export async function boot(ui: Ui, clientDir?: URL, cfg: Config = loadConfig()) {
  const db = await openDb(cfg.databaseUrl);
  const storage = makeStorage(cfg.storage);
  const updates = new Updates(cfg.updates, cfg.version);
  updates.start();
  // Full-text search needs each page's text; pages from before it, or from an older release, are read in the background.
  const background = new Artifacts(db, storage, cfg.maxUploadBytes);
  void background
    .fillPageText()
    .then((n) => n && console.log(`Search: read the text of ${n} page${n === 1 ? "" : "s"}`))
    .catch((e) => console.error("Search: couldn't read page text:", e));
  // Usage counts doc images by their rows; docs from before those rows get theirs from storage, once.
  void background
    .countDocFiles()
    .then((n) => n && console.log(`Usage: counted the images of ${n} doc${n === 1 ? "" : "s"}`))
    .catch((e) => console.error("Usage: couldn't count doc images:", e));
  const app = createApp(cfg, db, storage, { ui, clientDir }, { updates });
  // A new server prints its first-run setup code, so whoever reads the log can create the admin account.
  await app.accounts.announce();
  return { cfg, app };
}
