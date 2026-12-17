// The extension: how a deployment adds rules and services to the app without changing it.
//
// Every part is optional, and without an extension the app behaves exactly as it does on its own: nothing is limited,
// sign-in follows the server's settings, nothing is emailed, and no extra routes or buttons appear. A deployment that
// wants more starts the app from its own entry file with `start({ extension })` (src/start.ts). See docs/extensions.md.

import type { Hono } from "hono";
import type { Identity, User } from "./auth.ts";
import type { WorkspaceId, WorkspaceRole } from "./workspaces.ts";
import type { UiContext } from "./web/context.ts";

/** Yes, or no with a reason the person reads: say what the limit is. */
export type Decision = { ok: true } | { ok: false; reason: string };

/** Something that adds to a workspace, asked about before it happens. */
export type LimitAction =
  /** Someone joins the workspace: an invite made or accepted, a person added back, a first sign-in. */
  | { kind: "member.add" }
  /** Files are stored for the workspace: a page version, a doc version, an image in a doc. */
  | { kind: "storage.add"; bytes: number }
  /**
   * The pages domain is about to send one of the workspace's published pages or files to a browser or an agent.
   * Asked on every request, so answer from memory (Services.traffic.thisMonth is). Refused, the visitor gets the
   * reason instead of the page.
   */
  | { kind: "traffic.serve"; bytes: number };

/** A line on the usage screen: what is used of what is allowed. A null limit reads "no limit". */
export type LimitLine = { label: string; used: number; limit: number | null; unit?: "bytes" };
export type LimitSummary = { title?: string; lines: LimitLine[] };

export type Limits = {
  /** May this workspace do this now? Asked before the change; a refusal stops it with the reason. */
  check(ws: WorkspaceId, action: LimitAction): Promise<Decision>;
  /** Versions older than this many days are hidden, not deleted. The latest version always shows. Null: all of them. */
  historyDays?(ws: WorkspaceId): Promise<number | null>;
  /** Shown on the usage screen. */
  describe?(ws: WorkspaceId): Promise<LimitSummary | null>;
};

/** Someone who would get an account: from GitHub or OIDC, or the sign-up screen. */
export type Applicant = { provider: Identity["provider"]; login: string; name: string | null; email: string | null; emailVerified: boolean };

export type Signup = {
  /**
   * Asked when the server's own sign-in settings don't let someone in: GitHub or OIDC sign-in with no allow-list
   * match, and the sign-up screen. Someone who already has an account here is let in without asking.
   */
  mayCreateAccount(who: Applicant): Promise<Decision>;
  /** Shows a sign-up screen for email and password accounts. Needs a mailer: the email is checked with a link. */
  openSignUp?: boolean;
  /** Asked before someone makes a workspace (WORKSPACES=many). Default: anyone signed in may. */
  mayCreateWorkspace?(user: User): Promise<Decision>;
};

/** An email the app sends. `link` is the one thing to click; `text` says the rest, ready to send as it is. */
export type Mail = {
  kind: "invite" | "reset" | "signup" | "account-exists" | "code";
  subject: string;
  text: string;
  link: string;
  /** The workspace an invite is to. */
  workspace?: string;
  /** A sign-in code: what to type, also in `text`. `link` opens the code form with it filled in. */
  code?: string;
};
export type Mailer = { send(to: string, mail: Mail): Promise<void> };

/** Told after something happened. Never asked: what it returns or throws doesn't change anything. */
export type CoreEvent =
  | { type: "account.created"; userId: number; email: string | null; provider: Identity["provider"] }
  | { type: "workspace.created"; ws: WorkspaceId; by: number | null }
  | { type: "workspace.deleted"; ws: WorkspaceId }
  | { type: "member.added"; ws: WorkspaceId; userId: number; role: WorkspaceRole }
  | { type: "member.removed"; ws: WorkspaceId; userId: number }
  /** Pages, versions or files were added or deleted. */
  | { type: "usage.changed"; ws: WorkspaceId }
  /**
   * A superadmin did something in the Server area (src/server-admin.ts), as written to its audit log: to send it
   * somewhere off the server too.
   */
  | { type: "admin.action"; by: number; who: string; action: AdminAction; target: string | null; ws: WorkspaceId | null };

/** What the Server area's audit log records. */
export type AdminAction = "workspace.open" | "export";

/**
 * Something broke that nobody planned for: an error the app didn't expect, on the server or in a browser showing the
 * app. Refusals (limits, wrong passwords, a taken name) aren't errors and aren't reported.
 */
