import { describe, expect, test } from "bun:test";
import { updateChannel, type UpdateConfig } from "../src/config.ts";
import { newestOnChannel, parseVersion, Updates } from "../src/updates.ts";
import { setup } from "./helpers.ts";

const cfg = (over: Partial<UpdateConfig> = {}): UpdateConfig => ({
  enabled: true,
  channel: "stable",
  image: { registry: "https://ghcr.test", repository: "acme/oa" },
  releasesApi: "https://api.github.test/repos/acme/oa/releases",
  ...over,
});

const release = (v: string, extra: Record<string, unknown> = {}) => ({
  tag_name: `v${v}`,
  name: `v${v}`,
  body: `Notes for ${v}`,
  html_url: `https://github.com/acme/oa/releases/tag/v${v}`,
  published_at: "2026-12-01T00:00:00Z",
  draft: false,
  prerelease: false,
  ...extra,
});

/** Stands in for GHCR and GitHub. Records the URLs asked for. */
function fakeNet(tags: string[], releases: unknown[] | "fail" = []) {
  const asked: string[] = [];
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    asked.push(url);
    if (url.startsWith("https://ghcr.test/token")) return Response.json({ token: "anon" });
    if (url.startsWith("https://ghcr.test/v2/acme/oa/tags/list")) return Response.json({ name: "acme/oa", tags });
    if (url.startsWith("https://api.github.test/")) return releases === "fail" ? new Response("rate limited", { status: 403 }) : Response.json(releases);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetcher, asked };
}

const TAGS = ["edge", "latest", "stable", "0.1", "0.1.0", "0.1.1", "0.2", "0.2.0", "0.2.1", "0.10.0-rc1"];

describe("versions", () => {
  test("only plain releases parse", () => {
    expect(parseVersion("0.5.1")).toEqual([0, 5, 1]);
    expect(parseVersion("v0.5.1")).toEqual([0, 5, 1]);
    expect(parseVersion("0.5.1-dev")).toBeNull();
    expect(parseVersion("edge-1a2b3c")).toBeNull();
  });

  test("the newest release on a channel", () => {
    expect(newestOnChannel(TAGS, "stable")).toBe("0.2.1");
    expect(newestOnChannel(TAGS, "0.1")).toBe("0.1.1");
    expect(newestOnChannel(TAGS, "0.3")).toBeNull();
    expect(newestOnChannel(["0.9.0", "0.10.0"], "stable")).toBe("0.10.0"); // compared as numbers, not text
  });

  test("the channel comes from OA_CHANNEL, else OA_VERSION", () => {
    expect(updateChannel({})).toBe("stable");
    expect(updateChannel({ OA_VERSION: "0.5" })).toBe("0.5");
    expect(updateChannel({ OA_VERSION: "edge" })).toBe("edge");
    expect(updateChannel({ OA_VERSION: "0.5.1" })).toBe("stable"); // an exact pin is offered every release
    expect(updateChannel({ OA_VERSION: "0.5.1", OA_CHANNEL: "0.5" })).toBe("0.5");
    expect(updateChannel({ OA_VERSION: "latest" })).toBe("stable");
  });
});

