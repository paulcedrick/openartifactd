import { describe, expect, test } from "bun:test";
import { APP, setup } from "./helpers.ts";
import { loadConfig } from "../src/config.ts";
import { runChecks } from "../src/setup-check.ts";
import { scrub, startupPage } from "../src/startup-page.ts";
import { Updates } from "../src/updates.ts";
import { Installer } from "../src/installer.ts";
import { makeStorage } from "../src/storage.ts";
import { FIRST_WORKSPACE as W1 } from "../src/workspaces.ts";

/** A server with no GitHub app or OIDC: only email and password accounts. */
const noProvider = { GITHUB_CLIENT_ID: undefined, GITHUB_CLIENT_SECRET: undefined, GITHUB_ORG: undefined };

const form = (fields: Record<string, string>, headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", origin: APP, ...headers },
  body: new URLSearchParams(fields).toString(),
});
const sessionOf = (r: Response) => r.headers.getSetCookie().find((c) => c.startsWith("oa_session="))?.split(";")[0];
const flash = (r: Response) => decodeURIComponent(r.headers.getSetCookie().find((c) => c.startsWith("oa_login_error="))?.split(";")[0]?.split("=")[1] ?? "");

describe("first-run setup", () => {
  test("a new server with no sign-in provider starts and sends visitors to set up", async () => {
    const { req, app } = await setup(noProvider);
    for (const path of ["/", "/everything", "/login"]) {
      const r = await req(path);
      expect(r.status).toBe(302);
      expect(r.headers.get("location")).toBe("/setup");
    }
    const page = await req(`/setup?code=${app.accounts.setupCode()}`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Create admin account");
    expect(html).toContain(app.accounts.setupCode());
  });

  test("the setup code goes to the log, with a link", async () => {
    const lines: string[] = [];
    const { app } = await setup(noProvider, { log: (l) => lines.push(l) });
    await app.accounts.announce();
    const code = app.accounts.setupCode();
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    expect(lines.join("\n")).toContain(`${APP}/setup?code=${code}`);
  });

  test("the first account needs the code, becomes the admin, and setup closes", async () => {
    const { req, app, db } = await setup(noProvider);
    const code = app.accounts.setupCode();
    const fields = { code: "WRNG-WRNG-WRNG", name: "Yuki", email: "Yuki@Example.com", password: "correct horse battery" };

    const wrong = await req("/setup", form(fields));
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toContain("That setup code is wrong");
    expect(sessionOf(wrong)).toBeUndefined();

    const short = await req("/setup", form({ ...fields, code, password: "short" }));
    expect(short.status).toBe(400);
    expect(await short.text()).toContain("at least 10 characters");

    // Codes are forgiving about case and dashes.
    const ok = await req("/setup", form({ ...fields, code: code.toLowerCase().replaceAll("-", " ") }));
    expect(ok.status).toBe(302);
    expect(ok.headers.get("location")).toBe("/settings/setup?welcome=1");
    const cookie = sessionOf(ok)!;
    expect(cookie).toBeTruthy();

    const [u] = await db`select provider, login, email, role, password_hash from users`;
    expect(u).toMatchObject({ provider: "local", login: "yuki@example.com", email: "yuki@example.com", role: "admin" });
    expect(u.password_hash).toStartWith("$argon2id$");

    // Signed in, as an admin.
    const home = await req("/settings/people", { headers: { cookie } });
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("Make invite link");

    // Setup is closed now, for anyone.
    expect((await req("/setup")).headers.get("location")).toBe("/login");
    const again = await req("/setup", form({ ...fields, code, email: "other@example.com" }));
    expect(again.status).toBe(302);
    expect(flash(again)).toContain("already set up");
    expect((await db`select count(*)::int as n from users`)[0].n).toBe(1);
  });

  test("with SETUP_CODE set, that code opens the server and stays out of the log", async () => {
    const lines: string[] = [];
    const code = "k7Qm-2xVd-9rTb-4wLz";
    const { req, app } = await setup({ ...noProvider, SETUP_CODE: code }, { log: (l) => lines.push(l) });
    await app.accounts.announce();
    expect(lines.join("\n")).toContain(`Open ${APP}/setup and enter this server's SETUP_CODE`);
    expect(lines.join("\n")).not.toContain(code);

    // The page doesn't send people to a log that hasn't got it.
    const page = await (await req("/setup")).text();
    expect(page).toContain("The SETUP_CODE this server was deployed with.");
    expect(page).not.toContain("docker compose logs");
    expect(page).not.toContain(code);

    const fields = { name: "Yuki", email: "yuki@example.com", password: "correct horse battery" };
    const wrong = await req("/setup", form({ ...fields, code: "ABCD-EFGH-JKLM-NPQR" }));
    expect(wrong.status).toBe(400);
    expect(sessionOf(wrong)).toBeUndefined();
    const ok = await req("/setup", form({ ...fields, code }));
    expect(ok.headers.get("location")).toBe("/settings/setup?welcome=1");
    expect(sessionOf(ok)).toBeTruthy();
    // It opens nothing once someone has an account.
    const again = await req("/setup", form({ ...fields, code, email: "other@example.com" }));
    expect(flash(again)).toContain("already set up");
    expect(sessionOf(again)).toBeUndefined();
  });

  test("a SETUP_CODE short enough to guess is refused, without repeating it", () => {
    // Config problems are shown on a public page, so the code itself must not be in them.
    const start = () => loadConfig({ APP_URL: APP, CONTENT_HOST: "{id}.localhost:8787", DATABASE_URL: "postgres://x", SESSION_SECRET: "s", SETUP_CODE: "admin-1234" });
    expect(start).toThrow("SETUP_CODE is too easy to guess");
    expect(start).not.toThrow("admin-1234");
  });

  test("wrong codes never lock out the right one", async () => {
    const { req, app } = await setup(noProvider);
    const code = app.accounts.setupCode();
    for (let i = 0; i < 20; i++) await req("/setup", form({ code: "AAAA-AAAA-AAAA", email: "a@example.com", password: "0123456789ab" }));
    expect(app.accounts.setupCode()).toBe(code);
    const r = await req("/setup", form({ code, email: "a@example.com", password: "0123456789ab" }));
    expect(r.status).toBe(302);
  });

  test("two setups at the same moment make one admin", async () => {
    const { req, app, db } = await setup(noProvider);
    const code = app.accounts.setupCode();
    const rs = await Promise.all(["a", "b", "c"].map((n) => req("/setup", form({ code, email: `${n}@example.com`, password: "0123456789ab" }))));
    expect(rs.filter((r) => sessionOf(r)).length).toBe(1);
    expect((await db`select count(*)::int as n from users`)[0].n).toBe(1);
  });

  test("with GitHub set up, the first-run flow is unchanged and setup is offered beside it", async () => {
    const { req } = await setup();
    const r = await req("/");
    expect(r.headers.get("location")).toStartWith("/login");
    const page = await (await req("/login")).text();
    expect(page).toContain("Sign in with GitHub");
    expect(page).toContain('href="/setup"');
    expect((await req("/setup")).status).toBe(200);
  });

  test("forms from another site are refused", async () => {
    const { req, app } = await setup(noProvider);
    const r = await req("/setup", form({ code: app.accounts.setupCode(), email: "a@example.com", password: "0123456789ab" }, { origin: "https://evil.example" }));
    expect(r.status).toBe(403);
    expect((await req("/auth/password", form({ email: "a@example.com", password: "x" }, { origin: "https://evil.example" }))).status).toBe(403);
  });
});

describe("email and password sign-in", () => {
  async function withAdmin() {
    const t = await setup(noProvider);
    const admin = await t.app.accounts.setup({ code: t.app.accounts.setupCode(), name: "Yuki", email: "yuki@example.com", password: "correct horse battery" });
    return { ...t, admin };
  }

  test("the right password signs in and goes where it started", async () => {
    const { req } = await withAdmin();
    const page = await (await req("/login?next=/everything")).text();
    expect(page).toContain('name="password"');
    const r = await req("/auth/password", form({ email: " YUKI@example.com", password: "correct horse battery", next: "/everything" }));
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/everything");
    expect(sessionOf(r)).toBeTruthy();
  });

  test("a wrong password or unknown email says the same thing, and repeated failures wait", async () => {
    const { req } = await withAdmin();
    const a = await req("/auth/password", form({ email: "yuki@example.com", password: "wrong password!" }));
    const b = await req("/auth/password", form({ email: "nobody@example.com", password: "wrong password!" }));
    expect(flash(a)).toBe(flash(b));
    expect(flash(a)).toContain("don't match");
    expect(sessionOf(a)).toBeUndefined();
    for (let i = 0; i < 9; i++) await req("/auth/password", form({ email: "yuki@example.com", password: "wrong password!" }));
    // Locked for now, even with the right password.
    const locked = await req("/auth/password", form({ email: "yuki@example.com", password: "correct horse battery" }));
    expect(flash(locked)).toContain("Too many wrong passwords");
    expect(sessionOf(locked)).toBeUndefined();
  });

  test("LOCAL_ACCOUNTS=off turns the forms off", async () => {
    const { req } = await setup({ LOCAL_ACCOUNTS: "off" });
    expect((await req("/setup")).headers.get("location")).toBe("/login");
    const r = await req("/auth/password", form({ email: "a@example.com", password: "0123456789ab" }));
    expect(flash(r)).toContain("turned off");
    expect(await (await req("/login")).text()).not.toContain('name="password"');
  });
});

describe("invites and reset links", () => {
  async function withAdmin() {
    const t = await setup(noProvider);
    const admin = await t.app.accounts.setup({ code: t.app.accounts.setupCode(), name: "Yuki", email: "yuki@example.com", password: "correct horse battery" });
    return { ...t, admin };
  }
  const tokenOf = (link: string) => link.split("/").pop()!;

  test("an invite makes a member account once, for that email only", async () => {
    const { req, app, admin, db } = await withAdmin();
    const inv = await app.accounts.invite(W1, "Sam@Example.com", "member", admin);
    expect(inv.link).toStartWith(`${APP}/invite/`);
    expect((await app.accounts.pendingInvites(W1)).map((i) => i.email)).toEqual(["sam@example.com"]);

    const page = await req(new URL(inv.link).pathname);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("sam@example.com");
    expect(html).toContain("a member");

    const ok = await req(new URL(inv.link).pathname, form({ name: "Sam", password: "sams long password", email: "attacker@example.com" }));
    expect(ok.status).toBe(302);
    const cookie = sessionOf(ok)!;
    const [sam] = await db`select login, role from users where login = 'sam@example.com'`;
    expect(sam).toMatchObject({ role: "member" });
    // Members aren't admins.
    expect(await (await req("/settings/people", { headers: { cookie } })).text()).toContain("Only admins can see and invite people.");

    // Used: the link is gone.
    expect((await req(new URL(inv.link).pathname)).status).toBe(404);
    expect((await app.accounts.pendingInvites(W1)).length).toBe(0);
    await expect(app.accounts.invite(W1, "sam@example.com", "member", admin)).rejects.toThrow(/already has an account/);
  });

  test("an admin invite makes an admin; a newer invite replaces the old one; cancel works", async () => {
    const { req, app, admin } = await withAdmin();
    const old = await app.accounts.invite(W1, "kim@example.com", "member", admin);
    const inv = await app.accounts.invite(W1, "kim@example.com", "admin", admin);
    expect(await app.accounts.readLink(tokenOf(old.link), "invite")).toBeNull();
    const r = await req(new URL(inv.link).pathname, form({ name: "Kim", password: "kims long password" }));
    expect(await (await req("/settings/people", { headers: { cookie: sessionOf(r)! } })).text()).toContain("Make invite link");

    const gone = await app.accounts.invite(W1, "lee@example.com", "member", admin);
    const [p] = await app.accounts.pendingInvites(W1);
    await app.accounts.cancelInvite(W1, p!.id);
    expect((await req(new URL(gone.link).pathname)).status).toBe(404);
    await expect(app.accounts.invite(W1, "not an email", "member", admin)).rejects.toThrow(/email address/);
  });

  test("a reset link sets a new password and ends the account's other sessions", async () => {
    const { req, app, admin, db } = await withAdmin();
    const before = sessionOf(await req("/auth/password", form({ email: "yuki@example.com", password: "correct horse battery" })))!;
    const reset = await app.accounts.resetLink(W1, admin.id, admin);
    expect(reset.link).toStartWith(`${APP}/reset/`);
    const r = await req(new URL(reset.link).pathname, form({ password: "a brand new password" }));
    expect(r.status).toBe(302);
    expect(sessionOf(r)).toBeTruthy();
    // The old session ended; the old password no longer works; the new one does.
    expect((await req("/everything", { headers: { cookie: before } })).status).toBe(302);
    expect(sessionOf(await req("/auth/password", form({ email: "yuki@example.com", password: "correct horse battery" })))).toBeUndefined();
    expect(sessionOf(await req("/auth/password", form({ email: "yuki@example.com", password: "a brand new password" })))).toBeTruthy();
    expect((await req(new URL(reset.link).pathname)).status).toBe(404);
    // GitHub people have no password to reset.
    const [gh] = await db`insert into users (provider, subject, login) values ('github', '9', 'octo') returning id`;
    await expect(app.accounts.resetLink(W1, Number(gh.id), admin)).rejects.toThrow(/Only email and password accounts/);
  });

  test("the people list shows how each person signs in", async () => {
    const { app, admin, session } = await withAdmin();
    await session("octo");
    const people = await app.accounts.people(W1);
    expect(people.map((p) => [p.login, p.provider, p.role])).toEqual([
      ["yuki@example.com", "local", "admin"],
      ["octo", "github", "member"],
    ]);
    expect(admin.admin).toBe(true);
  });
});

describe("setup check", () => {
  test("the page domain answers a probe from the browser", async () => {
    const { req } = await setup(noProvider);
    const r = await req("/_probe", { host: "check1234-art.localhost:8787" });
    expect(r.status).toBe(200);
    expect(r.headers.get("access-control-allow-origin")).toBe("*");
    expect(await r.json()).toMatchObject({ ok: true, app: "openartifactd" });
  });

  test("the probe also answers on a single pages host", async () => {
    const { req } = await setup({ ...noProvider, CONTENT_HOST: "pages.localhost:8787" });
    const r = await req("/_probe", { host: "pages.localhost:8787" });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, host: "pages.localhost:8787" });
  });

  test("checks the server's parts and the sign-in providers' credentials", async () => {
    const t = await setup({ ...noProvider, GITHUB_CLIENT_ID: "cid", GITHUB_CLIENT_SECRET: "wrong", GITHUB_ORG: "acme", UPDATER_URL: "off" });
    const svc = { cfg: t.cfg, db: t.db, storage: makeStorage(t.cfg.storage), accounts: t.app.accounts };
    const updates = new Updates(t.cfg.updates, t.cfg.version);
    const installer = new Installer(t.cfg.updater, updates);
    const answer = (error: string) => (async () => Response.json({ error })) as unknown as typeof fetch;

    const bad = await runChecks({ ...svc, updates, installer }, answer("incorrect_client_credentials"));
    const all = bad.groups.flatMap((g) => g.checks);
    const by = (id: string) => all.find((c) => c.id === id)!;
    expect(by("database").status).toBe("ok");
    expect(by("storage").status).toBe("ok");
    expect(by("local").status).toBe("ok");
    expect(by("github").status).toBe("fail");
    expect(by("github").facts?.[0]?.value).toBe(`${APP}/auth/github/callback`);
    expect(by("oidc").status).toBe("off");
    expect(by("updater").status).toBe("off");
    expect(by("secret").status).toBe("warn");
    expect(bad.browser.probeUrl).toMatch(/^http:\/\/check[a-z0-9]{7}-art\.localhost:8787\/_probe$/);
    expect(bad.browser.socketUrl).toBe("ws://localhost:8787/collab/_probe");

    const good = await runChecks({ ...svc, updates, installer }, answer("bad_verification_code"));
    expect(good.groups.flatMap((g) => g.checks).find((c) => c.id === "github")!.status).toBe("ok");
    // Anything else (a proxy, an outage) is no proof either way.
    const odd = await runChecks({ ...svc, updates, installer }, (async () => new Response("blocked", { status: 403 })) as unknown as typeof fetch);
    expect(odd.groups.flatMap((g) => g.checks).find((c) => c.id === "github")!.status).toBe("warn");
  });

  test("only admins see it", async () => {
    // The page asks GitHub about the OAuth app; nothing here may leave the machine.
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => Response.json({ error: "bad_verification_code" })) as unknown as typeof fetch;
    try {
      const { req, session } = await setup({ UPDATER_URL: "off" });
      const admin = await session("first");
      const member = await session("second", { subject: "43" });
      expect(await (await req("/settings/setup", { headers: { cookie: member } })).text()).toContain("Only admins can see the setup check.");
      expect(await (await req("/settings/setup", { headers: { cookie: admin } })).text()).toContain("File storage");
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("when the server can't start", () => {
  test("the page lists the problems and hides credentials", () => {
    const html = startupPage({ kind: "config", problems: ["SESSION_SECRET is not set", "<script>"], since: new Date() }, "0.7.0");
    expect(html).toContain("SESSION_SECRET is not set");
    expect(html).toContain("&lt;script&gt;");
    expect(scrub("connect failed: postgres://app:hunter2@db:5432/x")).toBe("connect failed: postgres://…@db:5432/x");
  });
});
