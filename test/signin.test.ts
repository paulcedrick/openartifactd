import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { setup } from "./helpers.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Req = (p: string, i?: RequestInit) => Promise<Response>;

/** Follows the start of a sign-in and returns the provider URL, the state and the state cookie. */
async function startSignIn(req: Req, provider: "github" | "oidc", next = "/a/abc12345") {
  const r = await req(`/auth/${provider}?next=${encodeURIComponent(next)}`);
  expect(r.status).toBe(302);
  const loc = new URL(r.headers.get("location")!);
  const cookie = r.headers.get("set-cookie")!.split(";")[0]!;
  return { loc, state: loc.searchParams.get("state")!, cookie };
}

/** A refused sign-in goes back to the sign-in page, which shows the reason once, with status 403. */
async function refusedPage(req: Req, r: Response) {
  expect(r.status).toBe(302);
  expect(r.headers.get("location")).toBe("/login");
  const reason = r.headers.getSetCookie().find((c) => c.startsWith("oa_login_error="))!.split(";")[0]!;
  const page = await req("/login", { headers: { cookie: reason } });
  // Only once: the page clears the cookie.
  expect(page.headers.getSetCookie().some((c) => c.startsWith("oa_login_error=;"))).toBe(true);
  return page;
}

const sessionCookie = (r: Response) => r.headers.getSetCookie().find((c) => c.startsWith("oa_session="));

