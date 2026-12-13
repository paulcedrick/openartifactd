// Workspaces: the unit that owns pages, docs, agents, upload links and invites.
//
// A server has one workspace to begin with (id 1), and every person who may sign in is a member of it. Every
// service method that reads or writes a workspace's data takes the workspace as its first argument, as a
// WorkspaceId, so it can't be left out or swapped for some other number.
//
// How a request finds its workspace:
// - a person on a list screen: the session's active workspace, or their first one;
// - a person opening one page by id (the viewer, a doc's images, live editing): the page's own workspace, when they
//   are a member of it, else the page doesn't exist for them;
// - an agent with a key or a sign-in token: the key's workspace, fixed when the key was made;
// - one-time links (uploads, invites): the workspace stored on the link.

import type { Db } from "./db.ts";

declare const brand: unique symbol;
/** A workspace's id. Only made from a database row or a constant, never from a request. */
export type WorkspaceId = number & { readonly [brand]: "WorkspaceId" };

/** The server's first workspace, which everything from before workspaces belongs to. */
export const FIRST_WORKSPACE = 1 as WorkspaceId;

/** For ids read from the database. */
export const asWorkspace = (id: number | string | bigint): WorkspaceId => Number(id) as WorkspaceId;

export type WorkspaceRole = "owner" | "admin" | "member";

/** Owners and admins manage the workspace's people and may revoke any of its agents. Members publish and read. */
export const canManage = (role: WorkspaceRole): boolean => role === "owner" || role === "admin";

/** Someone's role in a workspace, counting server admins as admins of the first workspace. */
export const effectiveRole = (ws: WorkspaceId, role: WorkspaceRole, serverAdmin: boolean): WorkspaceRole =>
  serverAdmin && ws === FIRST_WORKSPACE && role === "member" ? "admin" : role;

export type Workspace = { id: WorkspaceId; slug: string; name: string; created_at: Date };

export class Workspaces {
  constructor(private db: Db) {}

  async get(ws: WorkspaceId): Promise<Workspace | null> {
    const [w] = await this.db`select id, slug, name, created_at from workspaces where id = ${ws}`;
    return w ? { ...w, id: asWorkspace(w.id) } : null;
  }

  /** Makes a workspace with `by` as its owner. */
  async create(input: { name: string; slug: string }, by: number | null): Promise<Workspace> {
    const [w] = await this.db`
      insert into workspaces (slug, name, created_by) values (${input.slug}, ${input.name}, ${by})
      returning id, slug, name, created_at`;
    const ws = asWorkspace(w.id);
    if (by !== null) await this.join(ws, by, "owner");
    return { ...w, id: ws };
  }

  /** Adds someone to a workspace. Someone already in it keeps their role. */
  async join(ws: WorkspaceId, userId: number, role: WorkspaceRole = "member"): Promise<void> {
    await this.db`insert into memberships (workspace_id, user_id, role) values (${ws}, ${userId}, ${role}) on conflict do nothing`;
  }

  async isMember(ws: WorkspaceId, userId: number): Promise<boolean> {
    const [m] = await this.db`select 1 from memberships where workspace_id = ${ws} and user_id = ${userId} and removed_at is null`;
    return !!m;
  }

  /**
   * The workspace a signed-in person works in, and their role there: the session's active one if they still belong
   * to it, else their first. Null when they were removed from every workspace they were in.
   * On a one-workspace server, someone who never belonged to any (signed in before workspaces, or added by the
   * release before this one during an update) joins the first workspace, as everyone who may sign in is its member.
   */
  async forPerson(userId: number, active: number | null): Promise<{ ws: WorkspaceId; role: WorkspaceRole } | null> {
    const rows = await this.db`
      select workspace_id, role, removed_at from memberships where user_id = ${userId}
      order by removed_at is not null, (workspace_id = ${active ?? 0}) desc, workspace_id limit 1`;
    const m = rows[0];
    if (m && m.removed_at === null) return { ws: asWorkspace(m.workspace_id), role: m.role as WorkspaceRole };
    if (m) return null;
    await this.join(FIRST_WORKSPACE, userId);
    return { ws: FIRST_WORKSPACE, role: "member" };
  }

  /** Whether someone was removed from every workspace they belonged to, so may not sign in. */
  async removedEverywhere(userId: number): Promise<boolean> {
    // any-workspace: about the person across all the workspaces they were in.
    const [r] = await this.db`
      select bool_and(removed_at is not null) as gone from memberships where user_id = ${userId}`;
    return r?.gone === true;
  }

  /**
   * A page's own workspace, if this person is a member of it. Null when the page doesn't exist or belongs to a
   * workspace they aren't in: both read as "not found".
   */
  async forPage(userId: number, id: string): Promise<WorkspaceId | null> {
    // any-workspace: finds which workspace the page is in, then checks the person belongs to it.
    const [row] = await this.db`
      select a.workspace_id from artifacts a join memberships m on m.workspace_id = a.workspace_id and m.user_id = ${userId} and m.removed_at is null
      where a.id = ${id.toLowerCase()}`;
    return row ? asWorkspace(row.workspace_id) : null;
  }
}
