// The Server area in a real browser: layout a request-level test can't see. Needs Chromium, so it runs in CI's
// "browser" job, not in `bun run test`:
//
//   bun run build && bun test ./test/browser/server.e2e.ts

import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type BrowserContext } from "playwright-core";
import { APP, setup } from "../helpers.ts";
import { createApp } from "../../src/app.tsx";
import type * as Entry from "../../src/web/server-entry.ts";

let browser: Browser;
let context: BrowserContext;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  const ctx = await setup();
  const { ui } = (await import(new URL("../../dist/server/server-entry.js", import.meta.url).href)) as typeof Entry;
  const app = createApp(ctx.cfg, ctx.db, ctx.storage, { ui, clientDir: new URL("../../dist/client/", import.meta.url) }, { log: () => {} });
  server = Bun.serve({ port: new URL(APP).port, fetch: (req, srv) => app.fetch(req, srv), websocket: app.websocket });
  // The first person on a server with no ADMIN_USERS is its admin, so a superadmin.
  const cookie = await ctx.session("yuki");
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  // A short window, shorter than the chart's 30 hidden table rows.
  context = await browser.newContext({ viewport: { width: 1280, height: 600 } });
  const [name, value] = cookie.split("=");
  await context.addCookies([{ name: name!, value: value!, url: APP }]);
}, 30_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

test("Overview: scrolled to the end, the sidebar still reaches the bottom of the window, and the chart's table is there for screen readers", async () => {
  const p = await context.newPage();
  await p.goto(`${APP}/server`);
  await p.getByRole("heading", { name: "Overview" }).waitFor();
  await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const { sidebarBottom, windowHeight } = await p.evaluate(() => ({
    sidebarBottom: document.querySelector("aside[aria-label=Sidebar]")!.getBoundingClientRect().bottom,
    windowHeight: window.innerHeight,
  }));
  // Within a pixel: layout rounding can leave half of one.
  expect(windowHeight - sidebarBottom).toBeLessThan(1);
  expect(await p.getByRole("table", { name: "New people and workspaces per day" }).getByRole("row").count()).toBe(31);
});
