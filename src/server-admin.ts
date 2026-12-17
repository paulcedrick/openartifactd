// The Server area: every workspace and person on the server, for its superadmins (User.superadmin), with an audit
// log of what they opened and exported. Read-only for now: it shows titles and addresses, never what a page says.
//
//   superadmin ──> /server screens ──> ServerAdmin ──> db.any (every workspace) ──┐
//                                          │                                    ├─> one screen
//                                          └──> extension.admin (columns, panels, lists) ──┘
//   opening a record, exporting ──> record() ──> admin_audit row + "admin.action" event
//
// Everyone else gets "Not found" from every address in it, so it can't be found by trying.

import type { Artifacts } from "./artifacts.ts";
import type { Auth, User, UserRow } from "./auth.ts";
import type { Db } from "./db.ts";
import type { AdminAction, AdminCell, AdminList, AdminPanel, AdminStat, Seam } from "./extension.ts";
import { monthOf, type Traffic } from "./traffic.ts";
import { asWorkspace, type WorkspaceId, type WorkspaceRole } from "./workspaces.ts";

/** Rows on one page of a list screen. */
export const ADMIN_PAGE = 50;
/** Rows in one export, at most. */
const EXPORT_MAX = 100_000;
const DAY = 86_400_000;

export type ServerOverview = {
  people: number;
  peopleThisMonth: number;
  workspaces: number;
  workspacesThisMonth: number;
  /** Pages, docs and decks. */
  items: number;
  storage: number;
  traffic: number;
  agents: number;
  /** The last 30 days, oldest first, in UTC. */
  days: { day: string; people: number; workspaces: number }[];
  newest: { id: number; name: string; owner: string | null; created_at: Date }[];
  /** From the extension. */
  extra: AdminStat[];
};

export type ServerWorkspace = {
  id: number;
  name: string;
  slug: string;
  /** The owner's email, or login without one. */
  owner: string | null;
  people: number;
  storage: number;
  /** Bytes the pages domain served for it this month. */
  traffic: number;
  items: number;
  agents: number;
  created_at: Date;
  /** The extension's columns, in order. */
  extra: AdminCell[];
};

export type ServerPerson = {
  id: number;
  login: string;
  name: string | null;
  email: string | null;
  provider: string;
  created_at: Date;
  last_login_at: Date;
  workspaces: { id: number; name: string; role: WorkspaceRole }[];
  /** Workspaces they were removed from. */
  removedFrom: number;
  /** Agents they connected that still work. */
  agents: number;
  superadmin: boolean;
};

export type WorkspaceRecord = {
  id: number;
  name: string;
  slug: string;
  created_at: Date;
  created_by: string | null;
  people: { id: number; login: string; name: string | null; email: string | null; role: WorkspaceRole }[];
  usage: { pages: number; docs: number; versions: number; storage: number; traffic: number; agents: number };
  /** Titles and addresses only, most recently changed first. */
  pages: { id: string; kind: string; title: string; project: string | null; updated_at: Date }[];
  panels: AdminPanel[];
};

export type AuditRow = { id: number; at: Date; who: string; action: AdminAction; target: string | null; ws: number | null; reason: string | null };

export type Paged<T> = { total: number; rows: T[] };

const like = (q: string | null | undefined) => (q?.trim() ? `%${q.trim().replace(/[\\%_]/g, "\\$&")}%` : null);
const utcMidnight = (t: number) => new Date(Math.floor(t / DAY) * DAY);
const json = <T>(v: unknown): T => (typeof v === "string" ? JSON.parse(v) : v) as T;
export const cellText = (c: AdminCell | undefined): string => (c === undefined ? "" : typeof c === "string" ? c : c.text);

export class ServerAdmin {
  constructor(
    private db: Db,
    private artifacts: Artifacts,
    private traffic: Traffic,
    private seam: Seam,
    private auth: Auth,
  ) {}

