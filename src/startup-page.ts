// What the server shows while it can't start: a page that lists what is wrong, instead of exiting into a restart
// loop that only the container log explains. Config problems stay until the settings change and the app restarts;
// a database that doesn't answer yet is tried again every few seconds, and the app starts once it does.
//
// The page names settings, never their values, so it is safe to show to whoever opens the site.

export type StartupProblem = { kind: "config" | "database"; problems: string[]; since: Date };

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Database errors can carry a connection string; keep the message, drop anything like user:password@. */
export const scrub = (s: string) => s.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s@/]*@/gi, (m) => m.replace(/\/\/[^@]*@/, "//…@"));

export function startupPage(p: StartupProblem, version: string): string {
  const title = p.kind === "config" ? "The server's settings need a fix" : "Waiting for the database";
  const intro =
    p.kind === "config"
      ? "openartifactd read its settings and found the problems below, so it hasn't started. Fix them in the .env file next to compose.yml, then restart the app with <code>docker compose up -d</code>."
      : "openartifactd can't reach its database yet. It tries again every 5 seconds and starts on its own once the database answers.";
  const items = p.problems.map((x) => `<li>${esc(x)}</li>`).join("");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
${p.kind === "database" ? '<meta http-equiv="refresh" content="5">' : ""}
<title>${esc(title)} · openartifactd</title>
<style>
:root{color-scheme:light dark;--bg:#f5f5f4;--card:#fff;--ink:#1c1917;--mute:#57534e;--line:#e7e5e4;--bad:#b91c1c;--badbg:#fef2f2;--acc:#0f766e}
@media (prefers-color-scheme:dark){:root{--bg:#1c1917;--card:#292524;--ink:#f5f5f4;--mute:#a8a29e;--line:#44403c;--bad:#fca5a5;--badbg:#3b1d1d;--acc:#5eead4}}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;display:grid;place-items:center;min-height:100vh;padding:24px;box-sizing:border-box}
main{max-width:620px;width:100%;background:var(--card);border-radius:20px;padding:32px;box-shadow:0 10px 30px rgba(0,0,0,.08)}
h1{font-size:24px;margin:0 0 8px;letter-spacing:-.01em}
p{color:var(--mute);margin:0 0 16px}
ul{margin:0 0 18px;padding:0;list-style:none;display:flex;flex-direction:column;gap:8px}
li{background:var(--badbg);color:var(--bad);border-radius:10px;padding:10px 14px;font-size:14.5px}
code{font:13px ui-monospace,Menlo,monospace;background:var(--line);padding:1px 5px;border-radius:5px;color:var(--ink)}
.small{font-size:13px}
a{color:var(--acc)}
</style>
</head>
<body><main>
<h1>${esc(title)}</h1>
<p>${intro}</p>
<ul>${items}</ul>
<p class="small">Every setting is described in <a href="https://github.com/paulcedrick/openartifactd/blob/main/docs/configuration.md">docs/configuration.md</a>. This page shows only while the server can't start. Version ${esc(version)}.</p>
</main></body></html>`;
}
