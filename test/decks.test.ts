import { afterEach, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { APP, callScreen, contentHost, json, screenResult, setup } from "./helpers.ts";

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

// ----- people editing in the browser, and comments on slides -----

async function withPerson(html = DECK) {
  const t = await withDeck(html);
  const cookie = await t.session("yuki");
  const screen = <T = Record<string, unknown>>(name: string, data?: unknown) => callScreen(t.req, name, cookie, data).then((r) => screenResult<T>(r));
  type Live = { id: string; hash: string; title: string; notes: string };
  type Edited = { version: number; slides: Live[]; error?: string; conflict?: boolean };
  const editAs = (ops: unknown[]) => screen<Edited>("editDeck", { id: t.id, ops }) as Promise<Edited>;
  const stored = async () => {
    const v = (await t.read()).version;
    return (await t.storage.get(`a/${t.id}/v${v}/index.html`)) ?? (await t.read()).slides.map((s) => s.html).join("");
  };
  const versions = async () => (await t.db`select version, note, open_by from versions where artifact_id = ${t.id} order by version`) as { version: number; note: string | null; open_by: number | null }[];
  return { ...t, cookie, screen, editAs, stored, versions };
}

test("typing on a slide changes that one piece of text, and a person's run of edits is one version", async () => {
  const { read, editAs, versions } = await withPerson();
  const [title, big] = (await read()).slides;
  // Block 1 of the title slide is p.sub ("What shipped"); the heading (block 0) and the notes must not move.
  const one = await editAs([{ op: "text", id: title!.id, if_hash: title!.hash, block: 1, html: "What we <b>shipped</b>", was: "What shipped" }]);
  expect(one.error).toBeUndefined();
  const now = (await read()).slides[0]!;
  expect(now.html).toContain('<p class="sub">What we <b>shipped</b></p>');
  expect(now.html).toContain("<h1>Q1 review</h1>");
  expect(now.notes).toBe("Open with the headline.");

  // The next edit uses the hash the last one returned, and goes into the same version.
  const h = one.slides.find((s) => s.id === big!.id)!.hash;
  const two = await editAs([{ op: "text", id: big!.id, if_hash: h, block: 0, html: "31", was: "28" }]);
  expect(two.version).toBe(one.version);
  expect((await read()).slides[1]!.title).toBe("31 pull requests merged");
  expect((await versions()).map((v) => [v.version, v.note])).toEqual([
    [1, null],
    [2, "Edits by yuki"],
  ]);
});

test("a person's next edit starts a new version once they saved, an agent changed the deck, or ten quiet minutes passed", async () => {
  const { read, editAs, versions, screen, edit, db, id } = await withPerson();
  const text = async (words: string) => {
    const s = (await read()).slides[2]!;
    const was = s.html.match(/<h2>([^<]*)<\/h2>/)![1]!;
    return editAs([{ op: "text", id: s.id, if_hash: s.hash, block: 0, html: words, was }]);
  };
  expect((await text("Next up")).version).toBe(2);

  // Save version: the note goes on v2, and the next edit is v3.
  expect(await screen("saveDeckVersion", { id, note: "Renamed the last slide" })).toEqual({ version: 2 });
  expect((await text("Then")).version).toBe(3);

  // An agent's edit is its own version; the person's next edit doesn't go into it.
  const s = (await read()).slides[0]!;
  expect((await edit({ ops: [{ op: "notes", id: s.id, if_hash: s.hash, notes: "Agent note" }] })).status).toBe(200);
  expect((await text("After the agent")).version).toBe(5);

  // Ten quiet minutes later, a new one.
  await db`update versions set edited_at = now() - interval '11 minutes' where artifact_id = ${id} and version = 5`;
  expect((await text("Much later")).version).toBe(6);
  expect((await versions()).map((v) => v.note)).toEqual([null, "Renamed the last slide", "Edits by yuki", null, "Edits by yuki", "Edits by yuki"]);
});

test("a text edit is refused, changing nothing, when the slide changed since, the text moved, or the typing would break the slide", async () => {
  const { read, editAs, edit, versions } = await withPerson();
  const s = (await read()).slides[2]!;
  // An agent changes the slide first, somewhere other than the heading the person is about to change.
  expect((await edit({ ops: [{ op: "replace", id: s.id, if_hash: s.hash, html: "<section><h2>Next</h2><ul><li>Decks</li><li>Export</li><li>Docs</li></ul></section>" }] })).status).toBe(200);
  const stale = await editAs([{ op: "text", id: s.id, if_hash: s.hash, block: 0, html: "Mine", was: "Next" }]);
  expect(stale.conflict).toBe(true);

  const now = (await read()).slides[2]!;
  // The person saw other text in that place (their copy is out of date): nothing changes.
  const moved = await editAs([{ op: "text", id: now.id, if_hash: now.hash, block: 0, html: "Mine", was: "Later" }]);
  expect(moved.conflict).toBe(true);
  // Markup that would close the slide or add one is refused.
  const broken = await editAs([{ op: "text", id: now.id, if_hash: now.hash, block: 0, html: "a</h2></section><section><h2>b", was: "Next" }]);
  expect(broken.error).toBeDefined();
  expect((await read()).slides.map((x) => x.title)).toEqual(["Q1 review", "28 pull requests merged", "Next"]);
  expect((await read()).slides[2]!.html).toContain("<li>Docs</li>");
  expect((await versions()).length).toBe(2);
});

test("comments are pinned to a slide: people and agents see the same threads, and they follow the slide when it moves", async () => {
  const { read, screen, edit, req, key, id } = await withPerson();
  const [first, , last] = (await read()).slides;
  const made = (await screen<{ thread: string }>("deckComment", { id, action: "add", slide: last!.id, markdown: "Is this the right ask?" })) as { thread: string };
  expect(made.thread).toBeTruthy();

  const transport = new StreamableHTTPClientTransport(new URL(`${APP}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
    fetch: (u, init) => req(new URL(String(u)).pathname, init as RequestInit),
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  type Out = { content: { text: string }[]; isError?: boolean };
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as Out;

  expect((await call("list_comments", { id })).content[0]!.text).toContain(`on slide ${last!.id} (3: Next)`);
  expect((await call("read_deck", { id })).content[0]!.text).toContain("Is this the right ask?");
  expect((await call("reply_comment", { id, thread: made.thread, markdown: "Yes, keep it." })).isError).toBeUndefined();
  const agent = await call("add_comment", { id, slide: first!.id, markdown: "Add the date here." });
  expect(agent.isError).toBeUndefined();
  expect((await call("add_comment", { id, slide: "nope", markdown: "x" })).isError).toBe(true);

  // The slide moves to the front: its thread goes with it.
  expect((await edit({ ops: [{ op: "move", id: last!.id, before: first!.id }] })).status).toBe(200);
  const listed = (await call("list_comments", { id })).content[0]!.text;
  expect(listed).toContain(`on slide ${last!.id} (1: Next)`);
  expect(listed).toContain("claude-yuki");

  // The viewer gets both threads, with the agent's reply, and resolving hides one from agents' open list.
  const page = (await screen<{ deck: { threads: { id: string; slide: string; comments: { by: string; markdown: string }[] }[] } }>("viewerData", { id, search: {} })) as {
    deck: { threads: { id: string; slide: string; comments: { by: string; markdown: string }[] }[] };
  };
  expect(page.deck.threads.map((t) => [t.slide, t.comments.map((c) => c.by)])).toEqual([
    [last!.id, ["yuki", "agent:claude-yuki"]],
    [first!.id, ["agent:claude-yuki"]],
  ]);
  expect((await screen("deckComment", { id, action: "resolve", thread: made.thread, resolved: true })) as object).toEqual({ ok: true });
  const open = (await call("list_comments", { id })).content[0]!.text;
  expect(open).not.toContain("right ask");
  expect(open).toContain("Add the date here.");
  await client.close();
});

test("the history names only the slides a version changed: a moved slide is one move, not a shift of every slide", async () => {
  const { read, edit, screen, id } = await withPerson();
  const [a, b, c] = (await read()).slides;
  expect((await edit({ ops: [{ op: "move", id: c!.id, before: a!.id }] })).status).toBe(200);
  expect((await edit({ ops: [{ op: "notes", id: b!.id, if_hash: b!.hash, notes: "New note" }, { op: "insert", html: "<section><h2>Extra</h2></section>" }, { op: "delete", id: a!.id, if_hash: a!.hash }] })).status).toBe(200);
  type H = { version: number; changes: { id: string; change: string }[] }[];
  const h = (await screen<H>("deckHistory", { id })) as H;
  const extra = (await read()).slides.find((s) => s.title === "Extra")!;
  expect(h.map((x) => [x.version, x.changes])).toEqual([
    [3, [{ id: b!.id, change: "changed" }, { id: extra.id, change: "added" }, { id: a!.id, change: "removed" }]],
    [2, [{ id: c!.id, change: "moved" }]],
    [1, [a, b, c].map((s) => ({ id: s!.id, change: "added" }))],
  ]);
});