  async overview(now = Date.now()): Promise<ServerOverview> {
    await this.traffic.flush();
    const month = monthOf(new Date(now));
    const monthStart = new Date(`${month}T00:00:00Z`);
    const first = utcMidnight(now - 29 * DAY);
    const [[t], days, newest, extra] = await Promise.all([
      // any-workspace: totals across the server, for its superadmins.
      this.db.any`
        select
          (select count(*) from users)::int as people,
          (select count(*) from users where created_at >= ${monthStart})::int as people_month,
          (select count(*) from workspaces)::int as workspaces,
          (select count(*) from workspaces where created_at >= ${monthStart})::int as workspaces_month,
          (select count(*) from artifacts)::int as items,
          ((select coalesce(sum(total_bytes), 0) from versions) + (select coalesce(sum(size), 0) from doc_files))::float8 as storage,
          (select coalesce(sum(bytes), 0) from page_traffic where month = ${month}::date)::float8 as traffic,
          (select count(*) from api_keys where revoked_at is null)::int as agents`,
      // any-workspace: new people and workspaces per day across the server, for its superadmins.
      this.db.any`
        select d as day,
          (select count(*) from users where created_at >= d and created_at < d + interval '1 day')::int as people,
          (select count(*) from workspaces where created_at >= d and created_at < d + interval '1 day')::int as workspaces
        from generate_series(${first}::timestamptz, ${first}::timestamptz + interval '29 days', interval '1 day') d
        order by d`,
      // any-workspace: the newest workspaces on the server, for its superadmins.
      this.db.any`
        select w.id::int as id, w.name, w.created_at,
          (select coalesce(u.email, u.login) from memberships m join users u on u.id = m.user_id
            where m.workspace_id = w.id and m.role = 'owner' and m.removed_at is null order by m.created_at, u.id limit 1) as owner
        from workspaces w order by w.created_at desc, w.id desc limit 6`,
      this.extensionStats(),
    ]);
    return {
      people: t.people,
      peopleThisMonth: t.people_month,
      workspaces: t.workspaces,
      workspacesThisMonth: t.workspaces_month,
      items: t.items,
      storage: Number(t.storage),
      traffic: Number(t.traffic),
      agents: t.agents,
      days: (days as { day: Date; people: number; workspaces: number }[]).map((d) => ({ day: new Date(d.day).toISOString().slice(0, 10), people: d.people, workspaces: d.workspaces })),
      newest: newest as ServerOverview["newest"],
      extra,
    };
  }

  /** Every workspace, newest first, narrowed by name, address or owner. */
  async workspaces(opts: { q?: string | null; offset?: number; limit?: number } = {}): Promise<Paged<ServerWorkspace>> {
    await this.traffic.flush();
    const q = like(opts.q);
    const limit = Math.min(opts.limit ?? ADMIN_PAGE, 1000);
    const offset = Math.max(0, opts.offset ?? 0);
    // any-workspace: the Server area lists every workspace, for its superadmins.
    const rows = await this.db.any`
      with listed as (
        select w.id, w.name, w.slug, w.created_at,
          (select coalesce(u.email, u.login) from memberships m join users u on u.id = m.user_id
            where m.workspace_id = w.id and m.role = 'owner' and m.removed_at is null order by m.created_at, u.id limit 1) as owner
        from workspaces w
      ), page as (
        select l.*, count(*) over ()::int as total from listed l
        where ${q}::text is null or l.name ilike ${q} or l.slug ilike ${q} or l.owner ilike ${q}
        order by l.created_at desc, l.id desc limit ${limit} offset ${offset}
      )
      select p.id::int as id, p.name, p.slug, p.created_at, p.owner, p.total,
        (select count(*) from memberships m where m.workspace_id = p.id and m.removed_at is null)::int as people,
        (select count(*) from artifacts a where a.workspace_id = p.id)::int as items,
        (select count(*) from api_keys k where k.workspace_id = p.id and k.revoked_at is null)::int as agents,
        ((select coalesce(sum(total_bytes), 0) from versions v where v.workspace_id = p.id)
          + (select coalesce(sum(size), 0) from doc_files f where f.workspace_id = p.id))::float8 as storage,
        coalesce((select bytes from page_traffic t where t.workspace_id = p.id and t.month = ${monthOf()}::date), 0)::float8 as traffic
      from page p order by p.created_at desc, p.id desc`;
    const extra = await this.extensionColumns(rows.map((r: { id: number }) => asWorkspace(r.id)));
    return {
      total: rows[0]?.total ?? (offset ? (await this.workspaces({ q: opts.q, limit: 1 })).total : 0),
      rows: rows.map(({ total, ...r }: ServerWorkspace & { total: number }, i: number) => ({ ...r, storage: Number(r.storage), traffic: Number(r.traffic), extra: extra[i] ?? [] })),
    };
  }

