import { describe, expect, test } from "bun:test";
import { loadConfig, type UpdateConfig, type UpdaterConfig } from "../src/config.ts";
import { Installer, type UpdaterStatus } from "../src/installer.ts";
import { updaterToken } from "../src/updater/shared.ts";
import { Updates } from "../src/updates.ts";
import { APP, json, setup } from "./helpers.ts";

const URL_ = "http://updater.test:8788";
const TOKEN = "updater-token";

const checkCfg: UpdateConfig = {
  enabled: true,
  channel: "stable",
  image: { registry: "https://ghcr.test", repository: "acme/oa" },
  releasesApi: "https://api.github.test/repos/acme/oa/releases",
};

/** GHCR and GitHub offering 0.2.1 to a server on 0.1.0. */
async function offering() {
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/token")) return Response.json({ token: "anon" });
    if (url.includes("/tags/list")) return Response.json({ tags: ["0.1.0", "0.2.0", "0.2.1"] });
    return Response.json([
      { tag_name: "v0.2.1", name: "v0.2.1", body: "## What's Changed\n* Faster search by @sam in https://github.com/acme/oa/pull/12", html_url: "https://github.com/acme/oa/releases/tag/v0.2.1", published_at: "2026-12-01T00:00:00Z", draft: false, prerelease: false },
    ]);
  }) as typeof fetch;
  const u = new Updates(checkCfg, "0.1.0", fetcher);
  await u.check();
  return u;
}

const idle: UpdaterStatus = {
  version: "0.1.0",
  job: null,
  history: [
    { id: "j1", kind: "update", from: "0.0.9", to: "0.1.0", env_before: "0.0.9", by: "yuki", state: "done", step: "watch", started_at: "2026-12-07T10:00:00Z", finished_at: "2026-12-07T10:02:00Z", error: null, backup: "/backups/openartifactd-0.0.9-20261207-100000.dump" },
  ],
  backups: [{ file: "/backups/openartifactd-0.0.9-20261207-100000.dump", bytes: 2_400_000, created_at: "2026-12-07T10:00:05Z" }],
  can_go_back: { to: "0.0.9" },
};

/** Stands in for the updater service. Records what it was asked; answers with `reply`. */
function fakeUpdater(reply: (path: string, body: unknown) => Response = (path) => (path === "/status" ? Response.json(idle) : Response.json({ job: { id: "j2", kind: "update", log: [] } }, { status: 202 }))) {
  const asked: { method: string; path: string; auth: string | null; body: unknown }[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    asked.push({ method: init?.method ?? "GET", path: url.pathname, auth: new Headers(init?.headers).get("authorization"), body });
    return reply(url.pathname, body);
  }) as typeof fetch;
  return { fetcher, asked };
}

async function stack(updater = fakeUpdater(), cfg: UpdaterConfig = { url: URL_, token: TOKEN }) {
  const updates = await offering();
  const installer = new Installer(cfg, updates, updater.fetcher);
  const s = await setup({}, { updates, installer });
  const admin = await s.session("yuki", { subject: "1" });
  const other = await s.session("sam", { subject: "2" });
  const post = (path: string, cookie: string, body: unknown = {}) => {
    const init = json(body);
    return s.req(path, { ...init, headers: { ...(init.headers as Record<string, string>), cookie, origin: APP } });
  };
  return { ...s, admin, other, post, asked: updater.asked };
}