export type ErrorReport = {
  /**
   * `server`: a request to the app or a screen's data failed. `browser`: the app's screens failed in someone's
   * browser, which sent it to the app (only while the extension has onError).
   */
  side: "server" | "browser";
  /** What was thrown. From a browser it's an Error rebuilt from what the browser sent: name, message and stack. */
  error: unknown;
  /**
   * Server: the request (method and path, never the query or the body) and, for a screen's data, its server function.
   * Browser: the screen's path, without the query.
   */
  where: { method?: string; path: string; fn?: string };
  /** Who was signed in, by id; never their name or email. */
  userId: number | null;
  ws: WorkspaceId | null;
  /** Browser only: the browser's user-agent. */
  userAgent?: string | null;
};

/** The app's services, for extra routes. */
export type Services = UiContext["svc"];

/** What an extra route's context holds: the signed-in person, their workspace and role, as the app's own routes see them. */
export type AppEnv = { Variables: { user: User | null; ws: WorkspaceId | null; role: WorkspaceRole | null } };

export type Links = {
  /** Where "Upgrade" leads, on the usage screen and next to a refusal. Without it the button doesn't show. */
  upgrade?: (ws: WorkspaceId) => string;
  /** Where "Billing" leads, for the workspace's owners and admins. */
  billing?: (ws: WorkspaceId) => string;
  /** Shown under the sign-in and sign-up forms. */
  terms?: string;
  privacy?: string;
};

/**
 * A value in the Server area's tables and panels: text, or text with a tone (shown as a coloured label) and a link.
 */
export type AdminCell = string | { text: string; tone?: "good" | "warn" | "bad" | "muted"; href?: string };

/** A number on the Server area's overview, next to the app's own. */
export type AdminStat = { label: string; value: string; note?: string };

/** A column the extension adds to the Server area's workspaces list, and its CSV export. */
export type AdminColumn = {
  label: string;
  /** The cell for each of these workspaces (one page of the list at a time). A workspace left out shows empty. */
  cells(ws: WorkspaceId[]): Promise<Map<WorkspaceId, AdminCell>>;
};

/** A box of label and value lines in a workspace's record, with links (to a payments dashboard, say). */
export type AdminPanel = { title: string; lines: { label: string; value: AdminCell }[]; links?: { label: string; href: string }[] };

/** A list screen of the extension's own in the Server area, such as a waitlist: a table, searchable and exported as CSV. */
export type AdminList = {
  /** Its address, /server/<id>: lowercase letters, digits and dashes, and not one of the app's own (see Seam). */
  id: string;
  label: string;
  /** A line under the title. */
  description?: string;
  /** Shown next to its name in the sidebar. */
  count?(): Promise<number>;
  /** One page of rows, newest first, narrowed by what was typed in the search box (null: nothing). */
  rows(q: { q: string | null; offset: number; limit: number }): Promise<{ total: number; columns: string[]; rows: AdminCell[][] }>;
};

/**
 * What the extension adds to the Server area, the superadmins' view of every workspace and person. The app shows it
 * with its own screens; the extension only gives the data.
 */
export type Admin = {
  /** Numbers for the overview: paying workspaces, say. */
  stats?(): Promise<AdminStat[]>;
  workspaceColumns?: AdminColumn[];
  /** Boxes in a workspace's record. */
  workspacePanels?(ws: WorkspaceId): Promise<AdminPanel[]>;
  lists?: AdminList[];
  /** Under "Elsewhere" in the Server area's sidebar: the deployment's own tools, such as an error tracker. */
  links?: { label: string; href: string }[];
};

export type Extension = {
  /** For the log. */
  name?: string;
  limits?: Limits;
  signup?: Signup;
  /**
   * Ways to sign in besides passwords and the server's GitHub or OIDC settings. `emailCodes` lets people with an email
   * account sign in with a code sent to their address (needs a mailer); with sign-up open, a code makes the account.
   */
  signIn?: { emailCodes?: boolean };
  mailer?: Mailer;
  onEvent?: (e: CoreEvent) => void | Promise<void>;
  /**
   * Told about errors nobody planned for (ErrorReport), to send them to an error tracker. The app still logs server
   * errors as before. With it, the app's screens also send their own errors from the browser to the app. Like
   * onEvent, it isn't awaited and what it throws changes nothing.
   */
  onError?: (r: ErrorReport) => void | Promise<void>;
  /** Extra routes, mounted after the app's own and before the screens, so they can't replace an app route. */
  routes?: (app: Hono<AppEnv>, services: Services) => void;
  links?: Links;
  /** Adds to the Server area: overview numbers, workspace columns and record panels, list screens, links. */
  admin?: Admin;
  /**
   * A folder of the extension's own migrations, named and numbered like the app's (0001_what.sql), applied after the
   * app's and recorded in extension_migrations. Same rules: only add, so the release before still runs.
   */
  migrations?: URL;
};