  /** Every person, newest first, narrowed by name, login or email, with the workspaces they are in. */
  async people(opts: { q?: string | null; offset?: number; limit?: number } = {}): Promise<Paged<ServerPerson>> {
    const q = like(opts.q);
    const limit = Math.min(opts.limit ?? ADMIN_PAGE, 1000);
    const offset = Math.max(0, opts.offset ?? 0);
    // any-workspace: every person and the workspaces they belong to, for the server's superadmins.
    const rows = await this.db.any`
      with page as (
        select u.id, u.login, u.name, u.email, u.provider, u.role, u.avatar_url, u.created_at, u.last_login_at, count(*) over ()::int as total
        from users u
        where ${q}::text is null or u.login ilike ${q} or u.email ilike ${q} or u.name ilike ${q}
        order by u.created_at desc, u.id desc limit ${limit} offset ${offset}
      )
      select p.id::int as id, p.login, p.name, p.email, p.provider, p.role, p.avatar_url, p.created_at, p.last_login_at, p.total,
        coalesce((select json_agg(json_build_object('id', w.id, 'name', w.name, 'role', m.role) order by m.created_at, w.id)
          from memberships m join workspaces w on w.id = m.workspace_id where m.user_id = p.id and m.removed_at is null), '[]'::json) as workspaces,
        (select count(*) from memberships m where m.user_id = p.id and m.removed_at is not null)::int as removed_from,
        (select count(*) from api_keys k where k.created_by = p.id and k.revoked_at is null)::int as agents
      from page p order by p.created_at desc, p.id desc`;
    const out: ServerPerson[] = [];
    for (const r of rows) {
      out.push({
        id: r.id,
        login: r.login,
        name: r.name,
        email: r.email,
        provider: r.provider,
        created_at: r.created_at,
        last_login_at: r.last_login_at,
        workspaces: json<{ id: number; name: string; role: WorkspaceRole }[]>(r.workspaces).map((w) => ({ ...w, id: Number(w.id) })),
        removedFrom: r.removed_from,
        agents: r.agents,
        superadmin: (await this.auth.withAdmin(r as UserRow)).superadmin,
      });
    }
    return { total: rows[0]?.total ?? (offset ? (await this.people({ q: opts.q, limit: 1 })).total : 0), rows: out };
  }

  /** One workspace: who is in it, what it holds and its pages' titles. Null when there is no such workspace. */
  async workspace(ws: WorkspaceId): Promise<WorkspaceRecord | null> {
    const scoped = this.db.in(ws);
    const [w] = await scoped`
      select w.id::int as id, w.name, w.slug, w.created_at, coalesce(u.email, u.login) as created_by
      from workspaces w left join users u on u.id = w.created_by where w.id = ${ws}`;
    if (!w) return null;
    const [people, pages, usage, traffic, panels] = await Promise.all([
      scoped`
        select u.id::int as id, u.login, u.name, u.email, m.role from memberships m join users u on u.id = m.user_id
        where m.workspace_id = ${ws} and m.removed_at is null
        order by case m.role when 'owner' then 0 when 'admin' then 1 else 2 end, m.created_at, u.id`,
      scoped`
        select id, kind, title, project, updated_at from artifacts where workspace_id = ${ws}
        order by updated_at desc, id limit 200`,
      this.artifacts.usage(ws),
      this.traffic.thisMonth(ws),
      this.extensionPanels(ws),
    ]);
    return {
      ...(w as Pick<WorkspaceRecord, "id" | "name" | "slug" | "created_at" | "created_by">),
      people: people as WorkspaceRecord["people"],
      pages: pages as WorkspaceRecord["pages"],
      usage: { pages: usage.pages, docs: usage.docs, versions: usage.versions, storage: usage.bytes, traffic, agents: usage.agents },
      panels,
    };
  }

  /** What has been looked at and done in the Server area, newest first. */
  async audit(opts: { offset?: number; limit?: number } = {}): Promise<Paged<AuditRow>> {
    const limit = Math.min(opts.limit ?? ADMIN_PAGE, 1000);
    const offset = Math.max(0, opts.offset ?? 0);
    const [rows, [{ total }]] = await Promise.all([
      this.db`
        select id::int as id, at, who, action, target, workspace_id::int as ws, reason from admin_audit
        order by at desc, id desc limit ${limit} offset ${offset}`,
      this.db`select count(*)::int as total from admin_audit`,
    ]);
    return { total, rows: rows as AuditRow[] };
  }

  /** Writes one line to the audit log, and tells the extension. */
  async record(by: User, action: AdminAction, target: string | null, ws: WorkspaceId | null = null, reason: string | null = null): Promise<void> {
    await this.db`
      insert into admin_audit (user_id, who, action, target, workspace_id, reason)
      values (${by.id}, ${by.login}, ${action}, ${target}, ${ws}, ${reason})`;
    this.seam.emit({ type: "admin.action", by: by.id, who: by.login, action, target, ws });
  }

  // ----- the extension's parts -----

  /** The extension's list screen with this address, if it has one. */
  list(id: string): AdminList | null {
    return this.seam.adminLists.find((l) => l.id === id) ?? null;
  }

  /** The extension's columns' names, for the list's header. */
  get columnLabels(): string[] {
    return (this.seam.ext.admin?.workspaceColumns ?? []).map((c) => c.label);
  }

