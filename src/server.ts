import { boot } from "./boot.ts";
import type * as Entry from "./web/server-entry.ts";

// The UI is built by `bun run build` (vite build) into dist/: its handler in dist/server, browser assets in dist/client.
const built = new URL("../dist/server/server-entry.js", import.meta.url);
if (!(await Bun.file(built).exists())) throw new Error("No UI build in dist/. Run `bun run build` first, or `bun run dev` while developing.");
const { ui } = (await import(built.href)) as typeof Entry;
const { cfg, app } = await boot(ui, new URL("../dist/client/", import.meta.url));

Bun.serve({ port: cfg.port, fetch: app.fetch, websocket: app.websocket, maxRequestBodySize: cfg.maxUploadBytes * 2 });
app.docs.start();
// Docs keep their latest edits in memory for a second before saving: write them before stopping.
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.once(sig, () => void app.docs.close().finally(() => process.exit(0)));
}
console.log(`openartifactd listening on :${cfg.port} (${cfg.appUrl}, content on ${cfg.contentHost})`);
