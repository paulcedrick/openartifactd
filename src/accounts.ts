// Accounts the app keeps itself: an email and a password. They let a new server start with no GitHub app or SSO.
//
// First run: while nobody has an account, the server prints a one-time setup code (and a link with it) to its log.
// Whoever can read the log can create the first account, which is an admin. After that, admins invite people with
// one-time links, and make password reset links for people who forgot theirs. Nothing is emailed: the admin passes
// the link on, so a server needs no mail setup.
//
// People are global: one account can belong to several workspaces (src/workspaces.ts). An invite names the workspace
// it adds someone to. The admin role on the user row is the server-level one (updates, the setup check); roles inside
// a workspace live on memberships.

import { timingSafeEqual } from "node:crypto";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import type { Auth, User, UserRow } from "./auth.ts";
import { randomString, sha256 } from "./crypto.ts";
import { asWorkspace, FIRST_WORKSPACE, type WorkspaceId } from "./workspaces.ts";

export type Role = "admin" | "member";
export type LinkKind = "invite" | "reset";

/** An open invite or reset link: what the page shows before someone sets a password. */
export type OpenLink = { kind: LinkKind; email: string; role: Role; name: string | null };

export type Person = {
  id: number;
  login: string;
  name: string | null;
  email: string | null;
  provider: string;
  admin: boolean;
  created_at: Date;
  last_login_at: Date;
};

export type PendingInvite = { id: number; email: string; role: Role; created_by: string | null; created_at: Date; expires_at: Date };

const LINK_DAYS = { invite: 7, reset: 1 } as const;
/** Failed sign-ins for one email within the window before it has to wait. */
const SIGN_IN_TRIES = 10;
const SIGN_IN_WINDOW_MS = 15 * 60_000;
// OWASP's minimum for argon2id: 19 MiB, 2 passes. Kept small so a burst of sign-ins can't take much memory.
const HASH = { algorithm: "argon2id", memoryCost: 19456, timeCost: 2 } as const;
/** Checked against when the email is unknown, so a wrong email takes as long as a wrong password. */
let dummyHash: Promise<string> | null = null;

// No 0/O, 1/I/L: the code is read from a terminal and typed by hand.
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export class AccountError extends Error {}

export const normalEmail = (s: string) => s.trim().toLowerCase();
const isEmail = (s: string) => s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

export function checkPassword(password: string, email: string): string | null {
  if (password.length < 10) return "Use at least 10 characters for the password.";
  if (password.length > 200) return "That password is too long (200 characters at most).";
  if (password.trim().toLowerCase() === email) return "The password can't be your email address.";
  return null;
}

export class Accounts {
  // About 59 bits: guessing it online is hopeless, so a wrong guess costs nothing and never locks out the admin
  // (a limit on guesses would let anyone keep the real code from working).
  private code: string | null = null;
  /** Known to be false once anyone has an account; checked against the database until then. */
  private empty = true;
  private failures = new Map<string, { n: number; since: number }>();

  constructor(
    private db: Db,
    private cfg: Config,
    private auth: Auth,
    /** Where the setup code goes. The server's log; tests catch it. */
    private log: (line: string) => void = (l) => console.log(l),
  ) {}

  // ---------- first run ----------

  /** True while nobody has signed in yet, so the first visitor is sent to /setup. */
  async needsSetup(): Promise<boolean> {
    if (!this.empty) return false;
    // any-workspace: whether the server has any account at all.
    const [row] = await this.db`select exists (select 1 from users) as any`;
    if (row?.any) this.empty = false;
    return this.empty;
  }

  /** Writes the setup code and link to the log if the server still needs its first account. */
  async announce(): Promise<void> {
    if (!this.cfg.localAccounts || !(await this.needsSetup())) return;
    this.printCode();
  }

  /** The current setup code, made (and logged) on first use. */
  setupCode(): string {
    if (!this.code) this.printCode();
    return this.code!;
  }

  private printCode() {
    const pick = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
    this.code = `${pick()}-${pick()}-${pick()}`;
    const link = `${this.cfg.appUrl}/setup?code=${this.code}`;
    this.log(
      [
        "",
        "  First-run setup: nobody has an account yet.",
        `  Open ${link}`,
        `  to create the admin account (setup code ${this.code}).`,
        "",
      ].join("\n"),
    );
  }

