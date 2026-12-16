import { createMiddleware, createStart } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { isNotFound } from "@tanstack/react-router";

/**
 * Every screen's data comes from a server function. One that throws something other than a redirect or a not-found
 * failed in a way nobody planned (refusals come back as values), so the extension's error tracker hears of it
 * (src/extension.ts, onError). The error still goes to the screen as before.
 */
const reportErrors = createMiddleware({ type: "function" }).server(async ({ next, context, serverFnMeta }) => {
  try {
    return await next();
  } catch (e) {
    // A redirect (to sign in, say) is thrown as a Response.
    if (!(e instanceof Response) && !isNotFound(e)) {
      const req = getRequest();
      context.svc.seam.error({ side: "server", error: e, where: { method: req.method, path: new URL(req.url).pathname, fn: serverFnMeta.name }, userId: context.user?.id ?? null, ws: context.ws });
    }
    throw e;
  }
});

export const startInstance = createStart(() => ({ functionMiddleware: [reportErrors] }));
