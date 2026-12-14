// Page traffic (src/traffic.ts): bytes the pages domain serves, counted for the page's own workspace each month,
// written to the database and shown on the usage screen.

import { afterEach, expect, test } from "bun:test";
import { callScreen, contentHost, screenResult, setup } from "./helpers.ts";
import { makeViewToken } from "../src/crypto.ts";
import { Traffic } from "../src/traffic.ts";
import { asWorkspace, FIRST_WORKSPACE as W1 } from "../src/workspaces.ts";

const PAGE = "<!doctype html><title>Traffic</title><h1>Hello</h1>";
const CSS = "h1{color:teal}";
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function world() {
  const t = await setup();
  cleanups.push(() => t.app.docs.close());
  const [w] = await t.db`insert into workspaces (slug, name) values ('other', 'Other') returning id`;
  const W2 = asWorkspace(w.id);
  async function publish(ws: typeof W1) {
    const { key } = await t.auth.createKey(ws, "agent", null);
    const form = new FormData();
    form.append("file", new File([PAGE], "index.html"));
    form.append("file:app.css", new File([CSS], "app.css"));
    const { id } = (await (await t.req("/api/artifacts", { method: "POST", body: form, headers: { authorization: `Bearer ${key}` } })).json()) as { id: string };
    return id;
  }
  const open = (id: string, file = "index.html", method = "GET") => t.req(`/t/${makeViewToken(t.cfg.secret, id, 1)}/${file}`, { host: contentHost(id), method });
  return { ...t, W2, publish, open };
}

test("each page and file served counts toward its own workspace's traffic, and a HEAD counts nothing", async () => {
  const t = await world();
  const mine = await t.publish(W1);
  const theirs = await t.publish(t.W2);

  expect((await t.open(mine)).status).toBe(200);
  expect((await t.open(mine, "app.css")).status).toBe(200);
  expect((await t.open(mine, "index.html", "HEAD")).status).toBe(200);
  expect((await t.open(theirs)).status).toBe(200);

  expect(await t.app.traffic.thisMonth(W1)).toBe(PAGE.length + CSS.length);
  expect(await t.app.traffic.thisMonth(t.W2)).toBe(PAGE.length);
});

test("counts are written to the database, read back by a fresh counter, and shown on the usage screen", async () => {
  const t = await world();
  const id = await t.publish(W1);
  await t.open(id);
  await t.open(id);
  await t.app.traffic.flush();

  // Another server (or this one after a restart) sees what was written.
  expect(await new Traffic(t.appDb).thisMonth(W1)).toBe(2 * PAGE.length);
  const cookie = await t.session("yuki");
  const usage = await screenResult<{ traffic: number }>(await callScreen(t.req, "usageData", cookie));
  expect(usage).toMatchObject({ traffic: 2 * PAGE.length });
  expect(await (await t.req("/settings/usage", { headers: { cookie } })).text()).toContain("Page traffic");
});
