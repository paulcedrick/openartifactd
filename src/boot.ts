import { createApp } from "./app.tsx";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { makeStorage } from "./storage.ts";
import { Updates } from "./updates.ts";
import type { Ui } from "./web/context.ts";

/** Config, database and storage from the environment, and the Hono app in front of the UI. */
export async function boot(ui: Ui, clientDir?: URL) {
  const cfg = loadConfig();
  const db = await openDb(cfg.databaseUrl);
  const updates = new Updates(cfg.updates, cfg.version);
  updates.start();
  return { cfg, app: createApp(cfg, db, makeStorage(cfg.storage), { ui, clientDir }, { updates }) };
}