/** A refused action, with the reason and where to raise the limit. Matched by name: the screens' build has its own copy. */
export class LimitError extends Error {
  override name = "LimitError";
  readonly status = 403;
  constructor(
    message: string,
    readonly upgrade: string | null,
  ) {
    super(message);
  }
}
export const isLimitError = (e: unknown): e is LimitError => e instanceof Error && e.name === "LimitError";

/** Addresses in the Server area that are the app's own, so an extension's list can't take them. */
const RESERVED_ADMIN_IDS = new Set(["workspaces", "people", "audit", "export"]);
const ADMIN_LIST_ID = /^[a-z0-9](?:-?[a-z0-9])*$/;

/** The extension as the app uses it: each part with its default when it's missing. */
export class Seam {
  constructor(
    readonly ext: Extension = {},
    private log: (msg: string, e: unknown) => void = (msg, e) => console.error(msg, e),
  ) {}

  /** Throws a LimitError when the extension refuses. Without limits, always allowed. */
  async check(ws: WorkspaceId, action: LimitAction): Promise<void> {
    const limits = this.ext.limits;
    if (!limits) return;
    const d = await limits.check(ws, action);
    if (!d.ok) throw new LimitError(d.reason, this.upgrade(ws));
  }

  /** Versions created before this are hidden. Null: none are. */
  async historyCutoff(ws: WorkspaceId): Promise<Date | null> {
    const days = (await this.ext.limits?.historyDays?.(ws)) ?? null;
    return days === null ? null : new Date(Date.now() - days * 86_400_000);
  }

  async describe(ws: WorkspaceId): Promise<LimitSummary | null> {
    return (await this.ext.limits?.describe?.(ws)) ?? null;
  }

  upgrade(ws: WorkspaceId): string | null {
    return this.ext.links?.upgrade?.(ws) ?? null;
  }

  billing(ws: WorkspaceId): string | null {
    return this.ext.links?.billing?.(ws) ?? null;
  }

  /** Tells the extension, without waiting for it or letting its errors reach the caller. */
  emit(e: CoreEvent): void {
    const on = this.ext.onEvent;
    if (!on) return;
    try {
      void Promise.resolve(on(e)).catch((err) => this.log(`Extension: onEvent failed for ${e.type}:`, err));
    } catch (err) {
      this.log(`Extension: onEvent failed for ${e.type}:`, err);
    }
  }

  /** Whether the extension wants errors: the screens send theirs from the browser only then. */
  get reportsErrors(): boolean {
    return !!this.ext.onError;
  }

  /** Hands an unexpected error to the extension, without waiting for it or letting its errors reach the caller. */
  error(r: ErrorReport): void {
    const on = this.ext.onError;
    if (!on) return;
    try {
      void Promise.resolve(on(r)).catch((err) => this.log("Extension: onError failed:", err));
    } catch (err) {
      this.log("Extension: onError failed:", err);
    }
  }

  get mailer(): Mailer | null {
    return this.ext.mailer ?? null;
  }

  /** Sends an email; false when there is no mailer or it failed (logged), so the caller falls back to showing the link. */
  async mail(to: string, mail: Mail): Promise<boolean> {
    if (!this.ext.mailer) return false;
    try {
      await this.ext.mailer.send(to, mail);
      return true;
    } catch (e) {
      this.log(`Extension: couldn't send the ${mail.kind} email:`, e);
      return false;
    }
  }

  /** Whether someone the sign-in settings refused may make an account anyway. */
  async mayCreateAccount(who: Applicant): Promise<Decision | null> {
    return this.ext.signup ? this.ext.signup.mayCreateAccount(who) : null;
  }

  async mayCreateWorkspace(user: User): Promise<Decision> {
    return (await this.ext.signup?.mayCreateWorkspace?.(user)) ?? { ok: true };
  }

  /** The sign-up screen shows when the extension opens it, email and password accounts are on, and mail can check the email. */
  signUpOpen(localAccounts: boolean): boolean {
    return localAccounts && !!this.ext.signup?.openSignUp && !!this.ext.mailer;
  }

  /** Sign-in by an emailed code: the extension turns it on, email accounts are on, and there is a mailer to send it. */
  emailCodes(localAccounts: boolean): boolean {
    return localAccounts && !!this.ext.signIn?.emailCodes && !!this.ext.mailer;
  }

  /** The extension's list screens in the Server area, leaving out any whose address is taken or malformed. */
  get adminLists(): AdminList[] {
    return (this.ext.admin?.lists ?? []).filter((l) => ADMIN_LIST_ID.test(l.id) && !RESERVED_ADMIN_IDS.has(l.id));
  }

  get terms(): string | null {
    return this.ext.links?.terms ?? null;
  }
  get privacy(): string | null {
    return this.ext.links?.privacy ?? null;
  }
}
