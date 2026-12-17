// The Server area (src/server-admin.ts): every workspace and person on the server, for its superadmins only, with an
// audit log of every record opened and every export.
//
// The world: ADMIN_USERS names "boss". Ola owns workspace "Northwind" and has the admin role on the server (as an
// admin of the first workspace would), but isn't on the list. Kim is a member of Northwind and owns "Harbor".
// Northwind has a page whose text says "kiwi"; nothing in the Server area may show that text.

import { afterEach, expect, test } from "bun:test";
import { callScreen, json, screenResult, setup } from "./helpers.ts";
import type { CoreEvent, Extension } from "../src/extension.ts";
import { Workspaces, type WorkspaceId } from "../src/workspaces.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function world(extension?: Extension) {
  const t = await setup({ WORKSPACES: "many", ADMIN_USERS: "boss" }, { extension });
  cleanups.push(() => t.app.docs.close());
  const workspaces = new Workspaces(t.db);
  const boss = await t.session("boss", { subject: "1", email: "boss@example.com" });
  const ola = await t.session("ola", { subject: "2", email: "ola@northwind.test" });
  const kim = await t.session("kim", { subject: "3", email: "kim@harbor.test" });
  const id = async (login: string) => Number((await t.db`select id from users where login = ${login}`)[0].id);
  await t.db`update users set role = 'admin' where login = 'ola'`;
  const northwind = await workspaces.create({ name: "Northwind" }, await id("ola"));
  await workspaces.join(northwind.id, await id("kim"));
  const harbor = await workspaces.create({ name: "Harbor" }, await id("kim"));
  const key = (await t.auth.createKey(northwind.id, "olas-agent", await id("ola"))).key;
  const page = (await (await t.req("/api/artifacts", json({ title: "Launch plan", html: "<h1>kiwi secret</h1>" }, key))).json()) as { id: string };
  const screen = <T = Record<string, unknown>>(cookie: string, name: string, data?: unknown) => callScreen(t.req, name, cookie, data).then((r) => screenResult<T>(r));
  const page_ = (cookie: string, path: string) => t.req(path, { headers: { cookie } });
  return { ...t, boss, ola, kim, northwind: northwind.id, harbor: harbor.id, page: page.id, screen, get: page_ };
}

type List<T> = { list: { total: number; rows: T[] } };
type WsRow = { id: number; name: string; owner: string | null; people: number; items: number; agents: number; storage: number; extra: unknown[] };
type PersonRow = { login: string; workspaces: { id: number; name: string; role: string }[]; superadmin: boolean };

test("only superadmins get into the Server area; to everyone else every address in it is Not found", async () => {
  const w = await world();
  // Ola is a server admin by role, but ADMIN_USERS doesn't name her: no Server area.
  for (const cookie of [w.ola, w.kim]) {
    for (const path of ["/server", "/server/workspaces", "/server/people", "/server/audit", "/server/waitlist"]) {
      const res = await w.get(cookie, path);
      expect([path, res.status]).toEqual([path, 404]);
      expect(await res.text()).not.toContain("Export CSV");
    }
    expect((await w.get(cookie, "/server/export/people")).status).toBe(404);
    expect(await w.screen(cookie, "serverWorkspacesData", {})).toHaveProperty("thrown");
    expect(await w.screen(cookie, "openServerWorkspace", { id: w.northwind })).toHaveProperty("thrown");
  }
  expect(((await w.screen(w.ola, "shellData")) as { user: { admin: boolean; superadmin: boolean } }).user).toMatchObject({ admin: true, superadmin: false });
  // Nothing they tried was written to the audit log.
  expect(await w.db`select * from admin_audit`).toEqual([]);

  const ok = await w.get(w.boss, "/server/workspaces");
  expect(ok.status).toBe(200);
  expect(await ok.text()).toContain("Export CSV");
  expect(((await w.screen(w.boss, "shellData")) as { user: { superadmin: boolean } }).user.superadmin).toBe(true);
});

test("without ADMIN_USERS, every server admin is a superadmin", async () => {
  const t = await setup({ WORKSPACES: "many" });
  cleanups.push(() => t.app.docs.close());
  const first = await t.session("first", { subject: "1" });
  const second = await t.session("second", { subject: "2" });
  expect((await t.req("/server", { headers: { cookie: first } })).status).toBe(200);
  expect((await t.req("/server", { headers: { cookie: second } })).status).toBe(404);
});

