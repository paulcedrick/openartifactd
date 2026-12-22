// Accounts the app keeps itself: an email and a password. They let a new server start with no GitHub app or SSO.
//
// First run: while nobody has an account, the server prints a one-time setup code (and a link with it) to its log.
// Whoever can read the log can create the first account, which is an admin. A deploy script can choose the code instead
// (SETUP_CODE), so it can hand out the link without the log. After that, admins invite people with
// one-time links, and make password reset links for people who forgot theirs. Nothing is emailed: the admin passes
// the link on, so a server needs no mail setup.
//
// People are global: one account can belong to several workspaces (src/workspaces.ts). An invite names the workspace
// it adds someone to. The admin role on the user row is the server-level one (updates, the setup check); roles inside
// a workspace live on memberships.

import { timingSafeEqual } from "node:crypto";
import { plainCode, type Config } from "./config.ts";
import { seeEveryWorkspace, type Db } from "./db.ts";
import { REMOVED, type Auth, type User, type UserRow } from "./auth.ts";
import { randomString, sha256 } from "./crypto.ts";
import { asWorkspace, canManage, effectiveRole, FIRST_WORKSPACE, type WorkspaceId, type WorkspaceRole } from "./workspaces.ts";

export type Role = "admin" | "member";
export type LinkKind = "invite" | "reset" | "signup";

/** An open invite or reset link: what the page shows before someone sets a password. */
export type OpenLink = {
  kind: LinkKind;
  email: string;
  role: Role;
  name: string | null;
  /** The workspace an invite adds someone to. */
  workspace: string;
  /** An invite for an email that already has an account: accepting it adds the workspace to that account. */
  existing: boolean;
};

export type Person = {
  id: number;
  login: string;
  name: string | null;
  email: string | null;
  provider: string;
  /** Their role in the workspace. Server admins are at least admins of the first workspace. */
  role: WorkspaceRole;
  /** Set when the server's settings make them an admin here, so the people screen can't demote or remove them. */
  adminBy: "list" | "first" | null;
  created_at: Date;
  last_login_at: Date;
};

export type RemovedPerson = { id: number; login: string; name: string | null; email: string | null; removed_at: Date };

/** Who is changing a workspace's people: the signed-in person and their role there. */
export type Actor = { user: User; role: WorkspaceRole };

const ROLES: WorkspaceRole[] = ["owner", "admin", "member"];
const RANK: Record<WorkspaceRole, number> = { owner: 0, admin: 1, member: 2 };
const SETTINGS_ADMIN = { list: "the server's ADMIN_USERS setting", first: "being the first person who signed in" } as const;

export type PendingInvite = { id: number; email: string; role: Role; created_by: string | null; created_at: Date; expires_at: Date };

const LINK_DAYS = { invite: 7, reset: 1, signup: 1 } as const;
/** Emails the app sends to one address (sign-up, forgotten password) within the window, so nobody can flood an inbox. */
const MAILS_PER_ADDRESS = 3;
const MAIL_WINDOW_MS = 60 * 60_000;
/** Failed sign-ins for one email within the window before it has to wait. */
const SIGN_IN_TRIES = 10;
const SIGN_IN_WINDOW_MS = 15 * 60_000;
/** An emailed sign-in code: six digits, good for ten minutes and five wrong tries. */
const CODE_MINUTES = 10;
const CODE_TRIES = 5;
// OWASP's minimum for argon2id: 19 MiB, 2 passes. Kept small so a burst of sign-ins can't take much memory.
const HASH = { algorithm: "argon2id", memoryCost: 19456, timeCost: 2 } as const;
/** Checked against when the email is unknown, so a wrong email takes as long as a wrong password. */
let dummyHash: Promise<string> | null = null;

// No 0/O, 1/I/L: the code is read from a terminal and typed by hand.
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export class AccountError extends Error {
  override name = "AccountError";
}

/**
 * Whether `e` is an AccountError. By name, not instanceof: the screens' build has its own copy of this class, and the
 * services it calls are the server's.
 */
