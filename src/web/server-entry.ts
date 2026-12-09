import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import type { Ui } from "./context";

/** The UI's handler. In production src/server.ts imports it from the build and gives it to the Hono app. */
export const ui: Ui = (request, context) => handler.fetch(request, { context });

/**
 * Start's own entry is only used by `vite dev`. It puts the same Hono app in front of the UI as
 * production does, so sign-in, the API, MCP and the content domain work the same way in dev.
 */
let dev: Promise<{ fetch: (r: Request) => Response | Promise<Response> }> | undefined;
export default createServerEntry({
  async fetch(request) {
    if (!import.meta.env.DEV) return new Response("Start the server with `bun src/server.ts`.", { status: 500 });
    dev ??= import("../boot.ts").then((m) => m.boot(ui)).then((b) => devSockets(b.app));
    return (await dev).fetch(request);
  },
});

/**
 * Vite's dev server can't hand WebSockets to the Hono app, so in dev a small Bun server on the next port takes
 * the doc sockets (/collab/:id), and vite.config.ts proxies them there.
 */
function devSockets<A extends { fetch: (r: Request, env?: unknown) => Response | Promise<Response>; websocket: object; docs: { start: () => void } }>(app: A): A {
  const g = globalThis as { __oaDevSockets?: boolean };
  if (typeof Bun !== "undefined" && !g.__oaDevSockets) {
    g.__oaDevSockets = true;
    Bun.serve({ port: Number(process.env.DEV_SOCKET_PORT ?? 8789), fetch: (r, server) => app.fetch(r, server), websocket: app.websocket as never });
    app.docs.start();
  }
  return app;
}
