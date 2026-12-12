// MCP sign-in. The app is its own OAuth 2.1 authorization server for /mcp, so MCP clients that speak MCP
// authorization (Claude Code, Claude Desktop, the MCP Inspector, …) connect with only the URL:
//
//   1. /mcp answers 401 with a WWW-Authenticate header that points at the protected resource metadata (RFC 9728).
//   2. The client reads the authorization server metadata (RFC 8414) and registers itself (RFC 7591).
//   3. The person signs in as usual and allows the app on /oauth/authorize. That picks or creates an agent.
//   4. The client swaps the one-time code for tokens at /oauth/token, proving PKCE (S256).
//
// Each sign-in acts as an agent: a row in api_keys, so attribution, the Agents page and revoking work the same
// as for pasted keys. Tokens are stored only as hashes.

import type { User, ApiKey } from "./auth.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { createHash } from "node:crypto";
import { randomString, sha256 } from "./crypto.ts";
import { asWorkspace, type WorkspaceId } from "./workspaces.ts";

const ACCESS_SECONDS = 3600;
const REFRESH_DAYS = 30;
/** Long enough to paste the redirect back by hand on a machine with no browser. */
const CODE_SECONDS = 300;

export type OAuthError = { error: string; error_description: string };
const err = (error: string, error_description: string): OAuthError => ({ error, error_description });

export type Client = { id: string; name: string; redirect_uris: string[] };

/** A checked request to /oauth/authorize: what the consent page shows and posts back. */
export type AuthorizeRequest = {
  client: Client;
  redirectUri: string;
  challenge: string;
  state: string | null;
  resource: string | null;
  scope: string | null;
};

/**
 * What /oauth/authorize can do with a request: show consent, refuse on our own page (when the redirect URI can't
 * be trusted, the error can't be sent back to the app), or refuse by redirecting back to the app.
 */
export type Checked = { ok: AuthorizeRequest } | { page: string } | { redirect: string };

const isLoopback = (u: URL) => u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);

/** https anywhere, http only to this machine (RFC 8252), or an app's own scheme like cursor://. No fragments. */
function redirectAllowed(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === "https:" || isLoopback(u)) return true;
  // Native apps: a reverse-domain scheme like com.example.app: (RFC 8252 §7.1), or an editor's own scheme.
  return /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+:$/.test(u.protocol) || ["cursor:", "vscode:", "vscode-insiders:", "windsurf:", "zed:", "claude:"].includes(u.protocol);
}

/** Loopback redirects match on everything but the port, which the app picks each time (RFC 8252 §7.3). */
function sameRedirect(registered: string, asked: string): boolean {
  if (registered === asked) return true;
  try {
    const a = new URL(registered);
    const b = new URL(asked);
    return isLoopback(a) && isLoopback(b) && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
  } catch {
    return false;
  }
}

/** An agent name in the same shape as API key labels. */
export const agentLabel = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

/**
 * The app's name for people. Claude Code registers as "Claude Code (<server name>)"; the part in brackets is our own
 * name for ourselves, so it's dropped.
 */
export const appName = (clientName: string) => clientName.replace(/\s*\([^)]*\)\s*$/, "").trim() || clientName;

export class OAuth {
  constructor(
    private db: Db,
    private cfg: Config,
  ) {}

  /** The MCP endpoint is the protected resource. */
  get resource() {
    return `${this.cfg.appUrl}/mcp`;
  }
  get resourceMetadataUrl() {
    return `${this.cfg.appUrl}/.well-known/oauth-protected-resource/mcp`;
  }

  /** RFC 9728. */
  resourceMetadata() {
    return {
      resource: this.resource,
      authorization_servers: [this.cfg.appUrl],
      bearer_methods_supported: ["header"],
      resource_name: this.cfg.siteName,
    };
  }