describe("GitHub", () => {
  /** Pretends to be GitHub. `memberships` maps org name to what /user/memberships/orgs/<org> returns. */
  function fakeGitHub(memberships: Record<string, { status: number; body?: unknown }>, login = "octo", emails?: { email: string; primary: boolean; verified: boolean }[]) {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://github.com/login/oauth/access_token") {
        expect(JSON.parse(String(init?.body))).toMatchObject({ client_id: "cid", client_secret: "csecret", code: "the-code" });
        return Response.json({ access_token: "gho_test" });
      }
      if (url === "https://api.github.com/user") return Response.json({ id: 9999948, login, name: "Octo Cat", avatar_url: null });
      if (url === "https://api.github.com/user/emails" && emails) return Response.json(emails);
      const m = url.match(/^https:\/\/api\.github\.com\/user\/memberships\/orgs\/(.+)$/);
      if (m && memberships[m[1]!]) return Response.json(memberships[m[1]!]!.body ?? {}, { status: memberships[m[1]!]!.status });
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;
  }

  test("org members get a session and land where they started", async () => {
    const { req } = await setup();
    const { loc, state, cookie } = await startSignIn(req, "github");
    expect(loc.origin + loc.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(loc.searchParams.get("scope")).toBe("read:org user:email");
    expect(loc.searchParams.get("redirect_uri")).toBe("http://localhost:8787/auth/github/callback");

    fakeGitHub({ acme: { status: 200, body: { state: "active" } } });
    const r = await req(`/auth/github/callback?code=the-code&state=${state}`, { headers: { cookie } });
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/a/abc12345");
    const session = sessionCookie(r)!;
    expect(session).toContain("HttpOnly");
    expect(session).toContain("SameSite=Lax");

    globalThis.fetch = realFetch;
    const home = await req("/", { headers: { cookie: session.split(";")[0]! } });
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("octo");
  });

  test("people outside the org are turned away", async () => {
    const { req, db } = await setup();
    const { state, cookie } = await startSignIn(req, "github");
    fakeGitHub({ acme: { status: 404, body: { message: "Not Found" } } });
    const r = await req(`/auth/github/callback?code=the-code&state=${state}`, { headers: { cookie } });
    const page = await refusedPage(req, r);
    expect(page.status).toBe(403);
    expect(await page.text()).toContain("Only members of the acme GitHub org");
    const [{ n }] = await db`select count(*)::int as n from sessions`;
    expect(n).toBe(0);
  });

  test("pending invitations don't count as membership", async () => {
    const { req } = await setup();
    const { state, cookie } = await startSignIn(req, "github");
    fakeGitHub({ acme: { status: 200, body: { state: "pending" } } });
    expect((await refusedPage(req, await req(`/auth/github/callback?code=the-code&state=${state}`, { headers: { cookie } }))).status).toBe(403);
  });

  test("membership of any listed org is enough", async () => {
    const { req } = await setup({ GITHUB_ORG: "acme,friends" });
    const { state, cookie } = await startSignIn(req, "github");
    fakeGitHub({ acme: { status: 404 }, friends: { status: 200, body: { state: "active" } } });
    expect((await req(`/auth/github/callback?code=the-code&state=${state}`, { headers: { cookie } })).status).toBe(302);
  });

  test("listed users get in without an org, and without the read:org scope", async () => {
    const { req } = await setup({ GITHUB_ORG: "", GITHUB_USERS: "Octo" });
    const { loc, state, cookie } = await startSignIn(req, "github");
    expect(loc.searchParams.get("scope")).toBe("user:email");
    fakeGitHub({}); // any org lookup would throw
    const r = await req(`/auth/github/callback?code=the-code&state=${state}`, { headers: { cookie } });
    expect(r.status).toBe(302);
    expect(sessionCookie(r)).toBeDefined();
  });

  test("users who aren't listed are turned away", async () => {
    const { req } = await setup({ GITHUB_ORG: "", GITHUB_USERS: "someone-else" });
    const { state, cookie } = await startSignIn(req, "github");
    fakeGitHub({});
    const r = await req(`/auth/github/callback?code=the-code&state=${state}`, { headers: { cookie } });
    const page = await refusedPage(req, r);
    expect(page.status).toBe(403);
    expect(await page.text()).toContain("octo isn&#x27;t on this site&#x27;s list");
  });

  test("someone with an email account signs in to that same account with GitHub, when GitHub verified the address", async () => {
    const { req, db } = await setup({ GITHUB_ORG: "", GITHUB_USERS: "someone-else" });
    const [ana] = await db`insert into users (provider, subject, login, name, email) values ('local', 'ana@example.com', 'ana@example.com', 'Ana', 'ana@example.com') returning id`;
    await db`insert into memberships (workspace_id, user_id) values (1, ${ana.id})`;

    const { state, cookie } = await startSignIn(req, "github");
    fakeGitHub({}, "octo", [{ email: "Ana@Example.com", primary: true, verified: true }]);
    const r = await req(`/auth/github/callback?code=the-code&state=${state}`, { headers: { cookie } });
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/a/abc12345");
    expect(await db`select user_id::int as id from sessions`).toEqual([{ id: Number(ana.id) }]);
    expect(await db`select 1 from users where provider = 'github'`).toEqual([]);
  });

  test("someone who already has a GitHub account here keeps signing in to it, even when an email account has the address", async () => {
    const { req, db } = await setup({ GITHUB_ORG: "", GITHUB_USERS: "octo" });
    const [gh] = await db`insert into users (provider, subject, login, email) values ('github', '9999948', 'octo', null) returning id`;
    await db`insert into users (provider, subject, login, email) values ('local', 'ana@example.com', 'ana@example.com', 'ana@example.com')`;
    const { state, cookie } = await startSignIn(req, "github");
    fakeGitHub({}, "octo", [{ email: "ana@example.com", primary: true, verified: true }]);
    expect((await req(`/auth/github/callback?code=the-code&state=${state}`, { headers: { cookie } })).status).toBe(302);
    expect(await db`select user_id::int as id from sessions`).toEqual([{ id: Number(gh.id) }]);
  });

  test("an address GitHub hasn't verified doesn't open the email account that has it", async () => {
    const { req, db } = await setup({ GITHUB_ORG: "", GITHUB_USERS: "someone-else" });
    await db`insert into users (provider, subject, login, name, email) values ('local', 'ana@example.com', 'ana@example.com', 'Ana', 'ana@example.com')`;
    const { state, cookie } = await startSignIn(req, "github");
    fakeGitHub({}, "octo", [{ email: "ana@example.com", primary: true, verified: false }]);
    const page = await refusedPage(req, await req(`/auth/github/callback?code=the-code&state=${state}`, { headers: { cookie } }));
    expect(page.status).toBe(403);
    expect(await db`select 1 from sessions`).toEqual([]);
  });

  test("a callback without the matching state is refused", async () => {
    const { req } = await setup();
    const { cookie } = await startSignIn(req, "github");
    fakeGitHub({ acme: { status: 200, body: { state: "active" } } });
    const r = await req(`/auth/github/callback?code=the-code&state=wrong`, { headers: { cookie } });
    const page = await refusedPage(req, r);
    expect(page.status).toBe(403);
    expect(await page.text()).toContain("expired");
  });
});