  /** The sidebar: the app's screens with their counts, then the extension's lists and links. */
  async nav(): Promise<{ workspaces: number; people: number; lists: { id: string; label: string; count: number | null }[]; links: { label: string; href: string }[] }> {
    // any-workspace: how many workspaces the server has, for its superadmins' sidebar.
    const [[c], lists] = await Promise.all([
      this.db.any`select (select count(*) from workspaces)::int as workspaces, (select count(*) from users)::int as people`,
      Promise.all(this.seam.adminLists.map(async (l) => ({ id: l.id, label: l.label, count: l.count ? await this.safe(`count of ${l.id}`, () => l.count!(), null) : null }))),
    ]);
    return { workspaces: c.workspaces, people: c.people, lists, links: this.seam.ext.admin?.links ?? [] };
  }

  private async extensionStats(): Promise<AdminStat[]> {
    const stats = this.seam.ext.admin?.stats;
    return stats ? this.safe("overview numbers", () => stats(), []) : [];
  }

  private async extensionPanels(ws: WorkspaceId): Promise<AdminPanel[]> {
    const panels = this.seam.ext.admin?.workspacePanels;
    return panels ? this.safe("workspace panels", () => panels(ws), []) : [];
  }

  /** One row of extra cells per workspace, in the order given. */
  private async extensionColumns(ids: WorkspaceId[]): Promise<AdminCell[][]> {
    const cols = this.seam.ext.admin?.workspaceColumns ?? [];
    if (!cols.length || !ids.length) return ids.map(() => []);
    const maps = await Promise.all(cols.map((c) => this.safe(`column ${c.label}`, () => c.cells(ids), new Map<WorkspaceId, AdminCell>())));
    return ids.map((id) => maps.map((m) => m.get(id) ?? ""));
  }

  /** An extension's part failing leaves its cells empty rather than the screen broken. */
  private async safe<T>(what: string, run: () => Promise<T>, fallback: T): Promise<T> {
    try {
      return await run();
    } catch (e) {
      console.error(`Extension: the Server area's ${what} failed:`, e);
      this.seam.error({ side: "server", error: e, where: { path: "/server", fn: what }, userId: null, ws: null });
      return fallback;
    }
  }

  // ----- exports -----

  /** A list screen as CSV: every row, not only the page on screen. */
  async csv(what: "workspaces" | "people" | "audit" | AdminList, q: string | null): Promise<string> {
    const lines: string[][] = [];
    const all = async <T>(page: (offset: number) => Promise<Paged<T>>, each: (r: T) => string[]) => {
      for (let offset = 0; offset < EXPORT_MAX; offset += 1000) {
        const p = await page(offset);
        for (const r of p.rows) lines.push(each(r));
        if (p.rows.length < 1000) break;
      }
    };
    if (what === "workspaces") {
      lines.push(["Workspace", "Address", "Id", "Owner", "People", "Storage (bytes)", "Traffic this month (bytes)", "Items", "Agents", "Created", ...this.columnLabels]);
      await all(
        (offset) => this.workspaces({ q, offset, limit: 1000 }),
        (w) => [w.name, w.slug, String(w.id), w.owner ?? "", String(w.people), String(w.storage), String(w.traffic), String(w.items), String(w.agents), iso(w.created_at), ...w.extra.map(cellText)],
      );
    } else if (what === "people") {
      lines.push(["Name", "Login", "Email", "Signs in with", "Workspaces", "Agents", "Joined", "Last seen", "Superadmin"]);
      await all(
        (offset) => this.people({ q, offset, limit: 1000 }),
        (p) => [p.name ?? "", p.login, p.email ?? "", p.provider, p.workspaces.map((w) => `${w.name} (${w.role})`).join("; "), String(p.agents), iso(p.created_at), iso(p.last_login_at), p.superadmin ? "yes" : ""],
      );
    } else if (what === "audit") {
      lines.push(["When", "Who", "Did", "To", "Workspace id", "Reason"]);
      await all(
        (offset) => this.audit({ offset, limit: 1000 }),
        (a) => [iso(a.at), a.who, a.action, a.target ?? "", a.ws === null ? "" : String(a.ws), a.reason ?? ""],
      );
    } else {
      let header: string[] | null = null;
      await all(
        async (offset) => {
          const p = await what.rows({ q, offset, limit: 1000 });
          header ??= p.columns;
          return { total: p.total, rows: p.rows };
        },
        (r) => r.map(cellText),
      );
      lines.unshift(header ?? (await what.rows({ q, offset: 0, limit: 1 })).columns);
    }
    return lines.map((l) => l.map(csvField).join(",")).join("\r\n") + "\r\n";
  }
}

const iso = (d: Date | string) => new Date(d).toISOString();

/**
 * One CSV field. Names and emails come from the people themselves, so a field a spreadsheet would read as a formula
 * (starting with =, +, - or @) gets a leading apostrophe and stays text.
 */
export function csvField(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