describe("installing from the app", () => {
  test("an admin installs the offered release: the updater gets the version, who asked, and the token", async () => {
    const { post, admin, asked } = await stack();
    const r = await post("/api/updates/install", admin, { version: "0.2.1" });
    expect(r.status).toBe(202);
    expect(await r.json()).toMatchObject({ job: { id: "j2" } });
    expect(asked).toEqual([{ method: "POST", path: "/update", auth: `Bearer ${TOKEN}`, body: { version: "0.2.1", by: "yuki" } }]);
  });

  test("only the release this server offers can be installed", async () => {
    const { post, admin, asked } = await stack();
    for (const version of ["0.2.0", "9.9.9", "stable", ""]) {
      const r = await post("/api/updates/install", admin, { version });
      expect(r.status).toBe(409);
      expect((await r.json()).error).toContain("This server offers 0.2.1");
    }
    expect(asked).toEqual([]);
  });

  test("people who aren't admins, API keys and other sites can't install or go back", async () => {
    const { post, req, other, admin, apiKey, asked } = await stack();
    expect((await post("/api/updates/install", other, { version: "0.2.1" })).status).toBe(403);
    expect((await post("/api/updates/go-back", other)).status).toBe(403);
    expect((await req("/api/updates/progress", { headers: { cookie: other } })).status).toBe(403);
    const key = await apiKey();
    expect((await req("/api/updates/install", json({ version: "0.2.1" }, key))).status).toBe(401);
    const cross = await req("/api/updates/install", { ...json({ version: "0.2.1" }), headers: { "content-type": "application/json", cookie: admin, origin: "https://evil.example" } });
    expect(cross.status).toBe(403);
    expect(asked).toEqual([]);
  });

  test("go back is passed on to the updater", async () => {
    const { post, admin, asked } = await stack();
    expect((await post("/api/updates/go-back", admin)).status).toBe(202);
    expect(asked).toEqual([{ method: "POST", path: "/go-back", auth: `Bearer ${TOKEN}`, body: { by: "yuki" } }]);
  });

  test("the updater's answers are passed on: progress, and an update already running", async () => {
    const busy = fakeUpdater((path) => (path === "/status" ? Response.json(idle) : Response.json({ error: "An update to 0.2.1 is already running." }, { status: 409 })));
    const { post, req, admin } = await stack(busy);
    expect(await (await req("/api/updates/progress", { headers: { cookie: admin } })).json()).toEqual({ reachable: true, updater: idle });
    const r = await post("/api/updates/install", admin, { version: "0.2.1" });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "An update to 0.2.1 is already running." });
  });

  test("an updater that is down, refuses the token, or is turned off is reported, not thrown", async () => {
    const down = { fetcher: (async () => { throw new TypeError("connect ECONNREFUSED"); }) as unknown as typeof fetch, asked: [] };
    let s = await stack(down);
    expect(await (await s.req("/api/updates/progress", { headers: { cookie: s.admin } })).json()).toEqual({ reachable: false, reason: `The updater service isn't reachable at ${URL_}.` });
    const r = await s.post("/api/updates/install", s.admin, { version: "0.2.1" });
    expect(r.status).toBe(503);

    s = await stack(fakeUpdater(() => Response.json({ error: "Wrong or missing updater token." }, { status: 401 })));
    expect((await (await s.req("/api/updates/progress", { headers: { cookie: s.admin } })).json()).reason).toContain("refused the app's token");

    s = await stack(fakeUpdater(), { url: null, token: TOKEN });
    expect((await (await s.req("/api/updates/progress", { headers: { cookie: s.admin } })).json()).reason).toContain("UPDATER_URL=off");
  });

  test("the app derives the same token as the updater, and finds it at updater:8788", () => {
    const base = { APP_URL: "http://localhost:8787", CONTENT_HOST: "{id}.localhost:8787", DATABASE_URL: "postgres://x", SESSION_SECRET: "s3cret", DEV_LOGIN: "true" };
    expect(loadConfig(base).updater).toEqual({ url: "http://updater:8788", token: updaterToken({ SESSION_SECRET: "s3cret" }) });
    expect(loadConfig({ ...base, UPDATER_TOKEN: "t", UPDATER_URL: "http://10.0.0.5:8788/" }).updater).toEqual({ url: "http://10.0.0.5:8788", token: "t" });
    expect(loadConfig({ ...base, UPDATER_URL: "off" }).updater.url).toBeNull();
    // A server updated with a command has no updater to look for, unless it names one.
    expect(loadConfig({ ...base, UPDATE_COMMAND: "fly deploy" }).updater.url).toBeNull();
    expect(loadConfig({ ...base, UPDATE_COMMAND: "fly deploy", UPDATER_URL: URL_ }).updater.url).toBe(URL_);
  });
});

describe("the update screen", () => {
  test("admins see the release notes, the button, the last update with go back, and the backups", async () => {
    const { req, admin } = await stack();
    const html = await (await req("/settings/updates", { headers: { cookie: admin } })).text();
    expect(html).toContain("0.2.1 is available");
    expect(html).toContain("Update to 0.2.1");
    expect(html).toContain("Faster search by @sam in"); // notes as text, the PR link as #12
    expect(html).toContain(">#12</a>");
    expect(html).toContain("Updated from 0.0.9 to 0.1.0 by yuki");
    expect(html).toContain("Go back to 0.0.9");
    expect(html).toContain("openartifactd-0.0.9-20261207-100000.dump");
    expect(html).toContain('href="/settings/updates"'); // the top bar's "0.2.1 available" opens this screen
  });

  test("without the updater, the screen says how to add it and how to update by hand", async () => {
    const down = { fetcher: (async () => { throw new TypeError("down"); }) as unknown as typeof fetch, asked: [] };
    const { req, admin } = await stack(down);
    const html = await (await req("/settings/updates", { headers: { cookie: admin } })).text();
    expect(html).toContain(`The updater service isn&#x27;t reachable at ${URL_}.`);
    expect(html).toContain("OA_VERSION=0.2.1");
    expect(html).toContain("docker compose pull app &amp;&amp; docker compose up -d app");
  });

  test("a server updated with a command shows that command, not compose steps or a button that can't work", async () => {
    const { req, post, admin, asked } = await stack(fakeUpdater(), { url: null, token: TOKEN, command: "npx openartifactd upgrade" });
    const screen = await (await req("/settings/updates", { headers: { cookie: admin } })).text();
    expect(screen).toContain("0.2.1 is available");
    expect(screen).toContain("npx openartifactd upgrade");
    expect(screen).not.toContain("docker compose");
    expect(screen).not.toContain("Update to 0.2.1");
    const check = await (await req("/settings/setup", { headers: { cookie: admin } })).text();
    expect(check).toContain("0.2.1 is available. Update with: npx openartifactd upgrade");
    // Asked anyway, e.g. by a script: refused with the same answer.
    const install = await post("/api/updates/install", admin, { version: "0.2.1" });
    expect(install.status).toBe(503);
    expect(((await install.json()) as { error: string }).error).toContain("npx openartifactd upgrade");
    expect(asked).toEqual([]);
  });

  test("others are told it's for admins, and nothing is asked of the updater", async () => {
    const { req, other, asked } = await stack();
    const html = await (await req("/settings/updates", { headers: { cookie: other } })).text();
    expect(html).toContain("Only admins can install updates.");
    expect(html).not.toContain("Update to 0.2.1");
    expect(asked).toEqual([]);
  });
});
