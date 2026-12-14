// Sign-in codes sent by email (src/accounts.ts sendCode, signInWithCode), turned on by the server's extension.

import { afterEach, expect, test } from "bun:test";
import { APP, setup } from "./helpers.ts";
import type { Extension, Mail } from "../src/extension.ts";
import { FIRST_WORKSPACE as W1 } from "../src/workspaces.ts";

const noProvider = { GITHUB_CLIENT_ID: undefined, GITHUB_CLIENT_SECRET: undefined, GITHUB_ORG: undefined };
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const form = (fields: Record<string, string>, headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded", origin: APP, ...headers },
  body: new URLSearchParams(fields).toString(),
});
const sessionOf = (r: Response) => r.headers.getSetCookie().find((c) => c.startsWith("oa_session="))?.split(";")[0];

async function world(opts: { open?: boolean; mailer?: boolean; codes?: boolean } = {}) {
  const mail: { to: string; mail: Mail }[] = [];
  const extension: Extension = {
    signup: {
      mayCreateAccount: async (who) => (who.email?.endsWith("@blocked.test") ? { ok: false, reason: "Not from there." } : { ok: true }),
      openSignUp: opts.open ?? false,
    },
    signIn: { emailCodes: opts.codes ?? true },
    mailer: opts.mailer === false ? undefined : { send: async (to, m) => void mail.push({ to, mail: m }) },
  };
  const t = await setup(noProvider, { extension });
  cleanups.push(() => t.app.docs.close());
  // Somebody already has an email account, so the sign-in page is the usual one (not first-run setup).
  const [u] = await t.db`insert into users (provider, subject, login, name, email) values ('local', 'ana@example.com', 'ana@example.com', 'Ana', 'ana@example.com') returning id`;
  await t.db`insert into memberships (workspace_id, user_id) values (${W1}, ${u.id})`;
  const ask = (email: string, next = "/everything") => t.req("/auth/code", form({ email, next }));
  const enter = (email: string, code: string, next = "/everything") => t.req("/auth/code/verify", form({ email, code, next }));
  const codeFor = (to: string) => mail.filter((m) => m.to === to).at(-1)?.mail.code ?? null;
  return { ...t, mail, ask, enter, codeFor };
}

test("someone with an email account gets a code by email and signs in with it, once; the email's link only fills in the form", async () => {
  const t = await world();
  const asked = await t.ask(" Ana@Example.com ");
  expect(asked.status).toBe(200);
  expect(await asked.text()).toContain("Check your email");
  const code = t.codeFor("ana@example.com")!;
  expect(code).toMatch(/^\d{6}$/);
  const sent = t.mail.at(-1)!.mail;
  expect(sent).toMatchObject({ kind: "code", subject: expect.stringContaining(code), text: expect.stringContaining(code) });

  // A mail scanner opening the link signs nobody in and doesn't use the code up.
  const linked = await t.req(new URL(sent.link).pathname + new URL(sent.link).search);
  expect(linked.status).toBe(200);
  expect(sessionOf(linked)).toBeUndefined();
  expect(await linked.text()).toContain(`value="${code}"`);

  const r = await t.enter("ana@example.com", code);
  expect(r.status).toBe(302);
  expect(r.headers.get("location")).toBe("/everything");
  expect(sessionOf(r)).toBeTruthy();
  expect((await t.req("/everything", { headers: { cookie: sessionOf(r)! } })).status).toBe(200);

  const again = await t.enter("ana@example.com", code);
  expect(again.status).toBe(400);
  expect(sessionOf(again)).toBeUndefined();
});

test("a wrong code, an expired one, and the right one after five wrong tries are all refused", async () => {
  const t = await world();
  await t.ask("ana@example.com");
  const code = t.codeFor("ana@example.com")!;
  const wrong = code === "000000" ? "111111" : "000000";

  const bad = await t.enter("ana@example.com", wrong);
  expect(bad.status).toBe(400);
  expect(await bad.text()).toContain("That code is wrong or expired");
  for (let i = 0; i < 4; i++) await t.enter("ana@example.com", wrong);
  const late = await t.enter("ana@example.com", code);
  expect(late.status).toBe(400);
  expect(sessionOf(late)).toBeUndefined();

  // A fresh code works again, until it expires.
  await t.db`delete from sign_in_codes`;
  await t.ask("ana@example.com");
  await t.db`update sign_in_codes set expires_at = now() - interval '1 second'`;
  expect(sessionOf(await t.enter("ana@example.com", t.codeFor("ana@example.com")!))).toBeUndefined();
});

test("while sign-up is closed, an address with no account gets no code, and the page says the same as for one that has", async () => {
  const t = await world({ open: false });
  const r = await t.ask("newcomer@example.com");
  expect(r.status).toBe(200);
  expect(await r.text()).toContain("Check your email");
  expect(t.mail).toEqual([]);
  expect(await t.db`select 1 from sign_in_codes`).toEqual([]);
});

test("with sign-up open, a code makes the account for an address the extension allows; a refused one gets no code", async () => {
  const t = await world({ open: true });
  await t.ask("newcomer@example.com");
  const r = await t.enter("newcomer@example.com", t.codeFor("newcomer@example.com")!);
  expect(r.status).toBe(302);
  expect(sessionOf(r)).toBeTruthy();
  expect(await t.db`select u.provider, u.email from users u join memberships m on m.user_id = u.id where u.login = 'newcomer@example.com'`).toEqual([
    { provider: "local", email: "newcomer@example.com" },
  ]);

  await t.ask("spam@blocked.test");
  expect(t.codeFor("spam@blocked.test")).toBeNull();
});

test("the sign-in page offers a code only when the extension turns codes on and there is a mailer to send them", async () => {
  const on = await world();
  expect(await (await on.req("/login")).text()).toContain("Email me a sign-in code");

  for (const opts of [{ codes: false }, { mailer: false }]) {
    const off = await world(opts);
    expect(await (await off.req("/login")).text()).not.toContain("Email me a sign-in code");
    expect((await off.ask("ana@example.com")).status).toBe(404);
  }
});

test("the code form refuses posts from other sites", async () => {
  const t = await world();
  expect((await t.req("/auth/code", form({ email: "ana@example.com" }, { origin: "https://evil.example" }))).status).toBe(403);
  expect(t.mail).toEqual([]);
});
