import type { Artifacts } from "../artifacts.ts";
import type { Memory } from "../memory.ts";
import type { Docs } from "../docs.ts";
import type { Decks } from "../decks.ts";
import type { Auth, User } from "../auth.ts";
import type { Accounts, OpenLink } from "../accounts.ts";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import type { Updates } from "../updates.ts";
import type { Installer } from "../installer.ts";
import type { Storage } from "../storage.ts";
import type { MyWorkspace, WorkspaceId, WorkspaceRole, Workspaces } from "../workspaces.ts";
import type { Seam } from "../extension.ts";
import type { Traffic } from "../traffic.ts";
import type { ServerAdmin } from "../server-admin.ts";

/**
 * What the Hono app (src/app.tsx) hands to every UI request after its own middleware ran:
 * the signed-in user and the app's services. Server functions read it from their context.
 */
export type UiContext = {
  user: User | null;
  /** The workspace the signed-in person's session works in; null when nobody is signed in. */
  ws: WorkspaceId | null;
  /** Their role in that workspace. */
  role: WorkspaceRole | null;
  /** With many workspaces: every workspace the signed-in person belongs to, for the header's switcher. */
  workspaces?: MyWorkspace[];
  svc: { cfg: Config; db: Db; storage: Storage; artifacts: Artifacts; docs: Docs; decks: Decks; auth: Auth; accounts: Accounts; workspaces: Workspaces; updates: Updates; installer: Installer; seam: Seam; traffic: Traffic; serverAdmin: ServerAdmin; memory: Memory };
  /** A refused sign-in, shown once on the sign-in page. */
  loginError?: string;
  /** First-run setup, an invite or a password reset: forms that work before anyone is signed in. */
  account?: AccountPage;
  /** The MCP sign-in consent page: the app asking, or why the request was refused. */
  oauth?: {
    error: string | null;
    /** What the app calls itself. */
    client: string | null;
    /** Where the browser goes after Allow, so people can tell a local app from a website. */
    redirectHost: string | null;
    /** Suggested agent name. */
    agent: string;
    /** With many workspaces and more than one to pick: which the agent works in, the session's first. */
    workspaces?: { id: number; name: string }[];
    /** Hidden fields the form posts back. */
    fields: Record<string, string>;
  };
};

export type AccountPage =
  | { page: "setup"; /** The code is the SETUP_CODE setting, so it isn't in the log. */ fromSetting: boolean; code: string; name?: string; email?: string; error?: string }
  | { page: "invite" | "reset"; token: string; link: OpenLink | null; name?: string; error?: string; /** Who is signed in, if anyone. */ you?: string | null }
  /** With a mailer: asking for a reset link, and having sent it (`sent`, said the same whether or not the account exists). */
  | { page: "forgot"; email?: string; sent?: boolean; error?: string }
  /** Sign-up opened by the extension: the email, then "check your email". */
  | { page: "signup"; email?: string; sent?: boolean; error?: string }
  /** The emailed sign-up link: a name and a password. `email` is null when the link is unknown, used or expired. */
  | { page: "finish-signup"; token: string; email: string | null; name?: string; error?: string }
  /** An emailed sign-in code: typing it in. `sent` right after asking (said the same whether or not the address can sign in). */
  | { page: "code"; email: string; code?: string; next: string; sent?: boolean; error?: string };

/** Renders one UI request: a page or a server function call. */
export type Ui = (request: Request, context: UiContext) => Response | Promise<Response>;

declare module "@tanstack/react-start" {
  interface Register {
    server: { requestContext: UiContext };
  }
}