describe("OIDC", () => {
  const ISSUER = "https://id.example.com";
  const oidcEnv = { OIDC_ISSUER: ISSUER, OIDC_CLIENT_ID: "oidc-client", OIDC_CLIENT_SECRET: "oidc secret", OIDC_NAME: "Acme SSO", OIDC_ALLOWED_DOMAINS: "acme.dev" };

  /** Pretends to be an OIDC provider. Records the token request so tests can check it. */
  function fakeIdp(opts: { userinfo?: Record<string, unknown>; authMethods?: string[]; issuer?: string } = {}) {
    const seen: { tokenBody?: URLSearchParams; tokenAuth?: string | null } = {};
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${ISSUER}/.well-known/openid-configuration`) {
        return Response.json({
          issuer: opts.issuer ?? ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          userinfo_endpoint: `${ISSUER}/userinfo`,
          token_endpoint_auth_methods_supported: opts.authMethods ?? ["client_secret_basic", "client_secret_post"],
        });
      }
      if (url === `${ISSUER}/token`) {
        seen.tokenBody = new URLSearchParams(String(init?.body));
        seen.tokenAuth = new Headers(init?.headers).get("authorization");
        return Response.json({ access_token: "at_test", token_type: "Bearer" });
      }
      if (url === `${ISSUER}/userinfo`) {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer at_test");
        return Response.json(opts.userinfo ?? { sub: "u-1", email: "Yuki@acme.dev", email_verified: true, name: "Yuki", preferred_username: "yuki" });
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;
    return seen;
  }

  test("the sign-in page offers every provider that's set up", async () => {
    const { req } = await setup(oidcEnv);
    const page = await (await req("/login")).text();
    expect(page).toContain("Sign in with GitHub");
    expect(page).toContain("Sign in with Acme SSO");
    expect(page).toContain('href="/auth/oidc"');
  });

  test("verified emails at an allowed domain get a session, with PKCE and client_secret_basic", async () => {
    const { req } = await setup(oidcEnv);
    const seen = fakeIdp();
    const { loc, state, cookie } = await startSignIn(req, "oidc");
    expect(loc.origin + loc.pathname).toBe(`${ISSUER}/authorize`);
    expect(Object.fromEntries(loc.searchParams)).toMatchObject({
      response_type: "code",
      client_id: "oidc-client",
      redirect_uri: "http://localhost:8787/auth/oidc/callback",
      scope: "openid email profile",
      code_challenge_method: "S256",
    });

    const r = await req(`/auth/oidc/callback?code=the-code&state=${state}`, { headers: { cookie } });
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/a/abc12345");
    expect(sessionCookie(r)).toBeDefined();

    expect(seen.tokenBody!.get("code")).toBe("the-code");
    expect(seen.tokenBody!.get("client_secret")).toBeNull();
    expect(seen.tokenAuth).toBe(`Basic ${btoa("oidc-client:oidc%20secret")}`);
    const challenge = createHash("sha256").update(seen.tokenBody!.get("code_verifier")!).digest("base64url");
    expect(challenge).toBe(loc.searchParams.get("code_challenge")!);

    globalThis.fetch = realFetch;
    const home = await req("/", { headers: { cookie: sessionCookie(r)!.split(";")[0]! } });
    expect(await home.text()).toContain("yuki");
  });

  test("client_secret_post when that's all the provider takes", async () => {
    const { req } = await setup(oidcEnv);
    const seen = fakeIdp({ authMethods: ["client_secret_post"] });
    const { state, cookie } = await startSignIn(req, "oidc");
    expect((await req(`/auth/oidc/callback?code=the-code&state=${state}`, { headers: { cookie } })).status).toBe(302);
    expect(seen.tokenAuth).toBeNull();
    expect(seen.tokenBody!.get("client_secret")).toBe("oidc secret");
  });

  test("unverified emails and other domains are turned away", async () => {
    const { req, db } = await setup(oidcEnv);
    // An email account with the unverified address: an unverified claim mustn't open it either.
    await db`insert into users (provider, subject, login, email) values ('local', 'sam@acme.dev', 'sam@acme.dev', 'sam@acme.dev')`;
    for (const [userinfo, message] of [
      [{ sub: "u-2", email: "sam@acme.dev", email_verified: false }, "hasn&#x27;t verified your email"],
      [{ sub: "u-3", email: "sam@elsewhere.com", email_verified: true }, "sam@elsewhere.com isn&#x27;t on this site&#x27;s list"],
      [{ sub: "u-4" }, "Your account isn&#x27;t on this site&#x27;s list"],
    ] as const) {
      fakeIdp({ userinfo });
      const { state, cookie } = await startSignIn(req, "oidc");
      const r = await req(`/auth/oidc/callback?code=the-code&state=${state}`, { headers: { cookie } });
      const page = await refusedPage(req, r);
      expect(page.status).toBe(403);
      expect(await page.text()).toContain(message);
    }
    const [{ n }] = await db`select count(*)::int as n from sessions`;
    expect(n).toBe(0);
  });

  test("listed emails and OIDC_ALLOW_ANY_USER", async () => {
    let ctx = await setup({ ...oidcEnv, OIDC_ALLOWED_DOMAINS: "", OIDC_ALLOWED_EMAILS: "sam@elsewhere.com" });
    fakeIdp({ userinfo: { sub: "u-5", email: "sam@elsewhere.com", email_verified: "true" } });
    let s = await startSignIn(ctx.req, "oidc");
    expect((await ctx.req(`/auth/oidc/callback?code=the-code&state=${s.state}`, { headers: { cookie: s.cookie } })).status).toBe(302);

    ctx = await setup({ ...oidcEnv, OIDC_ALLOWED_DOMAINS: "", OIDC_ALLOW_ANY_USER: "true" });
    fakeIdp({ userinfo: { sub: "u-6" } });
    s = await startSignIn(ctx.req, "oidc");
    expect((await ctx.req(`/auth/oidc/callback?code=the-code&state=${s.state}`, { headers: { cookie: s.cookie } })).status).toBe(302);
  });

  test("someone with an email account signs in to that same account with a provider that verified the address", async () => {
    const { req, db } = await setup({ ...oidcEnv, OIDC_ALLOWED_DOMAINS: "elsewhere.com" });
    const [ana] = await db`insert into users (provider, subject, login, name, email) values ('local', 'ana@acme.dev', 'ana@acme.dev', 'Ana', 'ana@acme.dev') returning id`;
    await db`insert into memberships (workspace_id, user_id) values (1, ${ana.id})`;
    fakeIdp({ userinfo: { sub: "g-1", email: "ana@acme.dev", email_verified: true } });
    const s = await startSignIn(req, "oidc");
    expect((await req(`/auth/oidc/callback?code=the-code&state=${s.state}`, { headers: { cookie: s.cookie } })).status).toBe(302);
    expect(await db`select user_id::int as id from sessions`).toEqual([{ id: Number(ana.id) }]);
    expect(await db`select 1 from users where provider = 'oidc'`).toEqual([]);
  });

  test("a GitHub sign-in's state can't finish an OIDC sign-in", async () => {
    const { req } = await setup(oidcEnv);
    fakeIdp();
    const { state, cookie } = await startSignIn(req, "github");
    const r = await req(`/auth/oidc/callback?code=the-code&state=${state}`, { headers: { cookie } });
    const page = await refusedPage(req, r);
    expect(page.status).toBe(403);
    expect(await page.text()).toContain("expired");
  });

  test("an issuer that doesn't match its discovery document is refused", async () => {
    const { req } = await setup(oidcEnv);
    fakeIdp({ issuer: "https://evil.example.com" });
    expect((await req("/auth/oidc")).status).toBe(500);
  });
});

test("providers that aren't set up don't exist", async () => {
  const { req } = await setup();
  expect((await req("/auth/oidc")).status).toBe(404);
  expect((await req("/auth/oidc/callback?code=x&state=y")).status).toBe(404);
});

test("dev sign-in is off unless asked for", async () => {
  const { req } = await setup();
  expect((await req("/auth/dev", { method: "POST" })).status).toBe(404);
});

describe("cookies over https", () => {
  const https = { APP_URL: "https://artifacts.example.com", CONTENT_HOST: "pages.example.com" };

  test("session and sign-in state use __Host- cookies, which sibling subdomains can't plant", async () => {
    const { req, session } = await setup(https);
    const cookie = await session();
    expect(cookie).toStartWith("__Host-oa_session=");
    expect((await req("/", { headers: { cookie } })).status).toBe(200);
    // An old-style cookie next to it is ignored: the __Host- one decides.
    expect((await req("/", { headers: { cookie: `oa_session=planted; ${cookie}` } })).status).toBe(200);

    const r = await req("/auth/github?next=/");
    const state = r.headers.getSetCookie().find((c) => c.startsWith("__Host-oa_oauth_state="))!;
    expect(state).toContain("Path=/;");
    expect(state).toContain("Secure");
  });

  test("a session from before the rename moves to the new cookie, with no new sign-in", async () => {
    const { req, session } = await setup(https);
    const token = (await session()).split("=")[1]!;
    const r = await req("/", { headers: { cookie: `oa_session=${token}` } });
    expect(r.status).toBe(200);
    const set = r.headers.getSetCookie();
    expect(set.some((c) => c.startsWith(`__Host-oa_session=${token};`) && c.includes("Secure"))).toBe(true);
    expect(set.some((c) => c.startsWith("oa_session=;"))).toBe(true);
    // A stale old cookie just signs out.
    expect((await req("/", { headers: { cookie: "oa_session=nope" } })).status).toBe(302);
  });
});
