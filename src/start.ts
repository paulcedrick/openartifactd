// Starts the server: the listener first, then the app once its settings and database are good. src/server.ts calls it
// as is; a deployment with an extension (src/extension.ts) calls it from its own entry file with that extension.

import { boot } from "./boot.ts";
import { appVersion, ConfigError, loadConfig, type Config } from "./config.ts";
import type { Extension } from "./extension.ts";
import { SchemaTooNewError } from "./migrate.ts";
import { scrub, startupPage, type StartupProblem } from "./startup-page.ts";
import type * as Entry from "./web/server-entry.ts";

type App = Awaited<ReturnType<typeof boot>>["app"];
type StartOptions = { extension?: Extension };

export async function start({ extension }: StartOptions = {}) {
  // The UI is built by `bun run build` (vite build) into dist/: its handler in dist/server, browser assets in dist/client.
  const built = new URL("../dist/server/server-entry.js", import.meta.url);
  if (!(await Bun.file(built).exists())) throw new Error("No UI build in dist/. Run `bun run build` first, or `bun run dev` while developing.");
  const { ui } = (await import(built.href)) as typeof Entry;

  let app: App | null = null;
  let problem: StartupProblem | null = null;
  const version = appVersion();

  /**
   * While the app can't start, every request gets a page saying why, and /healthz answers 503 with the same list, so
   * the updater's trial run and monitoring see it too. The listener is up from the first moment either way.
   */
  function notStarted(req: Request): Response {
    const p = problem ?? { kind: "database", problems: ["Starting…"], since: new Date() };
    if (new URL(req.url).pathname === "/healthz") {
      return Response.json({ status: "error", version, problems: p.problems }, { status: 503, headers: { "cache-control": "no-store" } });
    }
    return new Response(startupPage(p, version), { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "retry-after": "5" } });
  }

  const env = process.env;
  const server = Bun.serve({
    port: Number(env.PORT ?? 8787) || 8787,
    maxRequestBodySize: (Number(env.MAX_UPLOAD_MB ?? 10) || 10) * 2 * 1024 * 1024,
    fetch: (req, srv) => (app ? app.fetch(req, srv) : notStarted(req)),
    // Sockets only open once the app runs (its /collab route does the upgrade).
    websocket: {
      open: (ws) => app?.websocket.open(ws as never),
      message: (ws, m) => app?.websocket.message(ws as never, m),
      close: (ws) => app?.websocket.close(ws as never),
    },
  });

  let cfg: Config | null = null;
  try {
    cfg = loadConfig();
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    problem = { kind: "config", problems: e.problems, since: new Date() };
    console.error(`openartifactd can't start. Fix these settings, then restart:\n- ${e.problems.join("\n- ")}`);
    console.error(`Listening on :${server.port} with a page that lists them.`);
  }

  if (cfg) {
    // The database may still be starting (or briefly away): keep trying, and say why on the page meanwhile.
    for (let attempt = 1; ; attempt++) {
      try {
        app = (await boot(ui, new URL("../dist/client/", import.meta.url), cfg, extension)).app;
        problem = null;
        break;
      } catch (e) {
        const msg = scrub((e as Error).message || String(e));
        // A newer schema or a failed migration won't fix itself by waiting.
        const permanent = e instanceof SchemaTooNewError || /^Migration/.test(msg);
        problem = {
          kind: permanent ? "config" : "database",
          problems: [permanent ? msg : `Can't use the database: ${msg}`],
          since: problem?.since ?? new Date(),
        };
        if (permanent) {
          console.error(`openartifactd can't start: ${msg}`);
          break;
        }
        if (attempt === 1 || attempt % 12 === 0) console.error(`Waiting for the database (${msg}). Trying again every 5 seconds.`);
        await Bun.sleep(5000);
      }
    }
  }

  if (app && cfg) {
    const running = app;
    running.docs.start();
    running.traffic.start();
    // Docs keep their latest edits in memory for a second, and page traffic its counts for 30: write them before stopping.
    for (const sig of ["SIGTERM", "SIGINT"] as const) {
      process.once(sig, () => void Promise.allSettled([running.docs.close(), running.traffic.close()]).finally(() => process.exit(0)));
    }
    console.log(`openartifactd listening on :${server.port} (${cfg.appUrl}, content on ${cfg.contentHost})`);
  } else {
    for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, () => process.exit(0));
  }
}