test("the lists show every workspace and person, whatever workspace they're in, and search narrows them", async () => {
  const w = await world();
  const ws = (await w.screen<List<WsRow>>(w.boss, "serverWorkspacesData", {})) as List<WsRow>;
  const north = ws.list.rows.find((r) => r.name === "Northwind")!;
  expect(north).toMatchObject({ owner: "ola@northwind.test", people: 2, items: 1, agents: 1 });
  expect(north.storage).toBeGreaterThan(0);
  expect(ws.list.rows.find((r) => r.name === "Harbor")).toMatchObject({ owner: "kim@harbor.test", people: 1, items: 0 });
  expect(ws.list.total).toBe(3); // with the first workspace

  const narrowed = (await w.screen<List<WsRow>>(w.boss, "serverWorkspacesData", { q: "harbor.test" })) as List<WsRow>;
  expect(narrowed.list.rows.map((r) => r.name)).toEqual(["Harbor"]);

  const people = (await w.screen<List<PersonRow>>(w.boss, "serverPeopleData", {})) as List<PersonRow>;
  const kim = people.list.rows.find((p) => p.login === "kim")!;
  expect(kim.workspaces).toEqual([
    { id: Number(w.northwind), name: "Northwind", role: "member" },
    { id: Number(w.harbor), name: "Harbor", role: "owner" },
  ]);
  expect(people.list.rows.filter((p) => p.superadmin).map((p) => p.login)).toEqual(["boss"]);
  const one = (await w.screen<List<PersonRow>>(w.boss, "serverPeopleData", { q: "northwind" })) as List<PersonRow>;
  expect(one.list.rows.map((p) => p.login)).toEqual(["ola"]);
});

test("opening a workspace's record shows its people and page titles, never what a page says, and is logged", async () => {
  const events: CoreEvent[] = [];
  const w = await world({ onEvent: (e) => void events.push(e) });
  const res = await callScreen(w.req, "openServerWorkspace", w.boss, { id: w.northwind });
  const body = await res.text();
  expect(body).toContain("Launch plan");
  expect(body).toContain(w.page);
  expect(body).not.toContain("kiwi");
  const r = (await w.screen<{ record: { people: { login: string; role: string }[]; usage: { pages: number } } }>(w.boss, "openServerWorkspace", { id: w.northwind })) as {
    record: { people: { login: string; role: string }[]; usage: { pages: number } };
  };
  expect(r.record.people.map((p) => [p.login, p.role])).toEqual([
    ["ola", "owner"],
    ["kim", "member"],
  ]);
  expect(r.record.usage.pages).toBe(1);

  const log = await w.db`select who, action, target, workspace_id::int as ws from admin_audit order by id`;
  expect(log).toEqual([
    { who: "boss", action: "workspace.open", target: `Northwind (#${w.northwind})`, ws: Number(w.northwind) },
    { who: "boss", action: "workspace.open", target: `Northwind (#${w.northwind})`, ws: Number(w.northwind) },
  ]);
  expect(events.filter((e) => e.type === "admin.action")).toContainEqual({ type: "admin.action", by: expect.any(Number), who: "boss", action: "workspace.open", target: `Northwind (#${w.northwind})`, ws: w.northwind as WorkspaceId });
  const audit = (await w.screen<List<{ who: string; action: string }>>(w.boss, "serverAuditData", {})) as List<{ who: string; action: string }>;
  expect(audit.list.total).toBe(2);

  expect(await w.screen(w.boss, "openServerWorkspace", { id: 9999 })).toEqual({ error: "That workspace doesn't exist." });
});

test("exports are CSV of every row, safe to open in a spreadsheet, and logged", async () => {
  const w = await world();
  await w.db`update users set name = '=HYPERLINK("http://evil.test")' where login = 'kim'`;
  const res = await w.get(w.boss, "/server/export/people?q=kim");
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/csv");
  expect(res.headers.get("content-disposition")).toContain("people");
  const lines = (await res.text()).trim().split("\r\n");
  expect(lines[0]).toStartWith("Name,Login,Email");
  expect(lines).toHaveLength(2);
  // A spreadsheet must show the name, not run it.
  expect(lines[1]).toStartWith(`"'=HYPERLINK(""http://evil.test"")",kim,kim@harbor.test`);

  const all = (await (await w.get(w.boss, "/server/export/workspaces")).text()).trim().split("\r\n");
  expect(all).toHaveLength(4);
  expect(all.some((l) => l.startsWith("Northwind,northwind,"))).toBe(true);

  expect(await w.db`select who, action, target from admin_audit order by id`).toEqual([
    { who: "boss", action: "export", target: 'people matching "kim"' },
    { who: "boss", action: "export", target: "workspaces" },
  ]);
  expect((await w.get(w.boss, "/server/export/nothing-here")).status).toBe(404);
});

