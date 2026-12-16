// The screens' own errors, sent to the app when its extension tracks errors (Shell.site.reportErrors): a few per page
// load, never the page's query, and not the noise that browsers and their add-ons make.

const MAX_PER_LOAD = 5;
let sent = 0;
const seen = new Set<string>();

/** Not ours: browser add-ons, scripts from other sites, and warnings that browsers raise as errors. */
const noise = (message: string, stack: string) =>
  /^(Script error\.?|ResizeObserver loop)/.test(message) || /(chrome|moz|safari(-web)?)-extension:\/\//.test(stack);

export function reportError(e: unknown) {
  if (typeof window === "undefined") return;
  const err = e instanceof Error ? e : new Error(typeof e === "string" ? e : "Non-error thrown: " + safeString(e));
  const message = err.message || String(err.name || "Error");
  const stack = err.stack ?? "";
  if (noise(message, stack) || sent >= MAX_PER_LOAD || seen.has(message)) return;
  seen.add(message);
  sent++;
  void fetch("/_errors", {
    method: "POST",
    keepalive: true,
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: err.name, message: message.slice(0, 2000), stack: stack.slice(0, 8000), path: window.location.pathname }),
  }).catch(() => {});
}

function safeString(v: unknown): string {
  try {
    return JSON.stringify(v).slice(0, 200);
  } catch {
    return String(v);
  }
}

let listening = false;
/** Reports errors nothing caught: thrown in a handler or a timer, or a promise nobody waited for. */
export function reportUncaught() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("error", (ev) => reportError(ev.error ?? ev.message));
  window.addEventListener("unhandledrejection", (ev) => reportError(ev.reason));
}