  /** RFC 8414. */
  serverMetadata() {
    const app = this.cfg.appUrl;
    return {
      issuer: app,
      authorization_endpoint: `${app}/oauth/authorize`,
      token_endpoint: `${app}/oauth/token`,
      registration_endpoint: `${app}/oauth/register`,
      revocation_endpoint: `${app}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      // Redirects back to the app carry iss, so clients can tell which server answered (RFC 9207).
      authorization_response_iss_parameter_supported: true,
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      service_documentation: `${app}/settings/keys`,
    };
  }

  // ---- registration (RFC 7591) ----

  async register(body: unknown): Promise<{ status: 201; json: object } | { status: 400; json: OAuthError }> {
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    const uris = b.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((u) => typeof u === "string" && u.length <= 2000))
      return { status: 400, json: err("invalid_redirect_uri", "Send redirect_uris: a list of one to ten URLs.") };
    const bad = (uris as string[]).find((u) => !redirectAllowed(u));
    if (bad) return { status: 400, json: err("invalid_redirect_uri", `${bad} can't be a redirect URI: use https, or http to localhost.`) };
    const method = b.token_endpoint_auth_method ?? "none";
    if (method !== "none") return { status: 400, json: err("invalid_client_metadata", "Only public clients are supported: token_endpoint_auth_method must be none.") };
    for (const g of Array.isArray(b.grant_types) ? b.grant_types : [])
      if (g !== "authorization_code" && g !== "refresh_token") return { status: 400, json: err("invalid_client_metadata", `The grant type ${String(g)} isn't supported.`) };

    const raw = typeof b.client_name === "string" ? b.client_name.replace(/[\u0000-\u001f\u007f]/g, "").trim() : "";
    const name = raw.slice(0, 80) || "An MCP app";
    const id = "oac_" + randomString(24);
    await this.db`insert into oauth_clients (id, name, redirect_uris) values (${id}, ${name}, ${uris as string[]})`;
    return {
      status: 201,
      json: {
        client_id: id,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: name,
        redirect_uris: uris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
    };
  }

  private async client(id: string | null | undefined): Promise<Client | null> {
    if (!id || id.length > 100) return null;
    const [c] = await this.db`select id, name, redirect_uris from oauth_clients where id = ${id}`;
    return (c as Client) ?? null;
  }

  private resourceOk(r: string | null): boolean {
    if (!r) return true;
    const strip = (s: string) => s.replace(/\/+$/, "");
    return strip(r) === strip(this.resource) || strip(r) === strip(this.cfg.appUrl);
  }

  // ---- authorization ----

  /** Checks a request to /oauth/authorize (query on GET, form on POST). */
  async check(p: Record<string, string | undefined>): Promise<Checked> {
    const client = await this.client(p.client_id);
    if (!client) return { page: "This sign-in link doesn't come from an app that registered here. Start again from your app, for example with /mcp in Claude Code." };
    let redirectUri = p.redirect_uri;
    if (!redirectUri) {
      if (client.redirect_uris.length !== 1) return { page: "The sign-in link is missing its redirect URI. Start again from your app." };
      redirectUri = client.redirect_uris[0]!;
    }
    if (!client.redirect_uris.some((r) => sameRedirect(r, redirectUri!)))
      return { page: `${client.name} asked to send you to an address it didn't register, so this sign-in was stopped. Start again from your app.` };

    const back = (error: string, description: string) => {
      const u = new URL(redirectUri!);
      u.searchParams.set("error", error);
      u.searchParams.set("error_description", description);
      if (p.state) u.searchParams.set("state", p.state);
      u.searchParams.set("iss", this.cfg.appUrl);
      return { redirect: u.toString() };
    };
    if (p.response_type !== "code") return back("unsupported_response_type", "Only response_type=code is supported.");
    if (!p.code_challenge || p.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(p.code_challenge))
      return back("invalid_request", "PKCE is required: send a code_challenge with code_challenge_method=S256.");
    if (!this.resourceOk(p.resource ?? null)) return back("invalid_target", `This server only grants access to ${this.resource}.`);
    return {
      ok: { client, redirectUri, challenge: p.code_challenge, state: p.state ?? null, resource: p.resource ?? null, scope: p.scope ?? null },
    };
  }

  /** The agent name the consent page suggests: one this person already signed in as from this app, or a free one. */
  async suggestAgent(ws: WorkspaceId, user: User, client: Client): Promise<string> {
    const [prev] = await this.db`
      select label from api_keys
      where workspace_id = ${ws} and created_by = ${user.id} and revoked_at is null and signed_in_from = ${appName(client.name)}
      order by last_used_at desc nulls last limit 1`;
    if (prev) return prev.label;
    const base = agentLabel(`${appName(client.name)}-${user.login}`) || agentLabel(`agent-${user.login}`);
    for (let i = 1; ; i++) {
      const label = i === 1 ? base : `${base}-${i}`;
      // any-workspace: agent names are unique across the server until many workspaces arrive, so a free name is free everywhere.
      const [k] = await this.db`select workspace_id, created_by, revoked_at from api_keys where label = ${label}`;
      if (!k || (k.revoked_at === null && Number(k.created_by) === Number(user.id) && asWorkspace(k.workspace_id) === ws)) return label;
    }
  }

  /**
   * The person allowed the app. Acts as the agent named `name`: theirs if they already have one by that name,
   * otherwise a new one. Returns where to send the browser, with a one-time code.
   */
  async approve(ws: WorkspaceId, user: User, req: AuthorizeRequest, name: string): Promise<{ redirect: string } | { error: string }> {
    const label = agentLabel(name);
    if (!label) return { error: "Give the agent a name, like claude-code-yuki." };
    // any-workspace: names are unique across the server for now; an agent of another workspace is never reused.
    const [k] = await this.db`select id, workspace_id, created_by, revoked_at from api_keys where label = ${label}`;
    let keyId: number;
    if (k) {
      if (k.revoked_at !== null) return { error: `The agent ${label} was revoked. Pick another name.` };
      if (Number(k.created_by) !== Number(user.id) || asWorkspace(k.workspace_id) !== ws) return { error: `Someone else already has an agent named ${label}. Pick another name.` };
      keyId = Number(k.id);
    } else {
      try {
        // No key to paste: the hash is of a value nobody ever sees, so only sign-in tokens can act as this agent.
        const [row] = await this.db`
          insert into api_keys (workspace_id, label, key_hash, prefix, created_by, signed_in_from)
          values (${ws}, ${label}, ${sha256(randomString(48))}, ${"signed-in"}, ${user.id}, ${appName(req.client.name)})
          returning id`;
        keyId = Number(row.id);
      } catch (e) {
        if (String((e as Error).message).includes("unique")) return { error: `An agent named ${label} already exists. Pick another name.` };
        throw e;
      }
    }
    const code = randomString(43);
    await this.db`delete from oauth_codes where expires_at < now()`;
    await this.db`
      insert into oauth_codes (code_hash, client_id, key_id, redirect_uri, challenge, expires_at)
      values (${sha256(code)}, ${req.client.id}, ${keyId}, ${req.redirectUri}, ${req.challenge}, ${new Date(Date.now() + CODE_SECONDS * 1000)})`;
    const u = new URL(req.redirectUri);
    u.searchParams.set("code", code);
    if (req.state) u.searchParams.set("state", req.state);
    u.searchParams.set("iss", this.cfg.appUrl);
    return { redirect: u.toString() };
  }

  deny(req: AuthorizeRequest): string {
    const u = new URL(req.redirectUri);
    u.searchParams.set("error", "access_denied");
    u.searchParams.set("error_description", "The person didn't allow this app.");
    if (req.state) u.searchParams.set("state", req.state);
    u.searchParams.set("iss", this.cfg.appUrl);
    return u.toString();
  }

  // ---- tokens ----

  async token(p: Record<string, string | undefined>): Promise<{ status: number; json: object }> {
    const bad = (status: number, error: string, d: string) => ({ status, json: err(error, d) });
    const client = await this.client(p.client_id);
    if (!client) return bad(401, "invalid_client", "Unknown client_id. Register again.");

    if (p.grant_type === "authorization_code") {
      if (!p.code || !p.code_verifier) return bad(400, "invalid_request", "Send code and code_verifier.");
      const [c] = await this.db`delete from oauth_codes where code_hash = ${sha256(p.code)} returning client_id, key_id, redirect_uri, challenge, expires_at`;
      if (!c || c.client_id !== client.id || new Date(c.expires_at).getTime() < Date.now()) return bad(400, "invalid_grant", "This code is unknown, used or expired. Sign in again.");
      if (p.redirect_uri && p.redirect_uri !== c.redirect_uri) return bad(400, "invalid_grant", "redirect_uri doesn't match the one used to sign in.");
      if (createHash("sha256").update(p.code_verifier).digest("base64url") !== c.challenge) return bad(400, "invalid_grant", "code_verifier doesn't match the code_challenge.");
      if (!this.resourceOk(p.resource ?? null)) return bad(400, "invalid_target", `This server only grants access to ${this.resource}.`);
      if (!(await this.agentActive(Number(c.key_id)))) return bad(400, "invalid_grant", "The agent for this sign-in was revoked.");
      return { status: 200, json: await this.issue(client.id, Number(c.key_id)) };
    }

    if (p.grant_type === "refresh_token") {
      if (!p.refresh_token) return bad(400, "invalid_request", "Send refresh_token.");
      // Rotation: the old refresh token stops working as soon as it's used.
      const [t] = await this.db`
        delete from oauth_tokens where refresh_hash = ${sha256(p.refresh_token)} and client_id = ${client.id}
        returning key_id, refresh_expires_at`;
      if (!t || new Date(t.refresh_expires_at).getTime() < Date.now()) return bad(400, "invalid_grant", "This refresh token is unknown, used or expired. Sign in again.");
      if (!(await this.agentActive(Number(t.key_id)))) return bad(400, "invalid_grant", "The agent for this sign-in was revoked. Sign in again.");
      return { status: 200, json: await this.issue(client.id, Number(t.key_id)) };
    }

    return bad(400, "unsupported_grant_type", "Use authorization_code or refresh_token.");
  }

  private async agentActive(keyId: number) {
    // any-workspace: the key a code or token was issued to; it keeps its own workspace.
    const [k] = await this.db`select 1 from api_keys where id = ${keyId} and revoked_at is null`;
    return !!k;
  }

  private async issue(clientId: string, keyId: number) {
    const access = "oat_" + randomString(43);
    const refresh = "oar_" + randomString(43);
    await this.db`
      insert into oauth_tokens (client_id, key_id, access_hash, access_expires_at, refresh_hash, refresh_expires_at)
      values (${clientId}, ${keyId}, ${sha256(access)}, ${new Date(Date.now() + ACCESS_SECONDS * 1000)},
              ${sha256(refresh)}, ${new Date(Date.now() + REFRESH_DAYS * 86400_000)})`;
    await this.db`delete from oauth_tokens where refresh_expires_at < now()`;
    return { access_token: access, token_type: "Bearer", expires_in: ACCESS_SECONDS, refresh_token: refresh };
  }

  /** RFC 7009: forget a token. Always succeeds, so it tells nothing about which tokens exist. */
  async revoke(p: Record<string, string | undefined>): Promise<void> {
    if (!p.token) return;
    const h = sha256(p.token);
    await this.db`delete from oauth_tokens where access_hash = ${h} or refresh_hash = ${h}`;
  }

  /** The agent an access token acts as, if it's current and the agent isn't revoked. */
  async keyFromToken(token: string): Promise<ApiKey | null> {
    // any-workspace: finds the agent by its token's secret; the agent says which workspace the request is in.
    const [k] = await this.db`
      update api_keys k set last_used_at = now()
      from oauth_tokens t
      where t.access_hash = ${sha256(token)} and t.access_expires_at > now() and t.key_id = k.id and k.revoked_at is null
      returning k.id, k.label, k.workspace_id`;
    return k ? { id: Number(k.id), label: k.label, ws: asWorkspace(k.workspace_id) } : null;
  }
}