describe("the update check", () => {
  test("offers the newest release with the notes of every release since the running one", async () => {
    const net = fakeNet(TAGS, [release("0.2.1"), release("0.2.0"), release("0.1.1"), release("0.1.0"), release("0.3.0", { draft: true })]);
    const u = new Updates(cfg(), "0.1.1", net.fetcher);
    expect(u.current().state).toBe("pending");
    const s = await u.check();
    expect(s.state).toBe("available");
    if (s.state !== "available") return;
    expect(s.latest).toBe("0.2.1");
    expect(s.releases.map((r) => r.version)).toEqual(["0.2.1", "0.2.0"]);
    expect(s.releases[0]!.notes).toBe("Notes for 0.2.1");
    expect(s.releasesUrl).toBe("https://github.com/acme/oa/releases");
    expect(u.current()).toEqual(s);
    // Anonymous pull token, then the tag list, then the notes: nothing else is fetched.
    expect(net.asked.map((a) => new URL(a).pathname)).toEqual(["/token", "/v2/acme/oa/tags/list", "/repos/acme/oa/releases"]);
  });

  test("a minor line only offers its own patches", async () => {
    const s = await new Updates(cfg({ channel: "0.1" }), "0.1.0", fakeNet(TAGS).fetcher).check();
    expect(s).toMatchObject({ state: "available", latest: "0.1.1" });
  });

  test("nothing newer: up to date", async () => {
    const s = await new Updates(cfg(), "0.2.1", fakeNet(TAGS).fetcher).check();
    expect(s).toMatchObject({ state: "current", current: "0.2.1", latest: "0.2.1" });
  });

  test("missing release notes don't hide the update", async () => {
    const s = await new Updates(cfg(), "0.2.0", fakeNet(TAGS, "fail").fetcher).check();
    expect(s).toMatchObject({ state: "available", latest: "0.2.1", releases: [] });
  });

  test("a registry that can't be reached is reported, not thrown", async () => {
    const down = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    const s = await new Updates(cfg(), "0.1.0", down).check();
    expect(s).toMatchObject({ state: "error", error: "ghcr.test answered HTTP 503" });
  });

  test("turned off, on edge, or on a development build, nothing is fetched", async () => {
    for (const [c, version] of [
      [cfg({ enabled: false }), "0.1.0"],
      [cfg({ channel: "edge" }), "edge-1a2b3c"],
      [cfg(), "0.1.0-dev"],
    ] as const) {
      const net = fakeNet(TAGS);
      const s = await new Updates(c, version, net.fetcher).check();
      expect(s.state).toBe("off");
      expect(net.asked).toEqual([]);
    }
  });
});

describe("admins", () => {
  const checked = async () => {
    const u = new Updates(cfg(), "0.1.0", fakeNet(TAGS, [release("0.2.1")]).fetcher);
    await u.check();
    return u;
  };

  test("without ADMIN_USERS, the first person who signed in is the admin", async () => {
    const { req, session, apiKey } = await setup({}, { updates: await checked() });
    const first = await session("yuki", { subject: "1" });
    const second = await session("sam", { subject: "2" });
    expect((await req("/api/updates", { headers: { cookie: first } })).status).toBe(200);
    expect((await req("/api/updates", { headers: { cookie: second } })).status).toBe(403);
    expect((await req("/api/updates", { headers: { authorization: `Bearer ${await apiKey()}` } })).status).toBe(401);
    expect((await req("/api/updates")).status).toBe(401);
  });

  test("ADMIN_USERS names logins, provider logins or emails", async () => {
    const { req, session } = await setup({ ADMIN_USERS: "Sam, oidc:kim, ops@example.com" }, { updates: await checked() });
    const status = async (cookie: string) => (await req("/api/updates", { headers: { cookie } })).status;
    expect(await status(await session("yuki", { subject: "1" }))).toBe(403); // first, but not listed
    expect(await status(await session("sam", { subject: "2" }))).toBe(200);
    expect(await status(await session("kim", { subject: "3" }))).toBe(403); // kim on GitHub isn't oidc:kim
    expect(await status(await session("kim", { subject: "kim-sub", provider: "oidc" }))).toBe(200);
    expect(await status(await session("lee", { subject: "4", email: "OPS@example.com" }))).toBe(200);
  });

  test("admins see the new release in the top bar, others don't", async () => {
    const { req, session } = await setup({}, { updates: await checked() });
    const admin = await session("yuki", { subject: "1" });
    const other = await session("sam", { subject: "2" });
    const page = async (cookie: string) => (await req("/", { headers: { cookie } })).text();
    expect(await page(admin)).toContain("0.2.1 available");
    expect(await page(other)).not.toContain("0.2.1 available");
  });

  test("an admin can check now; the answer is what the page shows", async () => {
    const { req, session } = await setup({}, { updates: new Updates(cfg(), "0.1.0", fakeNet(TAGS, [release("0.2.1")]).fetcher) });
    const cookie = await session("yuki", { subject: "1" });
    expect(await (await req("/api/updates", { headers: { cookie } })).json()).toMatchObject({ state: "pending" });
    const r = await req("/api/updates/check", { method: "POST", headers: { cookie, origin: "http://localhost:8787" } });
    expect(await r.json()).toMatchObject({ state: "available", latest: "0.2.1" });
    const cross = await req("/api/updates/check", { method: "POST", headers: { cookie, origin: "https://evil.example" } });
    expect(cross.status).toBe(403);
  });
});
