import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { APP, json, setup } from "./helpers.ts";
import { FIRST_WORKSPACE as W1, Workspaces } from "../src/workspaces.ts";

type Ctx = Awaited<ReturnType<typeof setup>>;
const REDIRECT = "http://localhost:33418/callback";

/** An MCP client's sign-in state, kept in memory, as Claude Code keeps it in the keychain. */
/** Claude Code registers as "Claude Code (<the name you gave the server>)". */
function memoryProvider(name = "Claude Code (artifacts)") {
  const s: { client?: object; tokens?: { access_token: string; refresh_token?: string }; verifier?: string; authUrl?: URL } = {};
  const provider: OAuthClientProvider = {
    redirectUrl: REDIRECT,
    clientMetadata: { client_name: name, redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" },
    clientInformation: () => s.client as never,
    saveClientInformation: (c) => void (s.client = c),
    tokens: () => s.tokens as never,
    saveTokens: (t) => void (s.tokens = t),
    redirectToAuthorization: (u) => void (s.authUrl = u),
    saveCodeVerifier: (v) => void (s.verifier = v),
    codeVerifier: () => s.verifier!,
  };
  return { provider, s };
}

/** What the person does in the browser: open the link, then press Allow (or Cancel). Returns the redirect. */
async function browser(ctx: Ctx, authUrl: URL, cookie: string, decision = "allow", agent?: string, extra: Record<string, string> = {}) {
  const page = await ctx.req(authUrl.pathname + authUrl.search, { headers: { cookie } });
  expect(page.status).toBe(200);
  const html = (await page.text()).replaceAll("<!-- -->", "");
  const fields = Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1]!, m[2]!.replaceAll("&amp;", "&")]));
  const suggested = html.match(/name="agent" [^>]*value="([^"]*)"/)?.[1] ?? html.match(/value="([^"]*)"[^>]*name="agent"/)?.[1];
  const body = new URLSearchParams({ ...fields, agent: agent ?? suggested ?? "", decision, ...extra });
  const res = await ctx.req("/oauth/authorize", { method: "POST", headers: { cookie, origin: APP, "content-type": "application/x-www-form-urlencoded" }, body });
  return { res, html, suggested, location: res.headers.get("location") };
}

function transportFor(ctx: Ctx, provider: OAuthClientProvider) {
  return new StreamableHTTPClientTransport(new URL(`${APP}/mcp`), {
    authProvider: provider,
    fetch: (input, init) => ctx.app.fetch(new Request(input, init)) as Promise<Response>,
  });
}

/** The whole Claude Code flow: connect, get sent to sign in, allow, finish, connect again. */
async function signIn(ctx: Ctx, cookie: string, name?: string, agent?: string, extra: Record<string, string> = {}) {
  const { provider, s } = memoryProvider(name);
  const first = new Client({ name: "claude-code", version: "2.1.0" });
  await expect(first.connect(transportFor(ctx, provider))).rejects.toBeInstanceOf(UnauthorizedError);
  expect(s.authUrl!.origin).toBe(APP);
  const b = await browser(ctx, s.authUrl!, cookie, "allow", agent, extra);
  expect(b.res.status).toBe(302);
  const back = new URL(b.location!);
  expect(back.origin + back.pathname).toBe(REDIRECT);
  const t = transportFor(ctx, provider);
  await t.finishAuth(back.searchParams.get("code")!);
  const client = new Client({ name: "claude-code", version: "2.1.0" });
  await client.connect(transportFor(ctx, provider));
  return { client, s, provider, browser: b };
}

