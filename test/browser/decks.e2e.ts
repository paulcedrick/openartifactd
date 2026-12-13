// Decks in a real browser: the viewer, its keys, the presenter window and the PDF. These need Chromium, so they
// run on their own (CI's "browser" job), not in `bun run test`:
//
//   bun run build && bun test ./test/browser/decks.e2e.ts
//
// CHROMIUM_PATH picks the browser (CI uses the runner's Chrome); without it, Playwright's own Chromium.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { APP, json, setup } from "../helpers.ts";
import { createApp } from "../../src/app.tsx";
import type * as Entry from "../../src/web/server-entry.ts";

const SLIDES = ["Q1 review", "28 pull requests merged", "What shipped", "Next quarter"];
const DECK = `
<section data-layout="title"><h1>${SLIDES[0]}</h1><aside class="notes">Open with the headline.</aside></section>
<section data-layout="statement"><div class="big">28</div><p>pull requests merged</p><aside class="notes">From git log.</aside></section>
<section data-layout="bullets"><h2>${SLIDES[2]}</h2><ul><li>Decks</li><li>Docs</li></ul></section>
<section data-layout="closing"><h2>${SLIDES[3]}</h2><aside class="notes">Ask for the go-ahead.</aside></section>`;

let browser: Browser;
let context: BrowserContext;
let server: ReturnType<typeof Bun.serve>;
let id = "";

beforeAll(async () => {
  const ctx = await setup();
  // The app as boot.ts makes it, with the browser assets of the UI build.
  const { ui } = (await import(new URL("../../dist/server/server-entry.js", import.meta.url).href)) as typeof Entry;
  const app = createApp(ctx.cfg, ctx.db, ctx.storage, { ui, clientDir: new URL("../../dist/client/", import.meta.url) }, { log: () => {} });
  server = Bun.serve({ port: new URL(APP).port, fetch: (req, srv) => app.fetch(req, srv), websocket: app.websocket });
  const key = await ctx.apiKey();
  id = ((await (await ctx.req("/api/decks", json({ html: DECK, title: "Q1 review" }, key))).json()) as { id: string }).id;
  const cookie = await ctx.session("yuki");
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    // Pages are served from <id>-art.localhost, which has to reach this server too.
    args: ["--host-resolver-rules=MAP *.localhost 127.0.0.1"],
  });
  context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const [name, value] = cookie.split("=");
  await context.addCookies([{ name: name!, value: value!, url: APP }]);
}, 30_000);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

/** What `read` gives once it gives `want`, or after five seconds whatever it gives then (and the test fails). */
async function until<T>(read: () => Promise<T>, want: T): Promise<T> {
  const end = Date.now() + 5000;
  for (;;) {
    const got = await read().catch(() => undefined as T);
    if (got === want || Date.now() > end) return got;
    await Bun.sleep(50);
  }
}

/** The counter in the viewer's top bar, e.g. "3 / 4". */
const counter = (p: Page) => p.getByRole("group", { name: "Slides" }).locator("[aria-live]");
/** The text of the slide the deck frame shows now. */
const shown = (p: Page) => p.frameLocator("iframe").first().locator("section.deck-on");

test("?slide=3 opens slide 3, and the arrow keys move through the deck and the address", async () => {
  const p = await context.newPage();
  await p.goto(`${APP}/a/${id}?slide=3`);
  expect(await until(() => counter(p).textContent(), "3 / 4")).toBe("3 / 4");
  expect(await until(() => shown(p).locator("h2").textContent(), SLIDES[2])).toBe(SLIDES[2]);
  await p.keyboard.press("ArrowRight");
  expect(await until(() => counter(p).textContent(), "4 / 4")).toBe("4 / 4");
  expect(await until(() => shown(p).locator("h2").textContent(), SLIDES[3])).toBe(SLIDES[3]);
  expect(new URL(p.url()).searchParams.get("slide")).toBe("4");
  // Past the last slide, nothing moves.
  await p.keyboard.press("ArrowRight");
  await p.keyboard.press("ArrowLeft");
  expect(await until(() => counter(p).textContent(), "3 / 4")).toBe("3 / 4");
  // A key pressed inside the slide (focus in the frame) moves it too.
  await p.frameLocator("iframe").first().locator("body").click();
  await p.keyboard.press("ArrowLeft");
  expect(await until(() => counter(p).textContent(), "2 / 4")).toBe("2 / 4");
  await p.close();
}, 30_000);

test("the presenter window shows the notes and moves with the audience window, both ways", async () => {
  const p = await context.newPage();
  await p.goto(`${APP}/a/${id}`);
  expect(await until(() => counter(p).textContent(), "1 / 4")).toBe("1 / 4");
  const [presenter] = await Promise.all([p.waitForEvent("popup"), p.keyboard.press("s")]);
  const notes = presenter.getByRole("heading", { name: "Notes" }).locator("xpath=../following-sibling::div");
  expect(await until(() => notes.textContent(), "Open with the headline.")).toBe("Open with the headline.");

  await presenter.keyboard.press("ArrowRight");
  expect(await until(() => counter(p).textContent(), "2 / 4")).toBe("2 / 4");
  expect(await until(() => notes.textContent(), "From git log.")).toBe("From git log.");

  await p.bringToFront();
  await p.keyboard.press("End");
  expect(await until(() => notes.textContent(), "Ask for the go-ahead.")).toBe("Ask for the go-ahead.");
  expect(await until(() => presenter.getByText("End of the deck").isVisible(), true)).toBe(true);

  // Reloading the presenter (its address still says slide 1) picks up where the audience is, and leaves it there.
  await presenter.reload();
  expect(await until(() => notes.textContent(), "Ask for the go-ahead.")).toBe("Ask for the go-ahead.");
  await p.waitForTimeout(500);
  expect(await counter(p).textContent()).toBe("4 / 4");
  await p.close();
  await presenter.close();
}, 30_000);

test("the PDF has one page per slide", async () => {
  const p = await context.newPage();
  await p.goto(`${APP}/a/${id}`);
  const src = (await p.locator("iframe").first().getAttribute("src"))!;
  const deck = await context.newPage();
  await deck.goto(src.split("?")[0]!);
  await deck.waitForSelector("section.deck-on");
  const pdf = Buffer.from(await deck.pdf({ preferCSSPageSize: true, printBackground: true })).toString("latin1");
  expect(pdf.match(/\/Type\s*\/Page[^s]/g)?.length).toBe(SLIDES.length);
  // Each page is a whole 1920 by 1080 slide (in points, 0.75 of a pixel).
  expect(pdf).toMatch(/\/MediaBox \[0 0 1440 810\]/);
  await p.close();
  await deck.close();
}, 30_000);