test("an extension adds overview numbers, workspace columns, record panels, list screens and links", async () => {
  const seen: number[][] = [];
  const extension: Extension = {
    admin: {
      stats: async () => [{ label: "Paying workspaces", value: "1", note: "1 Team" }],
      workspaceColumns: [
        { label: "Plan", cells: async (ids) => (seen.push(ids.map(Number)), new Map(ids.map((id, i) => [id, i === 0 ? { text: "Team", tone: "good" as const } : "Free"]))) },
        { label: "Broken", cells: async () => Promise.reject(new Error("billing is down")) },
      ],
      workspacePanels: async (ws) => [{ title: "Plan", lines: [{ label: "Pays for", value: `Team (workspace ${ws})` }] }],
      lists: [
        {
          id: "waitlist",
          label: "Waitlist",
          count: async () => 2,
          rows: async ({ q }) => {
            const all = [["dev@lumen.test", "Dec 16"], ["pm@tallow.test", "Dec 15"]].filter((r) => !q || r[0]!.includes(q));
            return { total: all.length, columns: ["Email", "Joined"], rows: all };
          },
        },
        // The app's own addresses can't be taken.
        { id: "people", label: "Not mine", rows: async () => ({ total: 0, columns: [], rows: [] }) },
      ],
      links: [{ label: "Payments", href: "https://payments.example.test" }],
    },
  };
  const w = await world(extension);
  const overview = (await w.screen<{ overview: { extra: unknown[] }; nav: { lists: unknown[]; links: unknown[] } }>(w.boss, "serverOverviewData")) as {
    overview: { extra: unknown[] };
    nav: { lists: unknown[]; links: unknown[] };
  };
  expect(overview.overview.extra).toEqual([{ label: "Paying workspaces", value: "1", note: "1 Team" }]);
  expect(overview.nav.lists).toEqual([{ id: "waitlist", label: "Waitlist", count: 2 }]);
  expect(overview.nav.links).toEqual([{ label: "Payments", href: "https://payments.example.test" }]);

  const ws = (await w.screen<List<WsRow> & { columns: string[] }>(w.boss, "serverWorkspacesData", {})) as List<WsRow> & { columns: string[] };
  expect(ws.columns).toEqual(["Plan", "Broken"]);
  // A failing column leaves its cells empty; the rest of the screen still shows.
  expect(ws.list.rows.map((r) => r.extra)).toEqual([[{ text: "Team", tone: "good" }, ""], ["Free", ""], ["Free", ""]]);
  expect(seen[0]).toEqual(ws.list.rows.map((r) => r.id));

  const rec = (await w.screen<{ record: { panels: unknown[] } }>(w.boss, "openServerWorkspace", { id: w.harbor })) as { record: { panels: unknown[] } };
  expect(rec.record.panels).toEqual([{ title: "Plan", lines: [{ label: "Pays for", value: `Team (workspace ${w.harbor})` }] }]);

  const list = await w.get(w.boss, "/server/waitlist?q=lumen");
  expect(list.status).toBe(200);
  const html = await list.text();
  expect(html).toContain("dev@lumen.test");
  expect(html).not.toContain("pm@tallow.test");
  expect((await w.get(w.ola, "/server/waitlist")).status).toBe(404);
  expect(await (await w.get(w.boss, "/server/export/waitlist")).text()).toBe("Email,Joined\r\ndev@lumen.test,Dec 16\r\npm@tallow.test,Dec 15\r\n");
  const plans = (await (await w.get(w.boss, "/server/export/workspaces")).text()).split("\r\n");
  expect(plans[0]).toEndWith(",Plan,Broken");
  expect(plans[1]).toEndWith(",Team,");
});

test("the Server area works for a superadmin who isn't in any workspace yet", async () => {
  const w = await world();
  await w.db`delete from memberships where user_id = (select id from users where login = 'boss')`;
  expect((await w.get(w.boss, "/server/people")).status).toBe(200);
});