test("Claude Code-style clients sign in through the browser and publish as an agent", async () => {
  const ctx = await setup();
  const cookie = await ctx.session("yuki");
  const { client, browser: b, s } = await signIn(ctx, cookie);
  expect(b.html).toContain("Allow Claude Code to use");
  expect(b.html).toContain("localhost:33418");
  expect(b.suggested).toBe("claude-code-yuki");
  expect(s.tokens!.access_token).toStartWith("oat_");

  const pub = await client.callTool({ name: "publish_artifact", arguments: { title: "Signed in", html: "<h1>hi</h1>" } });
  expect(pub.isError).toBeFalsy();
  const { id } = pub.structuredContent as { id: string };
  const got = await client.callTool({ name: "get_artifact", arguments: { id } });
  expect((got.structuredContent as { versions: { by: string }[] }).versions[0]!.by).toBe("claude-code-yuki");

  // It shows up as an agent made by signing in, with no key to paste.
  const [k] = await ctx.db`select label, prefix, signed_in_from, created_by from api_keys`;
  expect(k).toMatchObject({ label: "claude-code-yuki", prefix: "signed-in", signed_in_from: "Claude Code" });

  // Signing in again from another machine suggests, and reuses, the same agent.
  const again = await signIn(ctx, cookie);
  expect(again.browser.suggested).toBe("claude-code-yuki");
  expect((await ctx.db`select count(*)::int as n from api_keys`)[0].n).toBe(1);
});