  private codeMatches(given: string): boolean {
    const want = this.code;
    if (!want) return false;
    const clean = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const a = Buffer.from(clean(given));
    const b = Buffer.from(clean(want));
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** Creates the first account, an admin. Only while nobody has an account, and only with the code from the log. */
  async setup(input: { code: string; name: string; email: string; password: string }): Promise<User> {
    if (!this.cfg.localAccounts) throw new AccountError("Email and password accounts are turned off on this server (LOCAL_ACCOUNTS=off).");
    if (!(await this.needsSetup())) throw new AccountError("This server is already set up. Sign in instead.");
    if (!this.code) this.setupCode();
    if (!this.codeMatches(input.code)) throw new AccountError("That setup code is wrong. Copy it from the server log (docker compose logs app).");
    const { email, name, password } = this.cleanInput(input);
    const hash = await Bun.password.hash(password, HASH);
    // The lock makes two setups at the same moment take turns, so only the first one finds no users.
    const user = await this.db.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('openartifactd:first-run'))`;
      const [any] = await tx`select exists (select 1 from users) as any`;
      if (any?.any) return null;
      const [u] = await tx`
        insert into users (provider, subject, login, name, email, password_hash, role)
        values ('local', ${email}, ${email}, ${name}, ${email}, ${hash}, 'admin')
        returning id, login, name, avatar_url, provider, email, role`;
      await tx`insert into memberships (workspace_id, user_id, role) values (${FIRST_WORKSPACE}, ${u.id}, 'admin')`;
      return u as UserRow;
    });
    if (!user) throw new AccountError("This server is already set up. Sign in instead.");
    this.empty = false;
    this.code = null;
    return this.auth.withAdmin(user);
  }

  private cleanInput(input: { name: string; email: string; password: string }) {
    const email = normalEmail(input.email);
    if (!isEmail(email)) throw new AccountError("Enter an email address, like you@example.com.");
    const name = input.name.trim().slice(0, 100) || null;
    const bad = checkPassword(input.password, email);
    if (bad) throw new AccountError(bad);
    return { email, name, password: input.password };
  }

  // ---------- signing in ----------

  /** The signed-in user, or an error that doesn't say whether the email or the password was wrong. */
  async signIn(emailIn: string, password: string): Promise<User> {
    if (!this.cfg.localAccounts) throw new AccountError("Email and password sign-in is turned off on this server.");
    const email = normalEmail(emailIn);
    const f = this.failures.get(email);
    const now = Date.now();
    if (f && now - f.since < SIGN_IN_WINDOW_MS && f.n >= SIGN_IN_TRIES) {
      const mins = Math.ceil((SIGN_IN_WINDOW_MS - (now - f.since)) / 60_000);
      throw new AccountError(`Too many wrong passwords for this email. Try again in ${mins} minute${mins === 1 ? "" : "s"}, or ask an admin for a reset link.`);
    }
    // any-workspace: accounts are global; which workspace they work in is the session's business.
    const [row] = email
      ? await this.db`select id, login, name, avatar_url, provider, email, role, password_hash from users where provider = 'local' and subject = ${email}`
      : [];
    dummyHash ??= Bun.password.hash("not a real password", HASH);
    const ok = await Bun.password.verify(password.slice(0, 200), row?.password_hash ?? (await dummyHash)).catch(() => false);
    if (!row || !row.password_hash || !ok) {
      const fresh = !f || now - f.since >= SIGN_IN_WINDOW_MS;
      this.failures.set(email, fresh ? { n: 1, since: now } : { n: f.n + 1, since: f.since });
      if (this.failures.size > 10_000) this.failures.clear(); // a bound, not a policy
      throw new AccountError("That email and password don't match an account here.");
    }
    this.failures.delete(email);
    await this.db`update users set last_login_at = now() where id = ${row.id}`;
    const { password_hash: _, ...user } = row;
    return this.auth.withAdmin(user as UserRow);
  }

  /** Whether the sign-in page shows the email and password form. */
  async anyLocal(): Promise<boolean> {
    if (!this.cfg.localAccounts) return false;
    // any-workspace: the sign-in page comes before any workspace.
    const [row] = await this.db`select exists (select 1 from users where provider = 'local') as any`;
    return !!row?.any;
  }

  // ---------- invites and resets ----------

  /** A one-time link for `email` to make an account. Shown once: only its hash is kept. */
  async invite(ws: WorkspaceId, emailIn: string, role: Role, by: User): Promise<{ link: string; email: string; expires_at: Date }> {
    if (!this.cfg.localAccounts) throw new AccountError("Email and password accounts are turned off on this server (LOCAL_ACCOUNTS=off).");
    const email = normalEmail(emailIn);
    if (!isEmail(email)) throw new AccountError("Enter an email address, like sam@example.com.");
    if (role !== "admin" && role !== "member") throw new AccountError("The role must be admin or member.");
    // any-workspace: accounts are global, and an email has at most one.
    const [taken] = await this.db`select 1 from users where provider = 'local' and subject = ${email}`;
    if (taken) throw new AccountError(`${email} already has an account. Make a reset link if they forgot the password.`);
    // A new invite for the same email replaces the old one, so only one link works.
    await this.db`update account_links set used_at = now() where workspace_id = ${ws} and kind = 'invite' and email = ${email} and used_at is null`;
    return this.makeLink(ws, "invite", email, role, null, by);
  }

  /** A one-time link for an email and password account of this workspace's people to set a new password. */
  async resetLink(ws: WorkspaceId, userId: number, by: User | null): Promise<{ link: string; email: string; expires_at: Date }> {
    const [u] = await this.db`
      select u.id, u.email from users u join memberships m on m.user_id = u.id and m.workspace_id = ${ws}
      where u.id = ${userId} and u.provider = 'local'`;
    if (!u) throw new AccountError("Only email and password accounts have passwords to reset.");
    return this.makeResetLink(ws, Number(u.id), u.email, by);
  }

  private async makeResetLink(ws: WorkspaceId, userId: number, email: string, by: User | null) {
    // any-workspace: a password belongs to the account, so a new reset link replaces any other, wherever it was made.
    await this.db`update account_links set used_at = now() where kind = 'reset' and user_id = ${userId} and used_at is null`;
    return this.makeLink(ws, "reset", email, "member", userId, by);
  }

  /** For the command line (src/cli.ts): a reset link found by email. */
  async resetLinkFor(emailIn: string): Promise<{ link: string; email: string; expires_at: Date }> {
    const email = normalEmail(emailIn);
    // any-workspace: the server's own command line, for whoever runs the server.
    const [u] = await this.db`select id, email from users where provider = 'local' and subject = ${email}`;
    if (!u) throw new AccountError(`No email and password account for ${email}.`);
    return this.makeResetLink(FIRST_WORKSPACE, Number(u.id), u.email, null);
  }

  private async makeLink(ws: WorkspaceId, kind: LinkKind, email: string, role: Role, userId: number | null, by: User | null) {
    const token = randomString(32);
    const expires = new Date(Date.now() + LINK_DAYS[kind] * 86400_000);
    await this.db`insert into account_links (workspace_id, token_hash, kind, email, role, user_id, created_by, expires_at)
                  values (${ws}, ${sha256(token)}, ${kind}, ${email}, ${role}, ${userId}, ${by?.id ?? null}, ${expires})`;
    const path = kind === "invite" ? "invite" : "reset";
    return { link: `${this.cfg.appUrl}/${path}/${token}`, email, expires_at: expires };
  }

  private async findLink(token: string, kind: LinkKind) {
    if (!/^[A-Za-z0-9]{20,64}$/.test(token)) return null;
    // any-workspace: the link's token is the credential, and the link carries its workspace.
    const [l] = await this.db`
      select l.id, l.workspace_id, l.kind, l.email, l.role, l.user_id, u.name from account_links l left join users u on u.id = l.user_id
      where l.token_hash = ${sha256(token)} and l.kind = ${kind} and l.used_at is null and l.expires_at > now()`;
    return l ? { id: Number(l.id), ws: asWorkspace(l.workspace_id), kind: l.kind as LinkKind, email: l.email as string, role: l.role as Role, userId: l.user_id ? Number(l.user_id) : null, name: (l.name as string | null) ?? null } : null;
  }

  /** What an open invite or reset link is for, or null if it's unknown, used or expired. */
  async readLink(token: string, kind: LinkKind): Promise<OpenLink | null> {
    const l = await this.findLink(token, kind);
    return l && { kind: l.kind, email: l.email, role: l.role, name: l.name };
  }

  /** Uses an invite: makes the account and returns the user to sign in. */
  async acceptInvite(token: string, input: { name: string; password: string }): Promise<User> {
    if (!this.cfg.localAccounts) throw new AccountError("Email and password accounts are turned off on this server (LOCAL_ACCOUNTS=off).");
    const l = await this.findLink(token, "invite");
    if (!l) throw new AccountError("This invite link is unknown, used or expired. Ask for a new one.");
    const { name, password } = this.cleanInput({ ...input, email: l.email });
    const hash = await Bun.password.hash(password, HASH);
    const user = await this.db.begin(async (tx) => {
      const used = await tx`update account_links set used_at = now() where id = ${l.id} and workspace_id = ${l.ws} and used_at is null returning id`;
      if (!used.length) return null;
      const [u] = await tx`
        insert into users (provider, subject, login, name, email, password_hash, role)
        values ('local', ${l.email}, ${l.email}, ${name}, ${l.email}, ${hash}, ${l.role})
        on conflict (provider, subject) do nothing
        returning id, login, name, avatar_url, provider, email, role`;
      if (!u) throw new AccountError(`${l.email} already has an account. Sign in instead.`);
      await tx`insert into memberships (workspace_id, user_id, role) values (${l.ws}, ${u.id}, ${l.role})`;
      return u as UserRow;
    });
    if (!user) throw new AccountError("This invite link was just used. Sign in instead.");
    this.empty = false;
    return this.auth.withAdmin(user);
  }

  /** Uses a reset link: sets the new password and ends the account's other sessions. */
  async resetPassword(token: string, password: string): Promise<User> {
    const l = await this.findLink(token, "reset");
    if (!l || !l.userId) throw new AccountError("This reset link is unknown, used or expired. Ask an admin for a new one.");
    const bad = checkPassword(password, l.email);
    if (bad) throw new AccountError(bad);
    const hash = await Bun.password.hash(password, HASH);
    const user = await this.db.begin(async (tx) => {
      const used = await tx`update account_links set used_at = now() where id = ${l.id} and workspace_id = ${l.ws} and used_at is null returning id`;
      if (!used.length) return null;
      const [u] = await tx`update users set password_hash = ${hash} where id = ${l.userId} and provider = 'local'
                           returning id, login, name, avatar_url, provider, email, role`;
      await tx`delete from sessions where user_id = ${l.userId}`;
      return (u as UserRow) ?? null;
    });
    if (!user) throw new AccountError("This reset link was just used. Sign in instead.");
    this.failures.delete(l.email);
    return this.auth.withAdmin(user);
  }

  async cancelInvite(ws: WorkspaceId, id: number): Promise<void> {
    await this.db`update account_links set used_at = now() where id = ${id} and workspace_id = ${ws} and kind = 'invite' and used_at is null`;
  }

  async pendingInvites(ws: WorkspaceId): Promise<PendingInvite[]> {
    const rows = await this.db`
      select l.id::int as id, l.email, l.role, u.login as created_by, l.created_at, l.expires_at
      from account_links l left join users u on u.id = l.created_by
      where l.workspace_id = ${ws} and l.kind = 'invite' and l.used_at is null and l.expires_at > now() order by l.created_at desc`;
    return rows as unknown as PendingInvite[];
  }

  /** How many email and password accounts the server has, for the setup check. */
  async localCount(): Promise<number> {
    // any-workspace: a server-level count for the server's admin.
    const [r] = await this.db`select count(*)::int as n from users where provider = 'local'`;
    return r.n;
  }

  /** The workspace's people, admins first. */
  async people(ws: WorkspaceId): Promise<Person[]> {
    const rows = (await this.db`
      select u.id::int as id, u.login, u.name, u.avatar_url, u.provider, u.email, u.role, u.created_at, u.last_login_at
      from users u join memberships m on m.user_id = u.id and m.workspace_id = ${ws} order by u.id`) as unknown as (UserRow & {
      created_at: Date;
      last_login_at: Date;
    })[];
    const out: Person[] = [];
    for (const r of rows) {
      const u = await this.auth.withAdmin(r);
      out.push({ id: r.id, login: r.login, name: r.name, email: r.email, provider: r.provider, admin: u.admin, created_at: r.created_at, last_login_at: r.last_login_at });
    }
    return out.sort((a, b) => Number(b.admin) - Number(a.admin));
  }
}