export const isAccountError = (e: unknown): e is AccountError => e instanceof Error && e.name === "AccountError";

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
  private mailed = new Map<string, { n: number; since: number }>();

  constructor(
    private db: Db,
    private cfg: Config,
    private auth: Auth,
    /** Where the setup code goes. The server's log; tests catch it. */
    private log: (line: string) => void = (l) => console.log(l),
  ) {}

  private get seam() {
    return this.auth.seam;
  }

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
    if (this.cfg.setupCode) {
      // Not the code itself: a log reaches more people than the server's settings do.
      this.log(["", "  First-run setup: nobody has an account yet.", `  Open ${this.cfg.appUrl}/setup and enter this server's SETUP_CODE`, "  to create the admin account.", ""].join("\n"));
    } else this.printCode();
  }

  /** The current setup code: the SETUP_CODE setting, or one made (and logged) on first use. */
  setupCode(): string {
    if (this.cfg.setupCode) return this.cfg.setupCode;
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
    const a = Buffer.from(plainCode(given));
    const b = Buffer.from(plainCode(this.setupCode()));
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** Creates the first account, an admin. Only while nobody has an account, and only with the setup code. */
  async setup(input: { code: string; name: string; email: string; password: string }): Promise<User> {
    if (!this.cfg.localAccounts) throw new AccountError("Email and password accounts are turned off on this server (LOCAL_ACCOUNTS=off).");
    if (!(await this.needsSetup())) throw new AccountError("This server is already set up. Sign in instead.");
    if (!this.codeMatches(input.code)) {
      throw new AccountError(`That setup code is wrong. ${this.cfg.setupCode ? "It's the SETUP_CODE in this server's settings." : "Copy it from the server log (docker compose logs app)."}`);
    }
    const { email, name, password } = this.cleanInput(input);
    const hash = await Bun.password.hash(password, HASH);
    // The lock makes two setups at the same moment take turns, so only the first one finds no users.
    const user = await this.db.in(FIRST_WORKSPACE).begin(async (tx) => {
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
    this.seam.emit({ type: "account.created", userId: Number(user.id), email, provider: "local" });
    this.seam.emit({ type: "member.added", ws: FIRST_WORKSPACE, userId: Number(user.id), role: "admin" });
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
    if (this.cfg.workspaces === "one" && (await this.auth.workspaces.removedEverywhere(Number(row.id)))) throw new AccountError(REMOVED);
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

  /**
   * A one-time link for `email` to make an account. Shown once: only its hash is kept. With a mailer it is emailed
   * too (`sent`).
   */
  async invite(ws: WorkspaceId, emailIn: string, role: Role, by: User): Promise<{ link: string; email: string; expires_at: Date; sent: boolean }> {
    const email = normalEmail(emailIn);
    if (!isEmail(email)) throw new AccountError("Enter an email address, like sam@example.com.");
    if (role !== "admin" && role !== "member") throw new AccountError("The role must be admin or member.");
    const [taken] = await this.db.in(ws)`
      select u.id, m.user_id as member, m.removed_at from users u left join memberships m on m.user_id = u.id and m.workspace_id = ${ws}
      where (u.provider = 'local' and u.subject = ${email}) or lower(u.email) = ${email}
      order by m.user_id is null, u.provider = 'local' desc limit 1`;
    if (taken?.removed_at) throw new AccountError(`${email} was removed from this workspace. Add them back from the list of removed people.`);
    if (taken && (this.cfg.workspaces === "one" || taken.member)) {
      throw new AccountError(
        this.cfg.workspaces === "one" ? `${email} already has an account. Make a reset link if they forgot the password.` : `${email} is already in this workspace.`,
      );
    }
    // A new account needs email and password accounts on; someone who already has one joins with it.
    if (!taken && !this.cfg.localAccounts) throw new AccountError("Email and password accounts are turned off on this server (LOCAL_ACCOUNTS=off).");
    await this.seam.check(ws, { kind: "member.add" });
    // A new invite for the same email replaces the old one, so only one link works.
    await this.db.in(ws)`update account_links set used_at = now() where workspace_id = ${ws} and kind = 'invite' and email = ${email} and used_at is null`;
    const made = await this.makeLink(ws, "invite", email, role, null, by);
    const [w] = await this.db.in(ws)`select name from workspaces where id = ${ws}`;
    const workspace = this.cfg.workspaces === "many" ? (w?.name as string) : this.cfg.siteName;
    const sent = await this.seam.mail(email, {
      kind: "invite",
      subject: `${by.name ?? by.login} invited you to ${workspace}`,
      text: `${by.name ?? by.login} invited you to ${workspace} on ${this.cfg.siteName}, as ${role === "admin" ? "an admin" : "a member"}.\n\nOpen this link to join:\n${made.link}\n\nIt works once, for ${LINK_DAYS.invite} days.`,
      link: made.link,
      workspace,
    });
    return { ...made, sent };
  }

  /** A one-time link for an email and password account of this workspace's people to set a new password; emailed too with a mailer. */
  async resetLink(ws: WorkspaceId, userId: number, by: User | null): Promise<{ link: string; email: string; expires_at: Date; sent: boolean }> {
    const [u] = await this.db.in(ws)`
      select u.id, u.email from users u join memberships m on m.user_id = u.id and m.workspace_id = ${ws}
      where u.id = ${userId} and u.provider = 'local'`;
    if (!u) throw new AccountError("Only email and password accounts have passwords to reset.");
    const made = await this.makeResetLink(ws, Number(u.id), u.email, by);
    return { ...made, sent: await this.mailReset(made) };
  }

  private mailReset(made: { link: string; email: string }): Promise<boolean> {
    return this.seam.mail(made.email, {
      kind: "reset",
      subject: `Set a new password for ${this.cfg.siteName}`,
      text: `Open this link to set a new password for ${made.email} on ${this.cfg.siteName}:\n${made.link}\n\nIt works once, for a day. If you didn't ask for it, ignore this email: your password stays as it is.`,
      link: made.link,
    });
  }

  /** Whether another email may go to this address now (a few an hour). */
  private mayMail(email: string): boolean {
    const now = Date.now();
    const m = this.mailed.get(email);
    if (!m || now - m.since >= MAIL_WINDOW_MS) {
      this.mailed.set(email, { n: 1, since: now });
      if (this.mailed.size > 10_000) this.mailed.clear(); // a bound, not a policy
      return true;
    }
    if (m.n >= MAILS_PER_ADDRESS) return false;
    m.n++;
    return true;
  }

  // ---------- with a mailer: forgotten passwords and sign-up ----------

  /** Whether the sign-in page offers "Forgot your password?": a mailer to send the link, and email accounts. */
  canSendResets(): boolean {
    return this.cfg.localAccounts && !!this.seam.mailer;
  }

  /**
   * "Forgot your password?": emails a reset link if the address has an email and password account. Says nothing
   * either way, so the form can't tell anyone which addresses have accounts.
   */
  async forgotPassword(emailIn: string): Promise<void> {
    if (!this.canSendResets()) throw new AccountError("Ask an admin for a reset link.");
    const email = normalEmail(emailIn);
    if (!isEmail(email)) throw new AccountError("Enter an email address, like you@example.com.");
    // any-workspace: accounts are global, and so is a password.
    const [u] = await this.db`select id, email from users where provider = 'local' and subject = ${email}`;
    if (!u || !this.mayMail(email)) return;
    await this.mailReset(await this.makeResetLink(FIRST_WORKSPACE, Number(u.id), u.email, null));
  }

  /** Whether the sign-up screen shows: the extension opens it, and a mailer checks the email. */
  signUpOpen(): boolean {
    return this.seam.signUpOpen(this.cfg.localAccounts);
  }

  /**
   * Sign-up, step one: the extension's rule decides, then a link goes to the email to set a password. An address that
   * already has an account gets a note to sign in instead, so the form doesn't tell who has one.
   */
  async startSignUp(emailIn: string): Promise<void> {
    if (!this.signUpOpen()) throw new AccountError("Sign-up isn't open on this server. Ask an admin for an invite.");
    const email = normalEmail(emailIn);
    if (!isEmail(email)) throw new AccountError("Enter an email address, like you@example.com.");
    const d = (await this.seam.mayCreateAccount({ provider: "local", login: email, name: null, email, emailVerified: false }))!;
    if (!d.ok) throw new AccountError(d.reason);
    if (!this.mayMail(email)) return;
    // any-workspace: accounts are global.
    const [u] = await this.db`select 1 from users where (provider = 'local' and subject = ${email}) or lower(email) = ${email} limit 1`;
    if (u) {
      const link = `${this.cfg.appUrl}/login`;
      await this.seam.mail(email, {
        kind: "account-exists",
        subject: `You already have an account on ${this.cfg.siteName}`,
        text: `Someone, probably you, tried to sign up for ${this.cfg.siteName} with ${email}, which already has an account. Sign in here:\n${link}\n\nForgot the password? Use "Forgot your password?" on that page.`,
        link,
      });
      return;
    }
    // any-workspace: a sign-up link is for an account, which comes before any workspace; a new one replaces the old.
    await this.db.any`update account_links set used_at = now() where kind = 'signup' and email = ${email} and used_at is null`;
    const made = await this.makeLink(FIRST_WORKSPACE, "signup", email, "member", null, null);
    await this.seam.mail(email, {
      kind: "signup",
      subject: `Finish signing up for ${this.cfg.siteName}`,
      text: `Open this link to choose a password and finish signing up for ${this.cfg.siteName}:\n${made.link}\n\nIt works once, for a day. If you didn't sign up, ignore this email.`,
      link: made.link,
    });
  }

  /** Sign-up, step two: the emailed link sets the name and password and makes the account. */
  async finishSignUp(token: string, input: { name: string; password: string }): Promise<User> {
    const l = await this.findLink(token, "signup");
    if (!l) throw new AccountError("This sign-up link is unknown, used or expired. Sign up again for a new one.");
    if (!this.signUpOpen()) throw new AccountError("Sign-up isn't open on this server. Ask an admin for an invite.");
    const d = (await this.seam.mayCreateAccount({ provider: "local", login: l.email, name: input.name.trim() || null, email: l.email, emailVerified: true }))!;
    if (!d.ok) throw new AccountError(d.reason);
    const { name, password } = this.cleanInput({ ...input, email: l.email });
    const one = this.cfg.workspaces === "one";
    if (one) await this.seam.check(FIRST_WORKSPACE, { kind: "member.add" });
    const hash = await Bun.password.hash(password, HASH);
    const user = await this.db.in(l.ws).begin(async (tx) => {
      const used = await tx`update account_links set used_at = now() where id = ${l.id} and workspace_id = ${l.ws} and used_at is null returning id`;
      if (!used.length) return null;
      const [u] = await tx`
        insert into users (provider, subject, login, name, email, password_hash)
        values ('local', ${l.email}, ${l.email}, ${name}, ${l.email}, ${hash})
        on conflict (provider, subject) do nothing
        returning id, login, name, avatar_url, provider, email, role`;
      if (!u) throw new AccountError(`${l.email} already has an account. Sign in instead.`);
      // With one workspace everyone is in it; with many, they make their own or wait for an invite.
      if (one) await tx`insert into memberships (workspace_id, user_id) values (${FIRST_WORKSPACE}, ${u.id})`;
      return u as UserRow;
    });
    if (!user) throw new AccountError("This sign-up link was just used. Sign in instead.");
    this.empty = false;
    this.seam.emit({ type: "account.created", userId: Number(user.id), email: l.email, provider: "local" });
    if (one) this.seam.emit({ type: "member.added", ws: FIRST_WORKSPACE, userId: Number(user.id), role: "member" });
    return this.auth.withAdmin(user);
  }

  // ---------- with a mailer and the extension's say-so: codes sent by email ----------

  /** Whether the sign-in page offers "Email me a code". */
  emailCodesOn(): boolean {
    return this.seam.emailCodes(this.cfg.localAccounts);
  }

  /**
   * Emails a sign-in code to an address that has an email account, or that may make one (sign-up open and the
   * extension agrees). Says nothing either way, so the form can't tell anyone which addresses have accounts.
   */
  async sendCode(emailIn: string): Promise<void> {
    if (!this.emailCodesOn()) throw new AccountError("Sign-in codes aren't on for this server.");
    const email = normalEmail(emailIn);
    if (!isEmail(email)) throw new AccountError("Enter an email address, like you@example.com.");
    // any-workspace: accounts are global.
    const [u] = await this.db`select 1 from users where provider = 'local' and subject = ${email}`;
    if (!u && !(this.signUpOpen() && (await this.seam.mayCreateAccount({ provider: "local", login: email, name: null, email, emailVerified: false }))?.ok)) return;
    if (!this.mayMail(email)) return;
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, "0");
    // any-workspace: a code is for an account, which comes before any workspace; a new one replaces the old.
    await this.db`
      insert into sign_in_codes (email, code_hash, expires_at) values (${email}, ${sha256(code)}, now() + make_interval(mins => ${CODE_MINUTES}))
      on conflict (email) do update set code_hash = excluded.code_hash, tries = 0, created_at = now(), expires_at = excluded.expires_at`;
    const link = `${this.cfg.appUrl}/auth/code?email=${encodeURIComponent(email)}&code=${code}`;
    await this.seam.mail(email, {
      kind: "code",
      subject: `${code} is your ${this.cfg.siteName} sign-in code`,
      text: `Your sign-in code for ${this.cfg.siteName} is ${code}. Type it on the sign-in page, or open this link:\n${link}\n\nIt works once, for ${CODE_MINUTES} minutes. If you didn't ask for it, ignore this email.`,
      link,
      code,
    });
  }

  /**
   * Signs in with an emailed code. For an address with no account yet (sign-up open), the code makes the account,
   * after asking the extension again now that the address is proven.
   */
  async signInWithCode(emailIn: string, codeIn: string): Promise<User> {
    if (!this.emailCodesOn()) throw new AccountError("Sign-in codes aren't on for this server.");
    const email = normalEmail(emailIn);
    const code = codeIn.replace(/\s+/g, "");
    const wrong = "That code is wrong or expired. Check the latest email, or ask for a new code.";
    // any-workspace: codes are for accounts, which are global. One statement counts the try and checks the code, so
    // two tries at once can't both get past the limit.
    const [c] = await this.db`
      update sign_in_codes set tries = tries + 1 where email = ${email} and expires_at > now() and tries < ${CODE_TRIES}
      returning code_hash, tries`;
    if (!c) throw new AccountError(wrong);
    const given = Buffer.from(sha256(code));
    if (!/^\d{6}$/.test(code) || !timingSafeEqual(given, Buffer.from(c.code_hash as string))) {
      if (Number(c.tries) >= CODE_TRIES) throw new AccountError("Too many wrong codes. Ask for a new one.");
      throw new AccountError(wrong);
    }
    // any-workspace: used once.
    const used = await this.db`delete from sign_in_codes where email = ${email} and code_hash = ${c.code_hash} returning email`;
    if (!used.length) throw new AccountError(wrong);
    // any-workspace: accounts are global; which workspace they work in is the session's business.
    const [row] = await this.db`select id, login, name, avatar_url, provider, email, role from users where provider = 'local' and subject = ${email}`;
    if (row) {
      if (this.cfg.workspaces === "one" && (await this.auth.workspaces.removedEverywhere(Number(row.id)))) throw new AccountError(REMOVED);
      await this.db`update users set last_login_at = now() where id = ${row.id}`;
      return this.auth.withAdmin(row as UserRow);
    }
    if (!this.signUpOpen()) throw new AccountError("Sign-up isn't open on this server. Ask an admin for an invite.");
    const d = (await this.seam.mayCreateAccount({ provider: "local", login: email, name: null, email, emailVerified: true }))!;
    if (!d.ok) throw new AccountError(d.reason);
    const one = this.cfg.workspaces === "one";
    if (one) await this.seam.check(FIRST_WORKSPACE, { kind: "member.add" });
    const user = await this.db.in(FIRST_WORKSPACE).begin(async (tx) => {
      const [u] = await tx`
        insert into users (provider, subject, login, name, email) values ('local', ${email}, ${email}, null, ${email})
        on conflict (provider, subject) do update set last_login_at = now()
        returning id, login, name, avatar_url, provider, email, role, (xmax = 0) as made`;
      if (one && u.made) await tx`insert into memberships (workspace_id, user_id) values (${FIRST_WORKSPACE}, ${u.id})`;
      return u as UserRow & { made: boolean };
    });
    if (user.made) {
      this.empty = false;
      this.seam.emit({ type: "account.created", userId: Number(user.id), email, provider: "local" });
      if (one) this.seam.emit({ type: "member.added", ws: FIRST_WORKSPACE, userId: Number(user.id), role: "member" });
    }
    const { made: _, ...rest } = user;
    return this.auth.withAdmin(rest);
  }

  private async makeResetLink(ws: WorkspaceId, userId: number, email: string, by: User | null) {
    // any-workspace: a password belongs to the account, so a new reset link replaces any other, wherever it was made.
    await this.db.any`update account_links set used_at = now() where kind = 'reset' and user_id = ${userId} and used_at is null`;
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
    await this.db.in(ws)`insert into account_links (workspace_id, token_hash, kind, email, role, user_id, created_by, expires_at)
                  values (${ws}, ${sha256(token)}, ${kind}, ${email}, ${role}, ${userId}, ${by?.id ?? null}, ${expires})`;
    const path = kind;
    return { link: `${this.cfg.appUrl}/${path}/${token}`, email, expires_at: expires };
  }

  private async findLink(token: string, kind: LinkKind) {
    if (!/^[A-Za-z0-9]{20,64}$/.test(token)) return null;
    // any-workspace: the link's token is the credential, and the link carries its workspace.
    const [l] = await this.db.any`
      select l.id, l.workspace_id, l.kind, l.email, l.role, l.user_id, u.name, w.name as workspace,
        exists (select 1 from users x where (x.provider = 'local' and x.subject = l.email) or lower(x.email) = l.email) as existing
      from account_links l join workspaces w on w.id = l.workspace_id left join users u on u.id = l.user_id
      where l.token_hash = ${sha256(token)} and l.kind = ${kind} and l.used_at is null and l.expires_at > now()`;
    return l
      ? {
          id: Number(l.id),
          ws: asWorkspace(l.workspace_id),
          kind: l.kind as LinkKind,
          email: l.email as string,
          role: l.role as Role,
          userId: l.user_id ? Number(l.user_id) : null,
          name: (l.name as string | null) ?? null,
          workspace: l.workspace as string,
          existing: !!l.existing,
        }
      : null;
  }

  /** What an open invite or reset link is for, or null if it's unknown, used or expired. */
  async readLink(token: string, kind: LinkKind): Promise<OpenLink | null> {
    const l = await this.findLink(token, kind);
    return l && { kind: l.kind, email: l.email, role: l.role, name: l.name, workspace: l.workspace, existing: l.existing };
  }

  /**
   * Uses an invite. For a new email it makes the account; for an email that already has one, the signed-in person
   * must be that account, and the invite adds its workspace to it. Returns the user to sign in.
   */
  async acceptInvite(token: string, input: { name: string; password: string }, signedIn: User | null = null): Promise<User & { joined?: WorkspaceId }> {
    const l = await this.findLink(token, "invite");
    if (!l) throw new AccountError("This invite link is unknown, used or expired. Ask for a new one.");
    if (l.existing) return this.joinWithAccount(l, signedIn);
    if (!this.cfg.localAccounts) throw new AccountError("Email and password accounts are turned off on this server (LOCAL_ACCOUNTS=off).");
    const { name, password } = this.cleanInput({ ...input, email: l.email });
    await this.seam.check(l.ws, { kind: "member.add" });
    const hash = await Bun.password.hash(password, HASH);
    const user = await this.db.in(l.ws).begin(async (tx) => {
      const used = await tx`update account_links set used_at = now() where id = ${l.id} and workspace_id = ${l.ws} and used_at is null returning id`;
      if (!used.length) return null;
      const [u] = await tx`
        insert into users (provider, subject, login, name, email, password_hash, role)
        values ('local', ${l.email}, ${l.email}, ${name}, ${l.email}, ${hash}, ${l.ws === FIRST_WORKSPACE ? l.role : "member"})
        on conflict (provider, subject) do nothing
        returning id, login, name, avatar_url, provider, email, role`;
      if (!u) throw new AccountError(`${l.email} already has an account. Sign in instead.`);
      await tx`insert into memberships (workspace_id, user_id, role) values (${l.ws}, ${u.id}, ${l.role})`;
      return u as UserRow;
    });
    if (!user) throw new AccountError("This invite link was just used. Sign in instead.");
    this.empty = false;
    this.seam.emit({ type: "account.created", userId: Number(user.id), email: l.email, provider: "local" });
    this.seam.emit({ type: "member.added", ws: l.ws, userId: Number(user.id), role: l.role });
    return this.auth.withAdmin(user);
  }

  /** An invite for an email that has an account: the signed-in person, if it's theirs, joins the workspace. */
  private async joinWithAccount(l: NonNullable<Awaited<ReturnType<Accounts["findLink"]>>>, signedIn: User | null): Promise<User & { joined: WorkspaceId }> {
    if (!signedIn) throw new AccountError(`Sign in as ${l.email} to join ${l.workspace}.`);
    // any-workspace: whether the signed-in account is the one the invite is for, by its email.
    const [mine] = await this.db`
      select 1 from users where id = ${signedIn.id} and ((provider = 'local' and subject = ${l.email}) or lower(email) = ${l.email})`;
    if (!mine) throw new AccountError(`This invite is for ${l.email}. Sign out, then sign in as ${l.email} to join ${l.workspace}.`);
    await this.seam.check(l.ws, { kind: "member.add" });
    const joined = await this.db.in(l.ws).begin(async (tx) => {
      const used = await tx`update account_links set used_at = now() where id = ${l.id} and workspace_id = ${l.ws} and used_at is null returning id`;
      if (!used.length) return false;
      await tx`
        insert into memberships (workspace_id, user_id, role) values (${l.ws}, ${signedIn.id}, ${l.role})
        on conflict (workspace_id, user_id) do update set role = excluded.role, removed_at = null`;
      return true;
    });
    if (!joined) throw new AccountError("This invite link was just used.");
    this.seam.emit({ type: "member.added", ws: l.ws, userId: signedIn.id, role: l.role });
    return { ...signedIn, joined: l.ws };
  }

  /** Uses a reset link: sets the new password and ends the account's other sessions. */
  async resetPassword(token: string, password: string): Promise<User> {
    const l = await this.findLink(token, "reset");
    if (!l || !l.userId) throw new AccountError("This reset link is unknown, used or expired. Ask an admin for a new one.");
    const bad = checkPassword(password, l.email);
    if (bad) throw new AccountError(bad);
    const hash = await Bun.password.hash(password, HASH);
    const user = await this.db.in(l.ws).begin(async (tx) => {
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
    await this.db.in(ws)`update account_links set used_at = now() where id = ${id} and workspace_id = ${ws} and kind = 'invite' and used_at is null`;
  }

  async pendingInvites(ws: WorkspaceId): Promise<PendingInvite[]> {
    const rows = await this.db.in(ws)`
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

  /** The workspace's people, owners first, then admins. */
  async people(ws: WorkspaceId): Promise<Person[]> {
    const rows = (await this.db.in(ws)`
      select u.id::int as id, u.login, u.name, u.avatar_url, u.provider, u.email, u.role, m.role as member_role, u.created_at, u.last_login_at
      from users u join memberships m on m.user_id = u.id and m.workspace_id = ${ws} and m.removed_at is null order by u.id`) as unknown as (UserRow & {
      member_role: WorkspaceRole;
      created_at: Date;
      last_login_at: Date;
    })[];
    const out: Person[] = [];
    for (const r of rows) {
      const by = await this.auth.adminBy(r);
      const role = effectiveRole(ws, r.member_role, by !== null);
      const adminBy = ws === FIRST_WORKSPACE && (by === "list" || by === "first") ? by : null;
      out.push({ id: r.id, login: r.login, name: r.name, email: r.email, provider: r.provider, role, adminBy, created_at: r.created_at, last_login_at: r.last_login_at });
    }
    return out.sort((a, b) => RANK[a.role] - RANK[b.role]);
  }

  /** People removed from the workspace, who an admin can add back. */
  async removedPeople(ws: WorkspaceId): Promise<RemovedPerson[]> {
    const rows = await this.db.in(ws)`
      select u.id::int as id, u.login, u.name, u.email, m.removed_at
      from users u join memberships m on m.user_id = u.id and m.workspace_id = ${ws} and m.removed_at is not null order by m.removed_at desc`;
    return rows as unknown as RemovedPerson[];
  }

  // ---------- changing people's roles, removing them ----------

  /**
   * Changes someone's role. Admins change admins and members; only an owner makes or changes an owner. The last
   * owner, and the last person who can manage people, keep their role. In the first workspace the role also sets
   * whether they are a server admin, except for admins the server's settings name, who stay admins.
   */
  async setRole(ws: WorkspaceId, actor: Actor, userId: number, roleIn: string): Promise<void> {
    const role = ROLES.find((r) => r === roleIn);
    if (!role) throw new AccountError("The role must be owner, admin or member.");
    await this.changePerson(ws, actor, userId, role);
  }

  /**
   * Removes someone from the workspace. Their sessions there end, so they lose access at their next request, and
   * every agent they connected to it (keys they made, agents they signed in) is revoked. Their pages stay.
   */
  async removePerson(ws: WorkspaceId, actor: Actor, userId: number): Promise<{ revoked: number }> {
    if (userId === actor.user.id) throw new AccountError("You can't remove yourself. Ask another admin.");
    const r = await this.changePerson(ws, actor, userId, null);
    this.seam.emit({ type: "member.removed", ws, userId });
    return r;
  }

  private async changePerson(ws: WorkspaceId, actor: Actor, userId: number, role: WorkspaceRole | null): Promise<{ revoked: number }> {
    if (!canManage(actor.role)) throw new AccountError("Only admins can change people's roles or remove them.");
    return this.db.in(ws).begin(async (tx) => {
      // One change to a workspace's people at a time, so two admins can't each remove the other.
      await tx`select id from workspaces where id = ${ws} for update`;
      const people = await this.people(ws);
      const p = people.find((x) => x.id === userId);
      if (!p) throw new AccountError("That person isn't in this workspace.");
      const who = p.name ?? p.login;
      if ((p.role === "owner" || role === "owner") && actor.role !== "owner") throw new AccountError("Only an owner can make, change or remove an owner.");
      if (p.adminBy && role !== "owner" && role !== "admin") {
        throw new AccountError(`${who} is an admin through ${SETTINGS_ADMIN[p.adminBy]}. Change that setting to change their role.`);
      }
      const others = people.filter((x) => x.id !== userId);
      if (p.role === "owner" && role !== "owner" && people.some((x) => x.role === "owner") && !others.some((x) => x.role === "owner")) {
        throw new AccountError(`${who} is the workspace's last owner. Make someone else an owner first.`);
      }
      if (canManage(p.role) && !(role && canManage(role)) && !others.some((x) => canManage(x.role))) {
        throw new AccountError(`${who} is the workspace's last admin. Make someone else an admin first.`);
      }
      // In the first workspace, the user row's role is the server-level admin and follows the workspace role.
      const serverRole = role && canManage(role) ? "admin" : "member";
      if (role) {
        await tx`update memberships set role = ${role} where workspace_id = ${ws} and user_id = ${userId}`;
        // any-workspace: the server-level role, which follows the first workspace's.
        if (ws === FIRST_WORKSPACE) await tx`update users set role = ${serverRole} where id = ${userId}`;
        return { revoked: 0 };
      }
      await tx`update memberships set removed_at = now() where workspace_id = ${ws} and user_id = ${userId}`;
      // any-workspace: the server-level role, which follows the first workspace's.
      if (ws === FIRST_WORKSPACE) await tx`update users set role = 'member' where id = ${userId}`;
      const keys = await tx`
        update api_keys set revoked_at = now() where workspace_id = ${ws} and created_by = ${userId} and revoked_at is null returning id`;
      const ids = keys.map((k: { id: number }) => k.id);
      // any-workspace: these keys were found in this workspace just above.
      if (ids.length) await tx`delete from oauth_tokens where key_id in ${tx(ids)}`;
      // any-workspace: whether the person still belongs to any workspace; the rest of this transaction sees them all.
      await seeEveryWorkspace(tx);
      const [still] = await tx`select 1 from memberships where user_id = ${userId} and removed_at is null limit 1`;
      // any-workspace: a session belongs to the person; with no workspace left they are signed out everywhere.
      if (!still) await tx`delete from sessions where user_id = ${userId}`;
      else await tx`update sessions set active_workspace_id = null where user_id = ${userId} and active_workspace_id = ${ws}`;
      return { revoked: ids.length };
    });
  }

  /** Adds a removed person back, as a member. */
  async addBack(ws: WorkspaceId, actor: Actor, userId: number): Promise<void> {
    if (!canManage(actor.role)) throw new AccountError("Only admins can add people back.");
    await this.seam.check(ws, { kind: "member.add" });
    const back = await this.db.in(ws)`
      update memberships set removed_at = null, role = 'member' where workspace_id = ${ws} and user_id = ${userId} and removed_at is not null returning user_id`;
    if (!back.length) throw new AccountError("That person wasn't removed from this workspace.");
    this.seam.emit({ type: "member.added", ws, userId, role: "member" });
  }
}
