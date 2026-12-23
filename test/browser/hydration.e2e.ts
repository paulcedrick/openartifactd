// The first render in the browser has to match the server's HTML: when it doesn't, React throws the page away and
// draws it again (its error #418, which the error tracker hears of). Needs Chromium, so it runs in CI's "browser"
// job, not in `bun run test`:
//
//   bun run build && bun test ./test/browser/hydration.e2e.ts

import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { APP, json, setup } from "../helpers.ts";
import { createApp } from "../../src/app.tsx";
import type * as Entry from "../../src/web/server-entry.ts";

let browser: Browser;
let context: BrowserContext;
let server: ReturnType<typeof Bun.serve>;
let deck = "";

beforeAll(async () => {
  const ctx = await setup();
  const { ui } = (await import(new URL("../../dist/server/server-entry.js", import.meta.url).href)) as typeof Entry;
  const app = createApp(ctx.cfg, ctx.db, ctx.storage, { ui, clientDir: new URL("../../dist/client/", import.meta.url) }, { log: () => {} });
  server = Bun.serve({ port: new URL(APP).port, fetch: (req, srv) => app.fetch(req, srv), websocket: app.websocket });
  const key = await ctx.apiKey();
  deck = ((await (await ctx.req("/api/decks", json({ html: "<section><h1>Q1 review</h1></section>", title: "Q1 review", project: "reports" }, key))).json()) as { id: string }).id;
  const cookie = await ctx.session("yuki");
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    // Back reads the page from the browser's cache, as reopening a closed browser does, not from memory as it was left.
    args: ["--host-resolver-rules=MAP *.localhost 127.0.0.1", "--disable-features=BackForwardCache"],
  });
  // Half an hour off every whole-hour zone, so the clock differs from the server's wherever the tests run.
  context = await browser.newContext({ viewport: { width: 1280, height: 720 }, timezoneId: "Australia/Adelaide", locale: "en-US" });
  const [name, value] = cookie.split("=");
  await context.addCookies([{ name: name!, value: value!, url: APP }]);
}, 30_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

/** A page, and the errors it throws. */
async function open(): Promise<{ p: Page; errors: string[] }> {
  const p = await context.newPage();
  const errors: string[] = [];
  p.on("pageerror", (e) => errors.push(e.message));
  return { p, errors };
}

test("the presenter window's clock shows the time where the presenter is, not where the server is", async () => {
  const { p, errors } = await open();
  await p.goto(`${APP}/a/${deck}/present`);
  const clock = p.getByLabel("Time now");
  await clock.filter({ hasText: /\d\d:\d\d/ }).waitFor();
  await p.waitForTimeout(500);
  const local = () => p.evaluate(() => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
  // Read on both sides of the clock, in case the minute turns in between.
  const before = await local();
  const shown = await clock.textContent();
  expect([before, await local()]).toContain(shown!);
  expect(errors).toEqual([]);
  await p.close();
}, 30_000);

test("a page the browser kept from before the layout changed opens in the layout chosen since", async () => {
  const { p, errors } = await open();
  await p.goto(`${APP}/p/reports`);
  const list = p.getByRole("button", { name: "List view" });
  await list.click();
  await p.goto(`${APP}/login`);
  await p.goBack();
  await p.waitForTimeout(500);
  expect(await list.getAttribute("aria-pressed")).toBe("true");
  expect(errors).toEqual([]);
  await p.close();
}, 30_000);
