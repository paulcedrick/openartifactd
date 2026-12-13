import { afterEach, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { APP, contentHost, json, setup } from "./helpers.ts";

type SlideView = { id: string; hash: string; layout: string; title: string; html: string; notes: string };
type Read = { id: string; title: string; version: number; theme: string; css: string; slides: SlideView[] };

const DECK = `
<section data-layout="title"><h1>Q1 review</h1><p class="sub">What shipped</p><aside class="notes">Open with the headline.</aside></section>
<section data-layout="statement"><div class="big">28</div><p>pull requests merged</p><aside class="notes">Source: git log.</aside></section>
<section data-layout="bullets"><h2>Next</h2><ul><li>Decks</li><li>Export</li></ul></section>`;

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function withDeck(html = DECK) {
  const ctx = await setup();
  cleanups.push(() => ctx.app.docs.close());
  const key = await ctx.apiKey("claude-yuki");
  const res = await ctx.req("/api/decks", json({ html, title: "Q1 review", project: "roadmap" }, key));
  expect(res.status).toBe(201);
  const { id } = (await res.json()) as { id: string };
  const read = async () => (await (await ctx.req(`/api/decks/${id}`, { headers: { authorization: `Bearer ${key}` } })).json()) as Read;
  const edit = (body: unknown) => ctx.req(`/api/decks/${id}/edits`, json(body, key));
  return { ...ctx, key, id, read, edit };
}

test("read_deck gives each slide's notes apart from its HTML, and edits keep them there", async () => {
  const { read, edit } = await withDeck();
  const d = await read();
  expect(d.slides.map((s) => [s.layout, s.title, s.notes])).toEqual([
    ["title", "Q1 review", "Open with the headline."],
    ["statement", "28 pull requests merged", "Source: git log."],
    ["bullets", "Next", ""],
  ]);
  // Notes in the HTML would show on the slide once an agent sends it back in a replace.
  for (const s of d.slides) expect(s.html).not.toContain("notes");

  // A replace without notes keeps the slide's notes; the notes op changes only them.
  const [title, big] = d.slides;
  expect((await edit({ ops: [{ op: "replace", id: title!.id, if_hash: title!.hash, html: "<section data-layout=\"title\"><h1>Q1 in review</h1></section>" }] })).status).toBe(200);
  expect((await edit({ ops: [{ op: "notes", id: big!.id, if_hash: big!.hash, notes: "Say where 28 comes from." }] })).status).toBe(200);
  const after = await read();
  expect(after.slides.map((s) => [s.title, s.notes])).toEqual([
    ["Q1 in review", "Open with the headline."],
    ["28 pull requests merged", "Say where 28 comes from."],
    ["Next", ""],
  ]);
  expect(after.version).toBe(3);
});

test("a stale if_hash changes nothing and answers with the slide as it is now", async () => {
  const { read, edit, db, id } = await withDeck();
  const old = (await read()).slides[1]!;
  // Someone else changes the slide first.
  expect((await edit({ ops: [{ op: "replace", id: old.id, if_hash: old.hash, html: "<section><div class=\"big\">31</div></section>" }] })).status).toBe(200);

  // In one call: an insert that would succeed, then a replace from the old read. Neither may land.
  const res = await edit({ ops: [{ op: "insert", html: "<section><h2>Extra</h2></section>" }, { op: "replace", id: old.id, if_hash: old.hash, html: "<section><div class=\"big\">29</div></section>" }] });
  expect(res.status).toBe(409);
  const body = (await res.json()) as { error: string; slide: SlideView };
  expect(body.slide.id).toBe(old.id);
  expect(body.slide.html).toContain("31");

  const now = await read();
  expect(now.version).toBe(2);
  expect(now.slides.map((s) => s.title)).toEqual(["Q1 review", "31", "Next"]);
  const [{ n }] = await db`select count(*)::int as n from versions where artifact_id = ${id}`;
  expect(n).toBe(2);
  // Without a hash at all, a replace is refused too.
  expect((await edit({ ops: [{ op: "delete", id: old.id }] })).status).toBe(400);
});

test("slide ids stay with their slides through inserts, moves and new versions", async () => {
  const { read, edit, req, key, id } = await withDeck();
  const [a, b, c] = (await read()).slides;
  const res = await edit({
    ops: [
      // A pasted slide carrying an id that is taken gets its own.
      { op: "insert", html: `<section data-id="${a!.id}"><h2>Agenda</h2></section>`, after: a!.id },
      { op: "move", id: c!.id, before: a!.id },
    ],
    note: "Agenda first",
  });
  expect(res.status).toBe(200);
  const d = await read();
  expect(d.slides.map((s) => s.title)).toEqual(["Next", "Q1 review", "Agenda", "28 pull requests merged"]);
  expect([d.slides[0]!.id, d.slides[1]!.id, d.slides[3]!.id]).toEqual([c!.id, a!.id, b!.id]);
  expect(new Set(d.slides.map((s) => s.id)).size).toBe(4);
  // Unchanged slides keep their hash, so an agent's earlier read of them still works.
  expect(d.slides[3]!.hash).toBe(b!.hash);

  // The whole file published again (as read_artifact gives it) keeps the ids too.
  const file = (await (await req(`/api/artifacts/${id}`, { headers: { authorization: `Bearer ${key}` } })).json()) as { version: number };
  const html = d.slides.map((s) => s.html).join("\n");
  expect((await req(`/api/artifacts/${id}/versions`, json({ html: `<html><head><title>Q1 review</title></head><body>${html}</body></html>` }, key))).status).toBe(200);
  const again = await read();
  expect(again.version).toBe(file.version + 1);
  expect(again.slides.map((s) => s.id)).toEqual(d.slides.map((s) => s.id));
});

test("refused: a deck with no <section>, a page made into a deck, and a deck left with no slides", async () => {
  const ctx = await setup();
  const key = await ctx.apiKey();
  const none = await ctx.req("/api/decks", json({ html: "<h1>Q1 review</h1><p>28 pull requests</p>" }, key));
  expect(none.status).toBe(400);
  expect(((await none.json()) as { error: string }).error).toContain("<section>");
  const asPage = await ctx.req("/api/artifacts", json({ kind: "deck", title: "Q1", html: "<h1>Q1 review</h1>" }, key));
  expect(asPage.status).toBe(400);
  const [{ n }] = await ctx.db`select count(*)::int as n from artifacts`;
  expect(n).toBe(0);

  const page = (await (await ctx.req("/api/artifacts", json({ title: "Plan", html: "<h1>Plan</h1>" }, key))).json()) as { id: string };
  const convert = await ctx.req(`/api/artifacts/${page.id}/versions`, json({ kind: "deck", html: "<section><h1>Plan</h1></section>" }, key));
  expect(convert.status).toBe(400);
  expect(((await convert.json()) as { error: string }).error).toContain("is a page");

  const deck = (await (await ctx.req("/api/decks", json({ html: "<section><h1>One</h1></section>" }, key))).json()) as { id: string };
  const [only] = ((await (await ctx.req(`/api/decks/${deck.id}`, { headers: { authorization: `Bearer ${key}` } })).json()) as Read).slides;
  const empty = await ctx.req(`/api/decks/${deck.id}/edits`, json({ ops: [{ op: "delete", id: only!.id, if_hash: only!.hash }] }, key));
  expect(empty.status).toBe(400);
  expect(((await empty.json()) as { error: string }).error).toContain("left with no slides");
  const [{ v }] = await ctx.db`select latest_version as v from artifacts where id = ${deck.id}`;
  expect(v).toBe(1);
});

test("a browser gets the deck with its theme and runtime; an agent downloading it gets the file as stored", async () => {
  const { req, key, id, cfg } = await withDeck();
  const page = (await (await req("/api/artifacts", json({ title: "Plain page", html: "<html><head></head><body><section><h1>Not a deck</h1></section></body></html>" }, key))).json()) as { id: string };
  const { makeViewToken } = await import("../src/crypto.ts");
  const fetchFile = (pageId: string, headers: Record<string, string>) =>
    req(`/t/${makeViewToken(cfg.secret, pageId, 1)}/index.html`, { host: contentHost(pageId), headers }).then((r) => r.text());

  const framed = await fetchFile(id, { "sec-fetch-dest": "iframe" });
  expect(framed).toContain("data-deck-runtime");
  expect(framed.indexOf("data-deck-theme")).toBeLessThan(framed.indexOf("<section"));
  const curl = await fetchFile(id, { accept: "*/*" });
  expect(curl).not.toContain("data-deck-runtime");
  expect(curl).toContain('<section data-layout="title" data-id="');
  // A page that happens to use <section> is not a deck.
  expect(await fetchFile(page.id, { "sec-fetch-dest": "iframe" })).not.toContain("data-deck-runtime");

  // A copy saved from the browser, published again, is stored without what the server added.
  expect((await req(`/api/artifacts/${id}/versions`, json({ html: framed }, key))).status).toBe(200);
  const stored = await req(`/t/${makeViewToken(cfg.secret, id, 2)}/index.html`, { host: contentHost(id), headers: { accept: "*/*" } }).then((r) => r.text());
  expect(stored).not.toContain("data-deck-runtime");
  expect(stored).not.toContain("data-deck-theme");
  expect(stored.match(/<section /g)?.length).toBe(3);
});

test("decks are their own type in lists and search, and agents make and change them over MCP", async () => {
  const { req, key, id, read } = await withDeck();
  await req("/api/artifacts", json({ title: "A page", html: "<h1>Q1 review</h1>" }, key));
  const decks = (await (await req("/api/artifacts?kind=deck", { headers: { authorization: `Bearer ${key}` } })).json()) as { artifacts: { id: string; kind: string }[] };
  expect(decks.artifacts.map((a) => [a.id, a.kind])).toEqual([[id, "deck"]]);
  // Found by a word on a slide.
  const found = (await (await req("/api/artifacts?q=merged", { headers: { authorization: `Bearer ${key}` } })).json()) as { artifacts: { id: string }[] };
  expect(found.artifacts.map((a) => a.id)).toEqual([id]);

  const transport = new StreamableHTTPClientTransport(new URL(`${APP}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
    fetch: (u, init) => req(new URL(String(u)).pathname, init as RequestInit),
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  type Out = { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as Out;

  const r = await call("read_deck", { id });
  expect(r.content[0]!.text).toContain("Notes: Open with the headline.");
  const s = (await read()).slides[2]!;
  const stale = await call("edit_deck", { id, ops: [{ op: "replace", id: s.id, if_hash: "0000000000", html: "<section><h2>Later</h2></section>" }] });
  expect(stale.isError).toBe(true);
  expect(stale.content[0]!.text).toContain(s.id);
  const ok = await call("edit_deck", { id, ops: [{ op: "set", theme: "ink" }, { op: "replace", id: s.id, if_hash: s.hash, html: "<section><h2>Later</h2></section>" }] });
  expect(ok.isError).toBeUndefined();
  expect((await read()).theme).toBe("ink");
  expect((await call("read_doc", { id })).content[0]!.text).toContain("Use read_deck");

  const made = await call("create_deck", { html: "<section><h1>From MCP</h1></section>", theme: "ink" });
  expect(made.isError).toBeUndefined();
  const madeId = made.structuredContent!.id as string;
  const page = (await (await req(`/api/artifacts/${madeId}`, { headers: { authorization: `Bearer ${key}` } })).json()) as { kind: string; title: string };
  expect([page.kind, page.title]).toEqual(["deck", "From MCP"]);
  await client.close();
});
