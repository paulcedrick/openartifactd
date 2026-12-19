// Long names in a real browser: agent, project and tag names and page titles are made up by people and agents, and a
// long one must stay inside its own box rather than run over what sits beside it. Layout a request-level test can't
// see, so it runs in CI's "browser" job, not in `bun run test`:
//
//   bun run build && bun test ./test/browser/long-names.e2e.ts

import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { APP, json, setup } from "../helpers.ts";
import { createApp } from "../../src/app.tsx";
import type * as Entry from "../../src/web/server-entry.ts";

// Real names from a cloud workspace: long, and sharing their start.
const AGENTS = ["claude-paulcedrick", "google-antigravity-paulcedrick.artigo-gmail.com", "claude-paulcedrick.artigo-gmail.com-remote-machine"];
const PROJECT = "a-very-long-project-name-that-keeps-going-and-going";
const TAG = "a-really-long-tag-name-for-testing-overflow";
// One word with nowhere to wrap, as a generated slug or file name can be.
const TITLE = "Averyveryverylongwordwithoutanyspacesthatcannotwrapanywhereatall";

let browser: Browser;
let context: BrowserContext;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  const ctx = await setup();
  const { ui } = (await import(new URL("../../dist/server/server-entry.js", import.meta.url).href)) as typeof Entry;
  const app = createApp(ctx.cfg, ctx.db, ctx.storage, { ui, clientDir: new URL("../../dist/client/", import.meta.url) }, { log: () => {} });
  server = Bun.serve({ port: new URL(APP).port, fetch: (req, srv) => app.fetch(req, srv), websocket: app.websocket });
  for (const agent of AGENTS) {
    const key = await ctx.apiKey(agent);
    const r = await ctx.req("/api/artifacts", json({ html: `<title>${TITLE}</title><p>x</p>`, title: TITLE, project: PROJECT, tags: [TAG] }, key));
    expect(r.status).toBe(201);
  }
  const cookie = await ctx.session("yuki");
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const [name, value] = cookie.split("=");
  await context.addCookies([{ name: name!, value: value!, url: APP }]);
}, 30_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

/** The names in a box that reach past its right edge, with how far. */
function spillingOut(p: Page, box: string) {
  return p.evaluate((sel) => {
    const outer = document.querySelector(sel)!.getBoundingClientRect();
    return [...document.querySelectorAll(`${sel} label, ${sel} a`)]
      .map((el) => ({ name: (el as HTMLElement).innerText.trim(), past: Math.round(el.getBoundingClientRect().right - outer.right) }))
      .filter((x) => x.past > 0);
  }, box);
}

test("Everything: long agent, project and tag names stay inside the filter column instead of running over the pages", async () => {
  const p = await context.newPage();
  await p.goto(`${APP}/everything`);
  await p.getByRole("group", { name: "Agent" }).waitFor();
  expect(await spillingOut(p, "aside[aria-label=Filters]")).toEqual([]);
  // Wrapped onto a second line rather than cut, the end that tells two agents apart is still there to read.
  const cut = await p
    .getByRole("group", { name: "Agent" })
    .getByText("google-antigravity-paulcedrick.artigo-gmail.com", { exact: true })
    .evaluate((el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight);
  expect(cut).toBe(false);
});

test("Phone: a page title with nowhere to wrap breaks inside its card, so the page doesn't scroll sideways", async () => {
  const p = await context.newPage();
  await p.setViewportSize({ width: 390, height: 844 });
  await p.goto(`${APP}/p/${PROJECT}`);
  await p.getByRole("heading", { name: TITLE }).first().waitFor();
  const { page, window } = await p.evaluate(() => ({ page: document.documentElement.scrollWidth, window: innerWidth }));
  expect(page).toBe(window);
});
