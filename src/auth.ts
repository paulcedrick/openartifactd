import type { Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { createHash } from "node:crypto";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { newApiKey, randomString, sha256 } from "./crypto.ts";
import { OAuth } from "./oauth.ts";
import { isLimitError, Seam } from "./extension.ts";
import { asWorkspace, canManage, effectiveRole, FIRST_WORKSPACE, Workspaces, type WorkspaceId, type WorkspaceRole } from "./workspaces.ts";

export type User = {
  id: number;
  login: string;
  name: string | null;
  avatar_url: string | null;
  /** A server admin: may update the server and run the setup check (role admin, ADMIN_USERS, or the first person). */
  admin: boolean;
  /**
   * May open the Server area, which shows every workspace and person on the server: the people ADMIN_USERS names,
   * or, without ADMIN_USERS, every server admin. So on a server that sets ADMIN_USERS, being made an admin of the
   * first workspace doesn't open it.
   */
  superadmin: boolean;
};
export type UserRow = Omit<User, "admin"> & { provider: string; email: string | null; role: string };
/** An agent: a pasted key or a sign-in, always inside one workspace. */
export type ApiKey = { id: number; label: string; ws: WorkspaceId };
export type ProviderId = "github" | "oidc";
/** Who someone is at their sign-in provider. */
export type Identity = {
  provider: ProviderId | "dev" | "local";
  subject: string;
  login: string;
  name: string | null;
  email?: string | null;
  avatar_url: string | null;
};

/**
 * Over https the cookies carry the __Host- prefix: the browser then only accepts them from the app's own host, so a
 * page or site on a sibling subdomain can't plant its own session or sign-in state for the app.
 */
const LEGACY_SESSION_COOKIE = "oa_session";
export const sessionCookie = (cfg: Config) => (secure(cfg) ? "__Host-oa_session" : LEGACY_SESSION_COOKIE);
const stateCookie = (cfg: Config) => (secure(cfg) ? "__Host-oa_oauth_state" : "oa_oauth_state");
/** Sessions are short so that removing someone at the provider ends their access within a week. */
const SESSION_DAYS = 7;

/** Why someone removed from every workspace can't sign in. */
export const REMOVED = "An admin removed you from this server. Ask them to add you back.";

const secure = (cfg: Config) => cfg.appUrl.startsWith("https://");

type SignIn = { user: User; next: string } | { error: string };
/** Who signed in at a provider, and why the server's own settings refuse them (null: they may sign in). */
type Checked = { identity: Identity; refused: string | null; emailVerified: boolean };

type OidcMeta = {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  token_endpoint_auth_methods_supported?: string[];
};

export class Auth {
  private oidcMeta?: Promise<OidcMeta>;

  private firstUserId?: number;

  /** MCP sign-in: the app's own OAuth server, for MCP clients such as Claude Code. */
  readonly oauth: OAuth;
  readonly workspaces: Workspaces;

  constructor(
    private db: Db,
    private cfg: Config,
    /** The deployment's extension (src/extension.ts); without one, nothing changes. */
    readonly seam: Seam = new Seam(),
  ) {
    this.oauth = new OAuth(db, cfg);
    this.workspaces = new Workspaces(db, seam);
  }

  /**
   * Admins are people with the admin role (the account made at first-run setup, people invited as admins), and
   * people ADMIN_USERS names: a login on any provider, a `github:`, `oidc:` or `local:` login on that provider only,
   * or an email. Without ADMIN_USERS the first person who ever signed in is an admin too, as before local accounts.
   * Server admins are also admins of the first workspace.
   */
  async withAdmin(row: UserRow): Promise<User> {
    const { provider, email, role, ...user } = row;
    // Ids are bigints, which the driver returns as strings: compare them as the numbers the type says they are.
    const by = await this.adminBy(row);
    return { ...user, id: Number(user.id), admin: by !== null, superadmin: this.cfg.adminUsers.length ? this.listed(row) : by !== null };
  }

  /** Why someone is a server admin: their role, ADMIN_USERS, or being the first person; null if they aren't one. */
  async adminBy(row: UserRow): Promise<"role" | "list" | "first" | null> {
    if (row.role === "admin") return "role";
    if (this.cfg.adminUsers.length) return this.listed(row) ? "list" : null;
    if (this.firstUserId === undefined) {
      // any-workspace: server admins are a server-level role (updates, the setup check).
      const [first] = await this.db`select id::int as id from users order by id limit 1`;
      this.firstUserId = first?.id;
    }
    return this.firstUserId === Number(row.id) ? "first" : null;
  }

  /** Whether ADMIN_USERS names this person. */
  private listed(row: UserRow): boolean {
    const login = row.login.toLowerCase();
    const email = row.email?.toLowerCase();
    return this.cfg.adminUsers.some((e) => e === login || e === `${row.provider}:${login}` || (e.includes("@") && !!email && e === email));
  }

  /** The sign-in buttons to show, in order. */
  providers(): { id: ProviderId; label: string }[] {
    const out: { id: ProviderId; label: string }[] = [];
    if (this.cfg.github) out.push({ id: "github", label: "Sign in with GitHub" });
    if (this.cfg.oidc) out.push({ id: "oidc", label: `Sign in with ${this.cfg.oidc.name}` });
    return out;
  }

  // ---- sessions ----

  async createSession(c: Context, userId: number): Promise<void> {
    const token = randomString(43);
    const expires = new Date(Date.now() + SESSION_DAYS * 86400_000);
    await this.db`insert into sessions (id, user_id, expires_at) values (${sha256(token)}, ${userId}, ${expires})`;
    this.setSessionCookie(c, token, expires);
  }

  private setSessionCookie(c: Context, token: string, expires: Date) {
    setCookie(c, sessionCookie(this.cfg), token, { httpOnly: true, secure: secure(this.cfg), sameSite: "Lax", path: "/", expires });
  }

  /**
   * The signed-in person, the workspace they're working in and their role there. Null without a session. With many
   * workspaces, someone who belongs to none has a session with no workspace: they can make one. On a one-workspace
   * server, someone removed from it is signed out at their next request.
   */
  async sessionFromRequest(c: Context): Promise<{ user: User; ws: WorkspaceId | null; role: WorkspaceRole | null } | null> {
    const name = sessionCookie(this.cfg);
    let token = getCookie(c, name);
    // Sessions from before 0.7.0 used the plain name over https too. Move them to the new cookie, once, so nobody
    // has to sign in again. Only when there's no new cookie, so a planted old-style cookie never replaces it.
    const legacy = !token && name !== LEGACY_SESSION_COOKIE ? getCookie(c, LEGACY_SESSION_COOKIE) : undefined;
    token ??= legacy;
    if (!token) return null;
    const [u] = await this.db`
      select u.id, u.login, u.name, u.avatar_url, u.provider, u.email, u.role, s.expires_at, s.active_workspace_id from sessions s join users u on u.id = s.user_id
      where s.id = ${sha256(token)} and s.expires_at > now()`;
    if (legacy) {
      deleteCookie(c, LEGACY_SESSION_COOKIE, { path: "/" });
      if (u) this.setSessionCookie(c, legacy, new Date(u.expires_at));
    }
    if (!u) return null;
    const { expires_at: _, active_workspace_id: active, ...user } = u;
    const many = this.cfg.workspaces === "many";
    const m = await this.workspaces.forPerson(Number(u.id), active === null ? null : Number(active), !many);
    if (!m && !many) return null;
    const me = await this.withAdmin(user as UserRow);
    return { user: me, ws: m?.ws ?? null, role: m ? effectiveRole(m.ws, m.role, me.admin) : null };
  }

  /**
   * Makes `ws` the workspace of the session whose cookie is `token`, if the session's person belongs to it. False
   * otherwise. `cookie` reads a cookie by name, so both the app and the screens can call it.
   */
  async switchWorkspace(cookie: (name: string) => string | undefined, ws: WorkspaceId): Promise<boolean> {
    const token = cookie(sessionCookie(this.cfg)) ?? cookie(LEGACY_SESSION_COOKIE);
    if (!token) return false;
    const done = await this.db.in(ws)`
      update sessions s set active_workspace_id = ${ws}
      from memberships m
      where s.id = ${sha256(token)} and m.user_id = s.user_id and m.workspace_id = ${ws} and m.removed_at is null
      returning s.id`;
    return done.length > 0;
  }

  async logout(c: Context): Promise<void> {
    const token = getCookie(c, sessionCookie(this.cfg)) ?? getCookie(c, LEGACY_SESSION_COOKIE);
    if (token) await this.db`delete from sessions where id = ${sha256(token)}`;
    deleteCookie(c, sessionCookie(this.cfg), { path: "/", secure: secure(this.cfg) });
    deleteCookie(c, LEGACY_SESSION_COOKIE, { path: "/" });
  }

  /**
   * Makes or updates the account for someone who signed in. On a one-workspace server they join the first workspace,
   * if the extension's limits allow another member (a LimitError otherwise, before anything is written).
   */
  async upsertUser(me: Identity): Promise<User> {
    const one = this.cfg.workspaces === "one";
    if (one) {
      // any-workspace: whether this person already belongs to a workspace, before joining the first.
      const [known] = await this.db.any`
        select exists (select 1 from memberships m where m.user_id = u.id) as member from users u where u.provider = ${me.provider} and u.subject = ${me.subject}`;
      if (!known?.member) await this.seam.check(FIRST_WORKSPACE, { kind: "member.add" });
    }
    const [u] = await this.db`
      insert into users (provider, subject, login, name, email, avatar_url)
      values (${me.provider}, ${me.subject}, ${me.login}, ${me.name}, ${me.email ?? null}, ${me.avatar_url})
      on conflict (provider, subject) do update set login = excluded.login, name = excluded.name,
        email = excluded.email, avatar_url = excluded.avatar_url, last_login_at = now()
      returning id, login, name, avatar_url, provider, email, role, (xmax = 0) as inserted`;
    const { inserted, ...row } = u;
    if (inserted) this.seam.emit({ type: "account.created", userId: Number(u.id), email: me.email ?? null, provider: me.provider });
    // On a one-workspace server everyone who may sign in belongs to the first workspace; someone already in a
    // workspace stays where they are. With many, people join workspaces by invite or make their own.
    if (one) {
      // any-workspace: joins the first workspace only if the person belongs to none.
      const joined = await this.db.any`insert into memberships (workspace_id, user_id)
                    select ${FIRST_WORKSPACE}, ${u.id} where not exists (select 1 from memberships where user_id = ${u.id}) returning user_id`;
      if (joined.length) this.seam.emit({ type: "member.added", ws: FIRST_WORKSPACE, userId: Number(u.id), role: "member" });
    }
    return this.withAdmin(row as UserRow);
  }

  /**
   * Someone the sign-in settings refused: with an extension's sign-up rule, an existing account comes in, and a new
   * one if the rule allows it. Null: let them in; a string: why not.
   */
  private async signUpRule(who: Identity, emailVerified: boolean, refused: string): Promise<string | null> {
    if (!this.seam.ext.signup) return refused;
    // any-workspace: whether this sign-in already has an account on the server.
    const [known] = await this.db`select 1 from users where provider = ${who.provider} and subject = ${who.subject}`;
    if (known) return null;
    const d = (await this.seam.mayCreateAccount({ provider: who.provider, login: who.login, name: who.name, email: who.email ?? null, emailVerified }))!;
    return d.ok ? null : d.reason;
  }

  // ---- API keys ----

  async keyFromRequest(c: Context): Promise<ApiKey | null> {
    const h = c.req.header("authorization") ?? "";
    const m = h.match(/^Bearer\s+([A-Za-z0-9_]{20,200})$/);
    if (!m) return null;
    // Access tokens from MCP sign-in act as the agent that signed in.
    if (m[1]!.startsWith("oat_")) return this.oauth.keyFromToken(m[1]!);
    // any-workspace: finds the key by its secret; the key then says which workspace the request is in.
    const [k] = await this.db.any`
      update api_keys set last_used_at = now()
      where key_hash = ${sha256(m[1]!)} and revoked_at is null
      returning id, label, workspace_id`;
    return k ? { id: Number(k.id), label: k.label, ws: asWorkspace(k.workspace_id) } : null;
  }

  async createKey(ws: WorkspaceId, label: string, userId: number | null): Promise<{ key: string; label: string }> {
    const clean = label.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
    if (!clean) throw new Error("Give the key a name, like claude-code-yuki.");
    const key = newApiKey();
    try {
      await this.db.in(ws)`insert into api_keys (workspace_id, label, key_hash, prefix, created_by)
                    values (${ws}, ${clean}, ${sha256(key)}, ${key.slice(0, 10)}, ${userId})`;
    } catch (e) {
      if (String((e as Error).message).includes("unique")) throw new Error(`A key named ${clean} already exists.`);
      throw e;
    }
    return { key, label: clean };
  }

  listKeys(ws: WorkspaceId) {
    return this.db.in(ws)`
      select k.id, k.label, k.prefix, k.created_at, k.last_used_at, k.revoked_at, u.login as created_by, k.created_by::int as created_by_id, k.signed_in_from
      from api_keys k left join users u on u.id = k.created_by where k.workspace_id = ${ws} order by k.revoked_at nulls first, k.label`;
  }

  /**
   * Revokes a key of this workspace, if `by` may: the workspace's admins may revoke any key, others only keys they
   * made. False when it wasn't revoked: another workspace's key, someone else's, or already revoked.
   */
  async revokeKey(ws: WorkspaceId, id: number, by: { userId: number; role: WorkspaceRole }): Promise<boolean> {
    const anyKey = canManage(by.role);
    const revoked = await this.db.in(ws)`
      update api_keys set revoked_at = now()
      where id = ${id} and workspace_id = ${ws} and revoked_at is null and (${anyKey} or created_by = ${by.userId}) returning id`;
    if (!revoked.length) return false;
    // Its sign-ins end too. (Lookups check revoked_at as well; this just tidies up.)
    // any-workspace: the key was found in this workspace just above.
    await this.db`delete from oauth_tokens where key_id = ${id}`;
    return true;
  }

  // ---- OAuth round trip, shared by both providers ----

  private redirectUri = (p: ProviderId) => `${this.cfg.appUrl}/auth/${p}/callback`;

  private saveState(c: Context, p: ProviderId, next: string, verifier = ""): string {
    const state = randomString(24);
    setCookie(c, stateCookie(this.cfg), [p, state, verifier, safeNext(next)].join("|"), {
      httpOnly: true,
      secure: secure(this.cfg),
      sameSite: "Lax",
      // __Host- cookies must be path=/
      path: "/",
      maxAge: 600,
    });
    return state;
  }

  /** Checks the state cookie against the callback. Returns the code, PKCE verifier and where to go after. */
  private takeState(c: Context, p: ProviderId): { code: string; verifier: string; next: string } | null {
    const [provider, state, verifier, ...rest] = (getCookie(c, stateCookie(this.cfg)) ?? "").split("|");
    deleteCookie(c, stateCookie(this.cfg), { path: "/", secure: secure(this.cfg) });
    const code = c.req.query("code");
    if (provider !== p || !state || state !== c.req.query("state") || !code) return null;
    return { code, verifier: verifier ?? "", next: safeNext(rest.join("|")) };
  }

  async start(c: Context, p: ProviderId, next: string): Promise<Response> {
    if (p === "github" && this.cfg.github) {
      const gh = this.cfg.github;
      const u = new URL("/login/oauth/authorize", gh.oauthBase);
      u.searchParams.set("client_id", gh.clientId);
      u.searchParams.set("redirect_uri", this.redirectUri("github"));
      // read:org lets us confirm org membership even when it's private.
      // user:email: the verified address, so someone with an email account here signs in to that same account.
      u.searchParams.set("scope", gh.orgs.length ? "read:org user:email" : "user:email");
      u.searchParams.set("state", this.saveState(c, "github", next));
      u.searchParams.set("allow_signup", "false");
      return c.redirect(u.toString());
    }
    if (p === "oidc" && this.cfg.oidc) {
      const o = this.cfg.oidc;
      const meta = await this.discover();
      const verifier = randomString(64);
      const u = new URL(meta.authorization_endpoint);
      u.searchParams.set("response_type", "code");
      u.searchParams.set("client_id", o.clientId);
      u.searchParams.set("redirect_uri", this.redirectUri("oidc"));
      u.searchParams.set("scope", o.scopes);
      u.searchParams.set("state", this.saveState(c, "oidc", next, verifier));
      u.searchParams.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
      u.searchParams.set("code_challenge_method", "S256");
      return c.redirect(u.toString());
    }
    return c.text("Not found", 404);
  }

  /** Returns the signed-in user, or a reason the sign-in was refused. */
  async callback(c: Context, p: ProviderId): Promise<SignIn> {
    const st = this.takeState(c, p);
    if (!st) return { error: "The sign-in link expired. Try again." };
    const got = p === "github" ? await this.githubIdentity(st.code) : await this.oidcIdentity(st.code, st.verifier);
    if ("error" in got) return got;
    // The provider vouches for the address, and an email account here has it: that account is this person's.
    const same = await this.emailAccount(got);
    if (same) {
      if (this.cfg.workspaces === "one" && (await this.workspaces.removedEverywhere(same.id))) return { error: REMOVED };
      await this.createSession(c, same.id);
      return { user: same, next: st.next };
    }
    if (got.refused) {
      const why = await this.signUpRule(got.identity, got.emailVerified, got.refused);
      if (why) return { error: why };
    }
    let user: User;
    try {
      user = await this.upsertUser(got.identity);
    } catch (e) {
      if (isLimitError(e)) return { error: e.message };
      throw e;
    }
    if (this.cfg.workspaces === "one" && (await this.workspaces.removedEverywhere(user.id))) return { error: REMOVED };
    await this.createSession(c, user.id);
    return { user, next: st.next };
  }

  /**
   * The email account (provider local) for a GitHub or OIDC sign-in whose provider verified the address, when that
   * sign-in has no account of its own yet. One person, one account, whichever way they sign in.
   */
  private async emailAccount(got: Checked): Promise<User | null> {
    const email = got.identity.email?.trim().toLowerCase();
    if (!got.emailVerified || !email) return null;
    // any-workspace: accounts are global.
    const [own] = await this.db`select 1 from users where provider = ${got.identity.provider} and subject = ${got.identity.subject}`;
    if (own) return null;
    // any-workspace: accounts are global.
    const [u] = await this.db`
      update users set last_login_at = now(), avatar_url = coalesce(avatar_url, ${got.identity.avatar_url}), name = coalesce(name, ${got.identity.name})
      where provider = 'local' and subject = ${email}
      returning id, login, name, avatar_url, provider, email, role`;
    return u ? this.withAdmin(u as UserRow) : null;
  }

  // ---- GitHub ----

  /** Who signed in at the provider, and why the server's settings refuse them (null: they may sign in). */
  private async githubIdentity(code: string): Promise<Checked | { error: string }> {
    const gh = this.cfg.github;
    if (!gh) return { error: "GitHub sign-in isn't set up here." };
    const tokenRes = await fetch(new URL("/login/oauth/access_token", gh.oauthBase), {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ client_id: gh.clientId, client_secret: gh.clientSecret, code, redirect_uri: this.redirectUri("github") }),
    });
    const tok = (await tokenRes.json().catch(() => ({}))) as { access_token?: string };
    if (!tok.access_token) return { error: "GitHub didn't accept the sign-in. Try again." };

    const api = (path: string) =>
      fetch(new URL(path, gh.apiBase), {
        headers: { authorization: `Bearer ${tok.access_token}`, accept: "application/vnd.github+json", "user-agent": "openartifactd" },
      });

    const meRes = await api("/user");
    if (!meRes.ok) return { error: "Couldn't read your GitHub profile. Try again." };
    const me = (await meRes.json()) as { id: number; login: string; name: string | null; avatar_url: string | null };

    let allowed = gh.users.includes(me.login.toLowerCase());
    for (const org of gh.orgs) {
      if (allowed) break;
      const memRes = await api(`/user/memberships/orgs/${encodeURIComponent(org)}`);
      const mem = memRes.ok ? ((await memRes.json()) as { state?: string }) : {};
      allowed = mem.state === "active";
    }
    // The primary address, when GitHub has verified it (needs the user:email scope; older sign-ins may lack it).
    const emailsRes = await api("/user/emails").catch(() => null);
    const emails = emailsRes?.ok ? ((await emailsRes.json().catch(() => [])) as { email: string; primary: boolean; verified: boolean }[]) : [];
    const primary = Array.isArray(emails) ? emails.find((e) => e.primary && e.verified) : undefined;
    const identity: Identity = { provider: "github", subject: String(me.id), login: me.login, name: me.name, avatar_url: me.avatar_url, email: primary?.email ?? null };
    let refused: string | null = null;
    if (!allowed) {
      const orgs = gh.orgs.join(" or ");
      refused = !gh.orgs.length
        ? `The GitHub account ${me.login} isn't on this site's list of people who can sign in.`
        : `Only members of the ${orgs} GitHub org${gh.orgs.length > 1 ? "s" : ""} can sign in. If you are a member, grant this app access to ${orgs} on GitHub's sign-in screen, or ask an org owner to approve it.`;
    }
    return { identity, refused, emailVerified: !!primary };
  }

  // ---- OIDC ----

  private discover(): Promise<OidcMeta> {
    const o = this.cfg.oidc!;
    this.oidcMeta ??= (async () => {
      const r = await fetch(`${o.issuer}/.well-known/openid-configuration`, { headers: { accept: "application/json" } });
      if (!r.ok) throw new Error(`OIDC discovery failed for ${o.issuer}: HTTP ${r.status}`);
      const meta = (await r.json()) as OidcMeta;
      if (meta.issuer?.replace(/\/+$/, "") !== o.issuer) throw new Error(`OIDC issuer mismatch: ${meta.issuer} is not ${o.issuer}`);
      return meta;
    })().catch((e) => {
      this.oidcMeta = undefined; // try again on the next sign-in
      throw e;
    });
    return this.oidcMeta;
  }

  private async oidcIdentity(code: string, verifier: string): Promise<Checked | { error: string }> {
    const o = this.cfg.oidc;
    if (!o) return { error: "Single sign-on isn't set up here." };
    const meta = await this.discover();

    // The code goes straight to the provider over TLS with our client secret, and we read
    // the profile from userinfo with the token we get back, so there's no ID token to verify.
    const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: this.redirectUri("oidc"), code_verifier: verifier });
    const headers: Record<string, string> = { accept: "application/json", "content-type": "application/x-www-form-urlencoded" };
    const methods = meta.token_endpoint_auth_methods_supported ?? ["client_secret_basic"];
    if (methods.includes("client_secret_basic")) {
      headers.authorization = "Basic " + btoa(`${encodeURIComponent(o.clientId)}:${encodeURIComponent(o.clientSecret)}`);
    } else {
      body.set("client_id", o.clientId);
      body.set("client_secret", o.clientSecret);
    }
    const tokenRes = await fetch(meta.token_endpoint, { method: "POST", headers, body });
    const tok = (await tokenRes.json().catch(() => ({}))) as { access_token?: string };
    if (!tokenRes.ok || !tok.access_token) return { error: `${o.name} didn't accept the sign-in. Try again.` };

    if (!meta.userinfo_endpoint) return { error: `${o.name} has no userinfo endpoint, so we can't tell who you are.` };
    const infoRes = await fetch(meta.userinfo_endpoint, { headers: { authorization: `Bearer ${tok.access_token}`, accept: "application/json" } });
    if (!infoRes.ok) return { error: `Couldn't read your profile from ${o.name}. Try again.` };
    const info = (await infoRes.json()) as {
      sub?: string;
      email?: string;
      email_verified?: boolean | string;
      name?: string;
      preferred_username?: string;
      picture?: string;
    };
    if (typeof info.sub !== "string" || !info.sub) return { error: `${o.name} didn't say who you are. Try again.` };

    const email = typeof info.email === "string" ? info.email.toLowerCase() : null;
    // Some providers send "true" as a string.
    const verified = info.email_verified === true || info.email_verified === "true";
    let allowed = o.allowAnyUser;
    if (!allowed && email && verified) {
      allowed = o.allowedEmails.includes(email) || o.allowedDomains.includes(email.split("@").pop()!);
    }
    const identity: Identity = {
      provider: "oidc",
      subject: info.sub,
      login: info.preferred_username || email || info.sub,
      name: info.name ?? null,
      email,
      avatar_url: typeof info.picture === "string" && info.picture.startsWith("https://") ? info.picture : null,
    };
    let refused: string | null = null;
    if (!allowed) {
      refused =
        email && !verified
          ? `${o.name} hasn't verified your email address, so we can't check it against the list of people who can sign in.`
          : `${email ?? "Your account"} isn't on this site's list of people who can sign in. Ask whoever runs it to add you.`;
    }
    return { identity, refused, emailVerified: verified };
  }
}

/** Only allow redirects back into this app. */
export function safeNext(next: string | undefined): string {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}
