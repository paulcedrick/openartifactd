// The updater service: a small HTTP API on the internal "updates" network that only the app can reach, with the
// Docker socket, the project folder (compose.yml and .env) and a backups volume. See docs/updater.md.
//
//   GET  /status                   the running or last job, history, backups, whether "go back" is possible
//   POST /update   {version, by}   start an update to that release
//   POST /go-back  {by}            go back to the version before the last successful update
//
// Every request needs `Authorization: Bearer <token>` (shared.ts: UPDATER_TOKEN, or derived from SESSION_SECRET).

import { readFileSync } from "node:fs";
import { Busy, Updater } from "./core.ts";
import { describeSelf, DockerHost } from "./docker.ts";
import { sameSecret, updaterToken } from "./shared.ts";

const env = process.env;
const token = updaterToken(env);
if (!token) {
  console.error("The updater needs SESSION_SECRET (from .env) or UPDATER_TOKEN, the same as the app. See docs/updater.md.");
  process.exit(1);
}

let version = "dev";
try {
  version = readFileSync(new URL("../../VERSION", import.meta.url), "utf8").trim() || version;
} catch {}

const projectDir = env.PROJECT_DIR ?? "/project";
const backupDir = env.BACKUP_DIR ?? "/backups";
const self = await describeSelf(projectDir);
const host = new DockerHost({
  projectDir,
  backupDir,
  project: env.COMPOSE_PROJECT ?? self.project ?? "openartifactd",
  hostProjectDir: self.hostProjectDir,
});
const updater = new Updater(host, {
  version,
  backupDir,
  keepBackups: Number(env.KEEP_BACKUPS ?? 5),
  pull: env.UPDATER_PULL !== "never",
  watchSeconds: Number(env.WATCH_SECONDS ?? 60),
  preflightSeconds: Number(env.PREFLIGHT_SECONDS ?? 180),
  appHost: env.APP_HOST ?? "app",
});
await updater.resume();

const json = (body: unknown, status = 200) => Response.json(body, { status });

Bun.serve({
  port: Number(env.PORT ?? 8788),
  async fetch(req) {
    const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!given || !sameSecret(given, token)) return json({ error: "Wrong or missing updater token." }, 401);
    const path = new URL(req.url).pathname;
    try {
      if (req.method === "GET" && path === "/status") return json(await updater.status());
      if (req.method === "POST" && (path === "/update" || path === "/go-back")) {
        const body = (await req.json().catch(() => ({}))) as { version?: unknown; by?: unknown };
        const by = typeof body.by === "string" ? body.by.slice(0, 100) : null;
        const job = path === "/update" ? await updater.update(String(body.version ?? ""), by) : await updater.goBack(by);
        console.log(`${job.kind} to ${job.to} started by ${by ?? "someone"}`);
        return json({ job }, 202);
      }
      return json({ error: "Not found" }, 404);
    } catch (e) {
      return json({ error: (e as Error).message }, e instanceof Busy ? 409 : 400);
    }
  },
});
console.log(`openartifactd updater ${version} listening on :${env.PORT ?? 8788} (project ${projectDir}, backups ${backupDir})`);
