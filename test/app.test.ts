import { describe, expect, test } from "bun:test";
import { loadMigrations } from "../src/migrate.ts";
import { contentHost, json, setup } from "./helpers.ts";
import { FIRST_WORKSPACE as W1 } from "../src/workspaces.ts";

describe("app icons", () => {
  test("pages link a phone icon that the server serves as a PNG file", async () => {
    // Served from the build, as in production. An icon inlined as a data URL is ignored by some phones.
    const { req } = await setup({}, { clientDir: new URL("../dist/client/", import.meta.url) });
    const html = await (await req("/login")).text();
    const href = html.match(/<link rel="apple-touch-icon" href="([^"]+)"/)?.[1];
    expect(href).toStartWith("/assets/");
    const icon = await req(href!);
    expect(icon.status).toBe(200);
    expect([...new Uint8Array(await icon.arrayBuffer()).slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });
});

const PAGE = `<!doctype html><title>Q1 infra plan</title><link rel="stylesheet" href="assets/app.css"><h1>Plan</h1><p>Move backups to week 2.</p>`;

describe("publish API", () => {
  test("refuses requests without a key", async () => {
    const { req } = await setup();
    const r = await req("/api/artifacts", json({ title: "x", html: "<p>x</p>" }));
    expect(r.status).toBe(401);
    const bad = await req("/api/artifacts", json({ title: "x", html: "<p>x</p>" }, "oa_nope"));
    expect(bad.status).toBe(401);
  });

  test("publishes HTML, lists it, and adds versions at the same link", async () => {
    const { req, apiKey } = await setup();
    const key = await apiKey("claude-yuki");
    const r = await req("/api/artifacts", json({ html: PAGE, project: "infra", tags: ["plan", "Infra"] }, key));
    expect(r.status).toBe(201);
    const made = (await r.json()) as { id: string; version: number; url: string };
    expect(made.version).toBe(1);
    expect(made.url).toBe(`http://localhost:8787/a/${made.id}`);

    const v2 = await req(`/api/artifacts/${made.id}/versions`, json({ html: PAGE.replace("week 2", "week 3"), note: "Moved backups" }, key));
    expect(v2.status).toBe(200);
    expect(((await v2.json()) as { version: number }).version).toBe(2);

    const list = (await (await req("/api/artifacts?project=infra", { headers: { authorization: `Bearer ${key}` } })).json()) as {
      artifacts: { id: string; title: string; tags: string[]; agent: string; version: number }[];
    };
    expect(list.artifacts).toHaveLength(1);
    expect(list.artifacts[0]).toMatchObject({ id: made.id, title: "Q1 infra plan", tags: ["plan", "infra"], agent: "claude-yuki", version: 2 });

    const one = (await (await req(`/api/artifacts/${made.id}`, { headers: { authorization: `Bearer ${key}` } })).json()) as {
      versions: { version: number; note: string | null; by: string }[];
    };
    expect(one.versions.map((v) => [v.version, v.note, v.by])).toEqual([
      [2, "Moved backups", "claude-yuki"],
      [1, null, "claude-yuki"],
    ]);
  });

  test("accepts multipart uploads with folders", async () => {
    const { req, apiKey } = await setup();
    const key = await apiKey();
    const form = new FormData();
    form.set("title", "Styled page");
    form.set("tags", "design, draft");
    form.append("file", new File([PAGE], "index.html"));
    form.append("file:assets/app.css", new File(["h1{color:teal}"], "app.css"));
    const r = await req("/api/artifacts", { method: "POST", body: form, headers: { authorization: `Bearer ${key}` } });
    expect(r.status).toBe(201);
    const { id } = (await r.json()) as { id: string };
    const one = (await (await req(`/api/artifacts/${id}`, { headers: { authorization: `Bearer ${key}` } })).json()) as {
      title: string;
      tags: string[];
      versions: { entry: string; files: { path: string }[] }[];
    };
    expect(one.title).toBe("Styled page");
    expect(one.tags).toEqual(["design", "draft"]);
    expect(one.versions[0]!.entry).toBe("index.html");
    expect(one.versions[0]!.files.map((f) => f.path).sort()).toEqual(["assets/app.css", "index.html"]);
  });

  test("rejects bad uploads with a reason", async () => {
    const { req, apiKey } = await setup();
    const key = await apiKey();
    const cases: [unknown, number, RegExp][] = [
      [{ title: "x", files: [{ path: "a.css", content: "x" }] }, 400, /html/i],
      [{ title: "x", files: [{ path: "index.html", content: "x" }, { path: "run.exe", content: "x" }] }, 400, /not allowed/],
      [{ title: "x", files: [{ path: "../index.html", content: "x" }] }, 400, /Bad file path/],
      [{ title: "x", html: "x".repeat(1.2 * 1024 * 1024) }, 413, /Too large/],
      [{ html: "<p>no title anywhere</p>" }, 400, /title/],
    ];
    for (const [body, status, msg] of cases) {
      const r = await req("/api/artifacts", json(body, key));
      expect(r.status).toBe(status);
      expect(((await r.json()) as { error: string }).error).toMatch(msg);
    }
    expect((await req("/api/artifacts/nope1234/versions", json({ html: PAGE }, key))).status).toBe(404);
  });

  test("revoked keys stop working", async () => {
    const { req, apiKey, auth } = await setup();
    const key = await apiKey("old-agent");
    const [k] = (await auth.listKeys(W1)) as unknown as { id: number }[];
    await auth.revokeKey(W1, k!.id, { userId: 0, role: "admin" });
    expect((await req("/api/artifacts", json({ html: PAGE }, key))).status).toBe(401);
  });
});

describe("viewing", () => {
  async function published(env: Record<string, string> = {}) {
    const ctx = await setup(env);
    const key = await ctx.apiKey();
    const form = new FormData();
    form.append("file", new File([PAGE], "index.html"));
    form.append("file:assets/app.css", new File(["h1{color:teal}"], "app.css"));
    const { id } = (await (await ctx.req("/api/artifacts", { method: "POST", body: form, headers: { authorization: `Bearer ${key}` } })).json()) as {
      id: string;
    };
    return { ...ctx, id, key };
  }

  test("pages need a signed-in team member", async () => {
    const { req, id } = await published();
    const r = await req(`/a/${id}`);
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe(`/login?next=${encodeURIComponent(`/a/${id}`)}`);
  });

  test("the viewer frames the page from the content domain with a signed link", async () => {
    const { req, id, session } = await published();
    const cookie = await session();
    const html = await (await req(`/a/${id}`, { headers: { cookie } })).text();
    const src = html.match(/<iframe[^>]+src="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&");
    expect(src).toStartWith(`http://${contentHost(id)}/t/1.`);
    expect(html).toContain('sandbox="allow-scripts allow-same-origin');

    const u = new URL(src!);
    const page = await req(u.pathname, { host: u.host });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("content-security-policy")).toBe("frame-ancestors http://localhost:8787");
    expect(page.headers.get("set-cookie")).toBeNull();
    expect(await page.text()).toBe(PAGE);

    // Relative assets resolve under the same token.
    const css = await req(u.pathname.replace(/index\.html$/, "assets/app.css"), { host: u.host });
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toContain("text/css");
  });

  test("the content domain refuses bad tokens, other artifacts and app routes", async () => {
    const { req, id, session, cfg } = await published();
    const cookie = await session();
    const html = await (await req(`/a/${id}`, { headers: { cookie } })).text();
    const u = new URL(html.match(/<iframe[^>]+src="([^"]+)"/)![1]!.replace(/&amp;/g, "&"));

    expect((await req(u.pathname.replace(/\/t\/[^/]+/, "/t/1.9999999999.forged"), { host: u.host })).status).toBe(403);
    // A token for one artifact doesn't open another.
    expect((await req(u.pathname, { host: contentHost("other123") })).status).toBe(403);
    // The app itself is never served from the content domain, so its cookies never go there.
    expect((await req("/", { host: u.host, headers: { cookie } })).status).toBe(404);
    expect((await req("/api/artifacts", { host: u.host })).status).toBe(404);
    expect(cfg.contentHost).toContain("{id}");
  });

  test("single-host mode serves every page from one host, sealed in an opaque origin", async () => {
    const ctx = await published({ CONTENT_HOST: "pages.localhost:8787" });
    const { id, key } = ctx;
    const { id: other } = (await (await ctx.req("/api/artifacts", json({ title: "Other", html: PAGE }, key))).json()) as { id: string };
    const cookie = await ctx.session();
    const html = await (await ctx.req(`/a/${id}`, { headers: { cookie } })).text();
    const src = html.match(/<iframe[^>]+src="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&");
    expect(src).toStartWith(`http://pages.localhost:8787/${id}/t/1.`);
    const sandbox = html.match(/<iframe[^>]+sandbox="([^"]+)"/)![1]!;
    expect(sandbox).toContain("allow-scripts");
    expect(sandbox).not.toContain("allow-same-origin");

    const u = new URL(src!);
    // Opened by a browser (in the viewer, or on its own in a tab): sealed by the CSP, with the storage stand-ins.
    const framed = await ctx.req(u.pathname, { host: u.host, headers: { "sec-fetch-dest": "iframe" } });
    expect(framed.status).toBe(200);
    expect(framed.headers.get("content-security-policy")).toBe(
      "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads; frame-ancestors http://localhost:8787",
    );
    expect(framed.headers.get("vary")).toBe("sec-fetch-dest, accept");
    const body = await framed.text();
    expect(body).toContain("storage for sealed pages");
    expect(body.replace(/<script>\/\* openartifactd[^]*?<\/script>/, "")).toBe(PAGE);
    const tab = await ctx.req(u.pathname, { host: u.host, headers: { "sec-fetch-dest": "document" } });
    expect(await tab.text()).toContain("storage for sealed pages");
    // Agents downloading the files get them exactly as published.
    const raw = await ctx.req(u.pathname, { host: u.host });
    expect(raw.headers.get("content-security-policy")).toStartWith("sandbox ");
    expect(await raw.text()).toBe(PAGE);
    // Relative assets, and only with this page's token.
    expect((await ctx.req(u.pathname.replace(/index\.html$/, "assets/app.css"), { host: u.host })).status).toBe(200);
    expect((await ctx.req(u.pathname.replace(id, other), { host: u.host })).status).toBe(403);
    // The pages host never serves the app, and the app's host never serves pages.
    expect((await ctx.req("/", { host: u.host, headers: { cookie } })).status).toBe(404);
    expect((await ctx.req("/api/artifacts", { host: u.host })).status).toBe(404);
    expect((await ctx.req(u.pathname, { headers: { cookie } })).status).not.toBe(200);
  });

  test("a session cookie a page sent in the background counts for nothing", async () => {
    const { req, id, session } = await published();
    const cookie = await session();
    // A link from a page on a sibling host: a navigation, so the session counts.
    expect((await req(`/a/${id}`, { headers: { cookie, "sec-fetch-site": "same-site", "sec-fetch-mode": "navigate" } })).status).toBe(200);
    expect((await req(`/a/${id}`, { headers: { cookie, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" } })).status).toBe(200);
    // A fetch or image from that page: as if signed out.
    expect((await req(`/a/${id}`, { headers: { cookie, "sec-fetch-site": "same-site", "sec-fetch-mode": "no-cors" } })).status).toBe(302);
    expect((await req("/api/artifacts", { headers: { cookie, "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors" } })).status).toBe(401);
  });

  test("home lists projects; project pages, Everything and search filter", async () => {
    const { req, session, key, id } = await published();
    await req(`/api/artifacts/${id}/versions`, json({ html: PAGE, project: "infra", note: "Moved backups" }, key));
    await req("/api/artifacts", json({ title: "Weekly metrics report", html: "<p>Report</p>", project: "metrics", tags: ["report"] }, key));
    await req("/api/artifacts", json({ title: "Loose notes", html: "<p>Notes</p>" }, key));
    const cookie = await session();
    const get = async (path: string) => (await req(path, { headers: { cookie } })).text();

    const home = await get("/");
    expect(home).toContain("Q1 infra plan");
    expect(home).toContain("Weekly metrics report");
    expect(home).toContain('href="/p/infra"');
    expect(home).toContain('href="/no-project"');

    const metrics = await get("/p/metrics");
    expect(metrics).toContain("Weekly metrics report");
    expect(metrics).not.toContain("Q1 infra plan");
    const infra = await get("/p/infra");
    expect(infra).toContain("Moved backups"); // the version note, in Recent changes
    expect(infra).toContain("2 versions");
    expect((await req("/p/nope", { headers: { cookie } })).status).toBe(404);
    expect(await get("/no-project")).toContain("Loose notes");

    const search = await get("/everything?q=backups");
    expect(search).toContain("Q1 infra plan");
    expect(search).not.toContain("Weekly metrics report");
    const two = await get("/everything?project=metrics&none=1");
    expect(two).toContain("Weekly metrics report");
    expect(two).toContain("Loose notes");
    expect(two).not.toContain("Q1 infra plan");
    const tagged = await get("/everything?tag=report");
    expect(tagged).toContain("Weekly metrics report");
    expect(tagged).not.toContain("Loose notes");

    // Links to the old single-page index still land somewhere sensible.
    expect((await req("/?project=metrics", { headers: { cookie } })).headers.get("location")).toBe("/p/metrics");
    expect((await req("/?q=backups", { headers: { cookie } })).headers.get("location")).toBe("/everything?q=backups");

    const agents = await get("/agents");
    expect(agents).toContain("agent-test");
    const projects = (await (await req("/api/projects", { headers: { cookie } })).json()) as { projects: { name: string | null; pages: number }[] };
    expect(projects.projects.map((p) => p.name).sort()).toEqual(["infra", "metrics", null].sort());
  });

  test("with nothing published, the listings offer a way to start instead of empty filters and search", async () => {
    const { req, session } = await setup();
    const cookie = await session();
    const get = async (path: string) => (await req(path, { headers: { cookie } })).text();

    for (const path of ["/everything", "/everything?q=plan", "/tags"]) {
      const html = await get(path);
      expect(html).toContain("Nothing published yet");
      expect(html).toContain("Connect an agent");
      // No filter column (it pushed the empty state aside) and no search box over nothing.
      expect(html).not.toContain('aria-label="Filters"');
      expect(html).not.toContain('role="search"');
    }
    const loose = await get("/no-project");
    expect(loose).toContain("No pages without a project");
    expect(loose).not.toContain("Recent changes");
  });

  test("a search that finds nothing names the search and offers to clear it, keeping the filters", async () => {
    const { req, session, key } = await published();
    await req("/api/artifacts", json({ title: "Weekly metrics report", html: "<p>Report</p>", project: "metrics", tags: ["report"] }, key));
    const cookie = await session();
    const get = async (path: string) => (await req(path, { headers: { cookie } })).text();

    const everything = await get("/everything?q=zzzz");
    expect(everything).toContain("Nothing matches “zzzz”");
    expect(everything).toMatch(/href="\/everything"[^>]*>Clear filters/);
    expect(everything).toContain('aria-label="Filters"');
    expect(everything).not.toContain("Nothing published yet");
    // Pages exist but none is tagged with this: still not "nothing published".
    expect(await get("/tags?q=zzzz")).toContain("Nothing matches “zzzz”");
  });

  test("the sidebar lists the workspace's projects, newest activity first, and marks the one open", async () => {
    const { req, session, key, id } = await published();
    await req(`/api/artifacts/${id}/versions`, json({ html: PAGE, project: "infra" }, key));
    await req("/api/artifacts", json({ title: "Weekly metrics report", html: "<p>Report</p>", project: "metrics" }, key));
    await req("/api/artifacts", json({ title: "Loose notes", html: "<p>Notes</p>" }, key));
    const cookie = await session();
    /** The sidebar's project links, in order: [href, aria-current, text]. */
    const sidebar = async (path: string) => {
      const html = await (await req(path, { headers: { cookie } })).text();
      const nav = html.match(/<nav aria-label="Projects"[^>]*>([\s\S]*?)<\/nav>/)?.[1] ?? "";
      return [...nav.matchAll(/<a([^>]*)>([\s\S]*?)<\/a>/g)].map(([, attrs, body]) => [
        attrs!.match(/href="([^"]*)"/)?.[1],
        attrs!.match(/aria-current="([^"]*)"/)?.[1] ?? null,
        body!.replace(/<[^>]+>/g, "").trim(),
      ]);
    };
    // On a screen with no project list of its own: the named projects, latest first, then the pages with none.
    expect(await sidebar("/agents")).toEqual([
      ["/p/metrics", null, "metrics1"],
      ["/p/infra", null, "infra1"],
      ["/no-project", null, "No project1"],
    ]);
    expect((await sidebar("/p/infra")).map(([href, current]) => [href, current])).toEqual([
      ["/p/metrics", null],
      ["/p/infra", "page"],
      ["/no-project", null],
    ]);
    expect((await sidebar("/no-project")).find(([href]) => href === "/no-project")?.[1]).toBe("page");
  });

  test("the title menu offers the six newest other pages of the page's project", async () => {
    const { req, session, key, id } = await published();
    await req(`/api/artifacts/${id}/versions`, json({ html: PAGE, project: "infra" }, key));
    for (let i = 1; i <= 7; i++) await req("/api/artifacts", json({ title: `Infra runbook ${i}`, html: "<p>x</p>", project: "infra" }, key));
    await req("/api/artifacts", json({ title: "Weekly metrics report", html: "<p>x</p>", project: "metrics" }, key));
    // Updated last, so it is the project's newest page: were it listed, it would push runbook 2 out.
    await req(`/api/artifacts/${id}/versions`, json({ html: PAGE, note: "Bump" }, key));
    const html = await (await req(`/a/${id}`, { headers: { cookie: await session() } })).text();
    for (let i = 2; i <= 7; i++) expect(html).toContain(`Infra runbook ${i}`);
    expect(html).not.toContain("Infra runbook 1");
    expect(html).not.toContain("Weekly metrics report");
  });

  test("the grid or list choice comes back from its cookie", async () => {
    const { req, session } = await published();
    const cookie = await session();
    const pressed = (html: string) => html.match(/aria-label="(Grid|List) view"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*aria-label="(Grid|List) view"/)?.slice(1).find(Boolean);
    expect(pressed(await (await req("/everything", { headers: { cookie } })).text())).toBe("List");
    expect(pressed(await (await req("/everything", { headers: { cookie: `${cookie}; oa_layout_everything=grid` } })).text())).toBe("Grid");
  });

  test("signed-in writes from another site are refused before they reach the UI", async () => {
    const { req, session } = await setup();
    const cookie = await session();
    // Server functions (like creating an API key) are POSTs to /_serverFn/…; the origin check runs first.
    const evil = await req("/_serverFn/anything", { method: "POST", body: "{}", headers: { cookie, "content-type": "application/json", origin: "https://evil.example" } });
    expect(evil.status).toBe(403);
    expect(await evil.text()).toBe("Cross-site request refused");
  });

  test("the keys page lists keys and offers the setup", async () => {
    const { req, session, apiKey } = await setup();
    await apiKey("claude-yuki");
    const cookie = await session();
    const page = await (await req("/settings/keys", { headers: { cookie } })).text();
    expect(page).toContain("claude-yuki");
    expect(page).toContain("http://localhost:8787/mcp");
    // Sign-in first: the Claude Code command has no key in it.
    expect(page).toContain("claude mcp add --transport http artifacts http://localhost:8787/mcp --scope user<");
    // Only the open tab is rendered on the server; the others are listed.
    for (const tab of [">claude.ai<", ">Antigravity<", ">Codex<", ">OpenCode<"]) expect(page).toContain(tab);
    // The key forms say where the key goes, and the env-var form is single-quoted so the shell leaves ${OA_KEY} alone.
    expect(page).toContain("Authorization: Bearer oa_your_key");
    expect(page).toContain("Authorization: Bearer ${OA_KEY}&#x27;");
    expect(page).not.toContain("Bearer $OA_KEY&quot;");
  });
});

describe("health", () => {
  test("/healthz reports the running version and the database's schema", async () => {
    const { req } = await setup();
    const r = await req("/healthz");
    expect(r.status).toBe(200);
    const body = (await r.json()) as { status: string; version: string; schema: number };
    expect(body.schema).toBe(loadMigrations().at(-1)!.id);
    expect(body.status).toBe("ok");
    // A checkout without a VERSION file reports package.json's version as a dev build.
    const pkg = (await Bun.file(new URL("../package.json", import.meta.url)).json()) as { version: string };
    expect(body.version).toBe(`${pkg.version}-dev`);
  });
});
