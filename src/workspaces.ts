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
import { Seam } from "./extension.ts";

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

/** A workspace someone belongs to, with their role there. */
export type MyWorkspace = { id: WorkspaceId; slug: string; name: string; role: WorkspaceRole };

/** A refused change to a workspace, with a message for the person. Matched by name: the screens' build has its own copy. */
export class WorkspaceError extends Error {
  override name = "WorkspaceError";
}
export const isWorkspaceError = (e: unknown): e is WorkspaceError => e instanceof Error && e.name === "WorkspaceError";

const SLUG = /^[a-z0-9](?:-?[a-z0-9])*$/;
/** A workspace's address from its name: lowercase letters, digits and dashes. */
export const slugFrom = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "") || "workspace";

function cleanName(name: string): string {
  const n = name.trim().replace(/\s+/g, " ");
  if (!n) throw new WorkspaceError("Give the workspace a name.");
  if (n.length > 60) throw new WorkspaceError("Keep the name to 60 characters.");
  return n;
}

export class Workspaces {
  constructor(
    private db: Db,
    readonly seam: Seam = new Seam(),
  ) {}

  async get(ws: WorkspaceId): Promise<Workspace | null> {
    const [w] = await this.db.in(ws)`select id, slug, name, created_at from workspaces where id = ${ws}`;
    return w ? { ...w, id: asWorkspace(w.id) } : null;
  }

  /** Makes a workspace with `by` as its owner. Without a slug, one is made from the name, free of the others. */
  async create(input: { name: string; slug?: string }, by: number | null): Promise<Workspace> {
    const name = cleanName(input.name);
    const base = input.slug ?? slugFrom(name);
    for (let i = 1; ; i++) {
      const slug = i === 1 ? base : `${base.slice(0, 36)}-${i}`;
      // any-workspace: a new workspace has no id to name until it is made.
      const rows = await this.db.any`
        insert into workspaces (slug, name, created_by) values (${slug}, ${name}, ${by}) on conflict (slug) do nothing
        returning id, slug, name, created_at`;
      if (!rows.length) {
        if (input.slug) throw new WorkspaceError(`The address ${slug} is taken.`);
        continue;
      }
      const ws = asWorkspace(rows[0].id);
      this.seam.emit({ type: "workspace.created", ws, by });
      if (by !== null) await this.join(ws, by, "owner");
      return { ...rows[0], id: ws };
    }
  }

  /** Changes a workspace's name and address. */
  async rename(ws: WorkspaceId, input: { name: string; slug: string }): Promise<Workspace> {
    const name = cleanName(input.name);
    const slug = input.slug.trim().toLowerCase();
    if (slug.length < 2 || slug.length > 40 || !SLUG.test(slug)) throw new WorkspaceError("Use 2 to 40 lowercase letters, digits and dashes for the address, like design-team.");
    try {
      const [w] = await this.db.in(ws)`update workspaces set name = ${name}, slug = ${slug} where id = ${ws} returning id, slug, name, created_at`;
      if (!w) throw new WorkspaceError("That workspace doesn't exist.");
      return { ...w, id: asWorkspace(w.id) };
    } catch (e) {
      if (String((e as Error).message).includes("unique")) throw new WorkspaceError(`The address ${slug} is taken.`);
      throw e;
    }
  }

  /** The workspaces someone belongs to, by name. */
  async mine(userId: number): Promise<MyWorkspace[]> {
    // any-workspace: every workspace this person belongs to, for the switcher.
    const rows = await this.db.any`
      select w.id, w.slug, w.name, m.role from memberships m join workspaces w on w.id = m.workspace_id
      where m.user_id = ${userId} and m.removed_at is null order by lower(w.name), w.id`;
    return rows.map((r: { id: number; slug: string; name: string; role: WorkspaceRole }) => ({ ...r, id: asWorkspace(r.id) }));
  }

  /** Adds someone to a workspace. Someone already in it keeps their role. */
  async join(ws: WorkspaceId, userId: number, role: WorkspaceRole = "member"): Promise<void> {
    const added = await this.db.in(ws)`insert into memberships (workspace_id, user_id, role) values (${ws}, ${userId}, ${role}) on conflict do nothing returning user_id`;
    if (added.length) this.seam.emit({ type: "member.added", ws, userId, role });
  }

  async isMember(ws: WorkspaceId, userId: number): Promise<boolean> {
    const [m] = await this.db.in(ws)`select 1 from memberships where workspace_id = ${ws} and user_id = ${userId} and removed_at is null`;
    return !!m;
  }

  /**
   * The workspace a signed-in person works in, and their role there: the session's active one if they still belong
   * to it, else their first. Null when they belong to none now.
   * With `joinFirst` (a one-workspace server), someone who never belonged to any (signed in before workspaces)
   * joins the first workspace, as everyone who may sign in is its member.
   */
  async forPerson(userId: number, active: number | null, joinFirst = true): Promise<{ ws: WorkspaceId; role: WorkspaceRole } | null> {
    // any-workspace: the person's memberships, to pick the one they work in.
    const rows = await this.db.any`
      select workspace_id, role, removed_at from memberships where user_id = ${userId}
      order by removed_at is not null, (workspace_id = ${active ?? 0}) desc, workspace_id limit 1`;
    const m = rows[0];
    if (m && m.removed_at === null) return { ws: asWorkspace(m.workspace_id), role: m.role as WorkspaceRole };
    if (m || !joinFirst) return null;
    await this.join(FIRST_WORKSPACE, userId);
    return { ws: FIRST_WORKSPACE, role: "member" };
  }

  /** Whether someone was removed from every workspace they belonged to, so may not sign in. */
  async removedEverywhere(userId: number): Promise<boolean> {
    // any-workspace: about the person across all the workspaces they were in.
    const [r] = await this.db.any`
      select bool_and(removed_at is not null) as gone from memberships where user_id = ${userId}`;
    return r?.gone === true;
  }

  /**
   * A page's own workspace, if this person is a member of it. Null when the page doesn't exist or belongs to a
   * workspace they aren't in: both read as "not found".
   */
  async forPage(userId: number, id: string): Promise<WorkspaceId | null> {
    // any-workspace: finds which workspace the page is in, then checks the person belongs to it.
    const [row] = await this.db.any`
      select a.workspace_id from artifacts a join memberships m on m.workspace_id = a.workspace_id and m.user_id = ${userId} and m.removed_at is null
      where a.id = ${id.toLowerCase()}`;
    return row ? asWorkspace(row.workspace_id) : null;
  }
}