test("discovery: /mcp's 401 points at the metadata, which points at the endpoints", async () => {
  const ctx = await setup();
  const res = await ctx.req("/mcp", json({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
  expect(res.status).toBe(401);
  expect(res.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${APP}/.well-known/oauth-protected-resource/mcp"`);
  expect(((await res.json()) as { error: string }).error).toContain("/mcp and pick Authenticate");

  const pr = await (await ctx.req("/.well-known/oauth-protected-resource/mcp")).json();
  expect(pr).toMatchObject({ resource: `${APP}/mcp`, authorization_servers: [APP] });
  const as = (await (await ctx.req("/.well-known/oauth-authorization-server")).json()) as Record<string, unknown>;
  expect(as).toMatchObject({ issuer: APP, registration_endpoint: `${APP}/oauth/register`, code_challenge_methods_supported: ["S256"] });
  // Browser-based clients (like the MCP Inspector) can read it.
  expect((await ctx.req("/.well-known/oauth-authorization-server")).headers.get("access-control-allow-origin")).toBe("*");

  // A key that's wrong, or a header left as "Bearer " because $OA_KEY was empty, gets a reason.
  const bad = await ctx.req("/mcp", json({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "oa_notarealkeynotarealkey"));
  expect(bad.headers.get("www-authenticate")).toContain(`error="invalid_token"`);
  expect(((await bad.json()) as { error: string }).error).toContain("unknown or revoked");
  const empty = await ctx.req("/mcp", { ...json({ jsonrpc: "2.0", id: 1, method: "tools/list" }), headers: { "content-type": "application/json", authorization: "Bearer " } });
  expect(((await empty.json()) as { error: string }).error).toContain("$OA_KEY");

  // Pasted API keys keep working.
  const key = await ctx.apiKey("ci");
  expect((await ctx.req("/mcp", json({ jsonrpc: "2.0", id: 1, method: "tools/list" }, key))).status).toBe(200);
});

test("registration refuses redirect URIs that could leak a code", async () => {
  const ctx = await setup();
  const reg = (redirect_uris: unknown, extra = {}) => ctx.req("/oauth/register", json({ client_name: "x", redirect_uris, ...extra }));
  expect((await reg(["http://evil.example/cb"])).status).toBe(400);
  expect((await reg(["javascript:alert(1)"])).status).toBe(400);
  expect((await reg(["https://ok.example/cb#frag"])).status).toBe(400);
  expect((await reg([])).status).toBe(400);
  expect((await reg(["https://ok.example/cb"], { token_endpoint_auth_method: "client_secret_basic" })).status).toBe(400);
  expect((await reg(["https://ok.example/cb"])).status).toBe(201);
  expect((await reg(["http://127.0.0.1/cb", "com.example.app:/cb", "cursor://anysphere.cursor-retrieval/oauth/callback"])).status).toBe(201);
});

/** Registers a client and gets as far as a code by hand, for the refusal cases. */
async function codeFor(ctx: Ctx, cookie: string, verifier = "v".repeat(50)) {
  const reg = (await (await ctx.req("/oauth/register", json({ client_name: "Claude Code", redirect_uris: [REDIRECT] }))).json()) as { client_id: string };
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "st8", resource: `${APP}/mcp` });
  const b = await browser(ctx, new URL(`${APP}/oauth/authorize?${q}`), cookie);
  const back = new URL(b.location!);
  expect(back.searchParams.get("state")).toBe("st8");
  return { clientId: reg.client_id, code: back.searchParams.get("code")!, verifier, q };
}
const token = (ctx: Ctx, p: Record<string, string>) =>
  ctx.req("/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(p) });

test("tokens need the right PKCE verifier, and codes and refresh tokens work once", async () => {
  const ctx = await setup();
  const cookie = await ctx.session("yuki");
  const c1 = await codeFor(ctx, cookie);
  expect((await token(ctx, { grant_type: "authorization_code", client_id: c1.clientId, code: c1.code, code_verifier: "w".repeat(50), redirect_uri: REDIRECT })).status).toBe(400);
  // The failed try used the code up.
  expect((await token(ctx, { grant_type: "authorization_code", client_id: c1.clientId, code: c1.code, code_verifier: c1.verifier, redirect_uri: REDIRECT })).status).toBe(400);

  const c2 = await codeFor(ctx, cookie);
  const ok = await token(ctx, { grant_type: "authorization_code", client_id: c2.clientId, code: c2.code, code_verifier: c2.verifier, redirect_uri: REDIRECT });
  expect(ok.status).toBe(200);
  expect(ok.headers.get("cache-control")).toBe("no-store");
  const t = (await ok.json()) as { access_token: string; refresh_token: string; expires_in: number };
  expect(t.expires_in).toBe(3600);
  expect((await token(ctx, { grant_type: "authorization_code", client_id: c2.clientId, code: c2.code, code_verifier: c2.verifier })).status).toBe(400);

  const r1 = await token(ctx, { grant_type: "refresh_token", client_id: c2.clientId, refresh_token: t.refresh_token });
  expect(r1.status).toBe(200);
  const t2 = (await r1.json()) as { access_token: string };
  // Rotated: the old refresh and access tokens are gone.
  expect((await token(ctx, { grant_type: "refresh_token", client_id: c2.clientId, refresh_token: t.refresh_token })).status).toBe(400);
  expect((await ctx.req("/mcp", json({ jsonrpc: "2.0", id: 1, method: "tools/list" }, t.access_token))).status).toBe(401);
  expect((await ctx.req("/mcp", json({ jsonrpc: "2.0", id: 1, method: "tools/list" }, t2.access_token))).status).toBe(200);
  // The REST API takes the token too.
  expect((await ctx.req("/api/artifacts", { headers: { authorization: `Bearer ${t2.access_token}` } })).status).toBe(200);

  // Revoking the token (RFC 7009) ends it.
  await ctx.req("/oauth/revoke", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: t2.access_token }) });
  expect((await ctx.req("/mcp", json({ jsonrpc: "2.0", id: 1, method: "tools/list" }, t2.access_token))).status).toBe(401);
});

test("revoking the agent on the API keys page ends its sign-ins", async () => {
  const ctx = await setup();
  const cookie = await ctx.session("yuki");
  const c = await codeFor(ctx, cookie);
  const t = (await (await token(ctx, { grant_type: "authorization_code", client_id: c.clientId, code: c.code, code_verifier: c.verifier })).json()) as { access_token: string; refresh_token: string };
  const [k] = await ctx.db`select id from api_keys`;
  await ctx.auth.revokeKey(W1, Number(k.id), { userId: 0, role: "admin" });
  const res = await ctx.req("/mcp", json({ jsonrpc: "2.0", id: 1, method: "tools/list" }, t.access_token));
  expect(res.status).toBe(401);
  expect(((await res.json()) as { error: string }).error).toContain("Sign in again");
  expect((await token(ctx, { grant_type: "refresh_token", client_id: c.clientId, refresh_token: t.refresh_token })).status).toBe(400);
  // Signing in again suggests a new name; the revoked one can't be used again.
  const { provider, s } = memoryProvider();
  await expect(new Client({ name: "c", version: "1" }).connect(transportFor(ctx, provider))).rejects.toBeInstanceOf(UnauthorizedError);
  expect((await browser(ctx, s.authUrl!, cookie, "deny")).suggested).toBe("claude-code-yuki-2");
  const reuse = await browser(ctx, s.authUrl!, cookie, "allow", "claude-code-yuki");
  expect(reuse.res.status).toBe(400);
  expect(await reuse.res.text()).toContain("was revoked");
});

test("the consent page needs a session, its own form, and a registered redirect", async () => {
  const ctx = await setup();
  const reg = (await (await ctx.req("/oauth/register", json({ client_name: "Claude Code", redirect_uris: [REDIRECT] }))).json()) as { client_id: string };
  const q = (extra: Record<string, string> = {}) =>
    "/oauth/authorize?" + new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: REDIRECT, code_challenge: "a".repeat(43), code_challenge_method: "S256", ...extra });

  // Signed out: off to sign in, and back here after.
  const out = await ctx.req(q());
  expect(out.status).toBe(302);
  expect(out.headers.get("location")).toStartWith("/login?next=%2Foauth%2Fauthorize%3F");

  const cookie = await ctx.session("yuki");
  // A loopback redirect on another port is the same app (RFC 8252).
  expect((await ctx.req(q({ redirect_uri: "http://localhost:50000/callback" }), { headers: { cookie } })).status).toBe(200);
  const page = await ctx.req(q(), { headers: { cookie } });
  expect(page.headers.get("x-frame-options")).toBe("DENY");
  // An unregistered redirect is refused on our own page, never redirected to.
  const evil = await ctx.req(q({ redirect_uri: "https://evil.example/cb" }), { headers: { cookie } });
  expect(evil.status).toBe(400);
  expect(await evil.text()).toContain("didn&#x27;t register");
  // No PKCE: back to the app with an error.
  const noPkce = await ctx.req(q({ code_challenge_method: "plain" }), { headers: { cookie } });
  expect(new URL(noPkce.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");

  // A post without the page's token is refused.
  const forged = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: REDIRECT, code_challenge: "a".repeat(43), code_challenge_method: "S256", decision: "allow", agent: "x" });
  const f = await ctx.req("/oauth/authorize", { method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: forged });
  expect(f.status).toBe(403);
  // From another site, even with a token, the same-origin check stops it.
  const x = await ctx.req("/oauth/authorize", { method: "POST", headers: { cookie, origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded" }, body: forged });
  expect(x.status).toBe(403);

  // Cancel sends the app an access_denied.
  const b = await browser(ctx, new URL(APP + q({ state: "s1" })), cookie, "deny");
  const back = new URL(b.location!);
  expect([back.searchParams.get("error"), back.searchParams.get("state")]).toEqual(["access_denied", "s1"]);
  expect((await ctx.db`select count(*)::int as n from api_keys`)[0].n).toBe(0);
});

test("an agent name someone else has is refused", async () => {
  const ctx = await setup();
  await ctx.auth.createKey(W1, "shared-name", null);
  const cookie = await ctx.session("yuki");
  const { provider, s } = memoryProvider();
  await expect(new Client({ name: "c", version: "1" }).connect(transportFor(ctx, provider))).rejects.toBeInstanceOf(UnauthorizedError);
  const b = await browser(ctx, s.authUrl!, cookie, "allow", "shared-name");
  expect(b.res.status).toBe(400);
  expect(await b.res.text()).toContain("Someone else already has an agent named shared-name");
});

test("an agent signed in through the browser works in the person's workspace, and sees nothing of another", async () => {
  const ctx = await setup();
  const yuki = await ctx.apiKey("yuki-agent");
  const theirs = (await (await ctx.req("/api/artifacts", json({ title: "Workspace one plan", html: "<h1>one</h1>" }, yuki))).json()) as { id: string };
  const cookie = await ctx.session("mallory", { subject: "43" });
  const [m] = await ctx.db`select id::int as id from users where login = 'mallory'`;
  await ctx.db`delete from memberships where user_id = ${m.id}`;
  const w2 = await new Workspaces(ctx.db).create({ name: "Two", slug: "two" }, m.id);

  const { client } = await signIn(ctx, cookie);
  const [agent] = await ctx.db`select workspace_id::int as ws from api_keys where signed_in_from is not null`;
  expect(agent).toEqual({ ws: w2.id });
  const list = await client.callTool({ name: "list_artifacts", arguments: {} });
  expect((list.structuredContent as { artifacts: unknown[] }).artifacts).toEqual([]);
  expect((await client.callTool({ name: "get_artifact", arguments: { id: theirs.id } })).isError).toBe(true);
  const pub = await client.callTool({ name: "publish_artifact", arguments: { title: "Mine", html: "<h1>two</h1>" } });
  const [row] = await ctx.db`select workspace_id::int as ws from artifacts where id = ${(pub.structuredContent as { id: string }).id}`;
  expect(row).toEqual({ ws: w2.id });
  await client.close();
});

test("with many workspaces, the person picks the agent's workspace on the consent page, and the agent reaches nothing of the other", async () => {
  const ctx = await setup({ WORKSPACES: "many" });
  const cookie = await ctx.session("yuki");
  const yuki = await ctx.auth.upsertUser({ provider: "github", subject: "42", login: "yuki", name: "Yuki", avatar_url: null });
  const workspaces = new Workspaces(ctx.db);
  const alpha = (await workspaces.create({ name: "Alpha" }, yuki.id)).id;
  const beta = (await workspaces.create({ name: "Beta" }, yuki.id)).id;
  const publish = async (ws: typeof alpha, title: string) =>
    ((await (await ctx.req("/api/artifacts", json({ title, html: "<h1>x</h1>" }, (await ctx.auth.createKey(ws, `pub-${title}`, yuki.id)).key))).json()) as { id: string }).id;
  const alphaPage = await publish(alpha, "alpha-page");
  await publish(beta, "beta-page");

  const { client, browser: b } = await signIn(ctx, cookie, undefined, undefined, { workspace: String(beta) });
  expect(b.html).toMatch(/<option value="\d+"[^>]*>Alpha<\/option>/);
  expect(b.html).toMatch(/<option value="\d+"[^>]*>Beta<\/option>/);
  const list = await client.callTool({ name: "list_artifacts", arguments: {} });
  expect((list.structuredContent as { artifacts: { title: string }[] }).artifacts.map((a) => a.title)).toEqual(["beta-page"]);
  expect((await client.callTool({ name: "get_artifact", arguments: { id: alphaPage } })).isError).toBe(true);

  // A workspace the person isn't in can't be picked, whatever the form says.
  const other = await ctx.auth.upsertUser({ provider: "github", subject: "77", login: "other", name: "Other", avatar_url: null });
  const theirs = (await workspaces.create({ name: "Theirs" }, other.id)).id;
  const { provider, s } = memoryProvider("Claude Code (second)");
  await expect(new Client({ name: "c", version: "1" }).connect(transportFor(ctx, provider))).rejects.toBeInstanceOf(UnauthorizedError);
  const refused = await browser(ctx, s.authUrl!, cookie, "allow", "sneaky-agent", { workspace: String(theirs) });
  expect(refused.res.status).toBe(403);
  expect(await ctx.db`select label from api_keys where workspace_id = ${theirs}`).toEqual([]);
});
