import { afterEach, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { APP, callScreen, contentHost, json, screenResult, setup } from "./helpers.ts";
import { makeViewToken } from "../src/crypto.ts";
import { markdownArticle, markdownTitle } from "../src/markdown.ts";

const PLAN = `---
owner: Paul
status: draft
---
# Launch plan

We ship **Markdown** pages.

## Goals
- [ ] write the guide
- [x] pick the renderer

| Step | Who |
|------|-----|
| Build | Claude |

> [!WARNING]
> Old servers show the raw file.
`;

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function withKey() {
  const ctx = await setup();
  cleanups.push(() => ctx.app.docs.close());
  const key = await ctx.apiKey("claude-paul");
  const auth = { authorization: `Bearer ${key}` };
  const file = (id: string, path: string, headers: Record<string, string>, query = "", version = 1) =>
    ctx.req(`/t/${makeViewToken(ctx.cfg.secret, id, version)}/${path}${query}`, { host: contentHost(id), headers });
  /** What the API says about an artifact: its kind and title. */
  const info = async (id: string) => (await (await ctx.req(`/api/artifacts/${id}`, { headers: auth })).json()) as { kind: string; title: string };
  return { ...ctx, key, auth, file, info };
}

test("a .md file is kept as written: a browser gets a reading page, an agent gets the bytes, and raw and download serve the file", async () => {
  const { req, key, file, info } = await withKey();
  const res = await req("/api/artifacts", json({ markdown: PLAN, project: "openartifactd" }, key));
  expect(res.status).toBe(201);
  const { id } = (await res.json()) as { id: string };
  const { kind, title } = await info(id);
  expect([kind, title]).toEqual(["markdown", "Launch plan"]);

  const page = await file(id, "index.md", { "sec-fetch-dest": "iframe" });
  expect(page.headers.get("content-type")).toStartWith("text/html");
  const html = await page.text();
  expect(html).toContain('<h2 id="goals">Goals</h2>');
  expect(html).toContain('<input type="checkbox" disabled checked> pick the renderer');
  expect(html).toContain("<td>Claude</td>");
  expect(html).toContain('<blockquote class="alert alert-warning">');
  // Front matter shows as the page's properties, not as a stray rule and paragraph.
  expect(html).toContain("<dt>owner</dt><dd>Paul</dd>");
  expect(html).not.toContain("<hr>\n<p>owner: Paul");

  // An agent downloading the file, ?raw and ?download all get it exactly as published.
  const agent = await file(id, "index.md", { accept: "*/*" });
  expect(agent.headers.get("content-type")).toStartWith("text/markdown");
  expect(await agent.text()).toBe(PLAN);
  const raw = await file(id, "index.md", { "sec-fetch-dest": "document" }, "?raw");
  expect(raw.headers.get("content-type")).toStartWith("text/plain");
  expect(await raw.text()).toBe(PLAN);
  const dl = await file(id, "index.md", { "sec-fetch-dest": "document" }, "?download");
  expect(dl.headers.get("content-disposition")).toBe('attachment; filename="index.md"');
  expect(await dl.text()).toBe(PLAN);
});

test("a lone .md upload becomes Markdown: titled from its heading, front matter or file name, listed by type and found by its words", async () => {
  const { req, auth, info, db } = await withKey();
  const upload = async (name: string, text: string, fields: Record<string, string> = {}) => {
    const form = new FormData();
    form.append("file", new File([text], name));
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    const r = await req("/api/artifacts", { method: "POST", headers: auth, body: form });
    expect(r.status).toBe(201);
    const { id } = (await r.json()) as { id: string };
    return { id, ...(await info(id)) };
  };
  const readme = await upload("README.md", "# Openartifactd\n\nPublish pages from agents with *zebra* stripes. See [the docs](docs/quokka-guide.md).\n");
  const titled = await upload("notes.md", "---\ntitle: Weekly notes\n---\nNo heading here.\n");
  const bare = await upload("launch-check_list.md", "Just a list.\n");
  await req("/api/artifacts", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ html: "<title>A page</title><p>zebra</p>" }) });
  expect([readme.kind, readme.title]).toEqual(["markdown", "Openartifactd"]);
  expect(titled.title).toBe("Weekly notes");
  expect(bare.title).toBe("launch check list");

  const list = async (q: string) => ((await (await req(`/api/artifacts?${q}`, { headers: auth })).json()) as { artifacts: { id: string }[] }).artifacts.map((a) => a.id).sort();
  expect(await list("kind=markdown")).toEqual([readme.id, titled.id, bare.id].sort());
  const listed = (await (await req("/api/artifacts?kind=markdown", { headers: auth })).json()) as { artifacts: { title: string }[] };
  expect(listed.artifacts.length).toBe(3);
  // Search reads the text a person sees: "zebra stripes" is a phrase there, though the file has *zebra* stripes.
  expect(await list(`q=${encodeURIComponent('"zebra stripes"')}`)).toEqual([readme.id]);
  // The text kept for search snippets is what the page shows, without Markdown's marks.
  const [{ body }] = await db`select body from artifacts where id = ${readme.id}`;
  expect(body).toBe("Openartifactd Publish pages from agents with zebra stripes. See the docs .");
});

test("refused: kind markdown with no .md file, HTML as a new version of Markdown, and html with markdown in one call", async () => {
  const { req, key, info } = await withKey();
  const noMd = await req("/api/artifacts", json({ kind: "markdown", html: "<p>hi</p>" }, key));
  expect(noMd.status).toBe(400);
  expect(((await noMd.json()) as { error: string }).error).toContain(".md file");

  const { id } = (await (await req("/api/artifacts", json({ markdown: "# One" }, key))).json()) as { id: string };
  const asHtml = await req(`/api/artifacts/${id}/versions`, json({ html: "<p>two</p>" }, key));
  expect(asHtml.status).toBe(400);
  const next = await req(`/api/artifacts/${id}/versions`, json({ markdown: "# Two" }, key));
  expect(next.status).toBe(200);

  const both = await req("/api/artifacts", json({ html: "<p>a</p>", markdown: "# b" }, key));
  expect(both.status).toBe(400);
  // A page with a .md file beside its HTML stays a page.
  const page = await req("/api/artifacts", json({ files: [{ path: "index.html", content: "<title>Docs</title>" }, { path: "notes.md", content: "# Notes" }] }, key));
  expect((await info(((await page.json()) as { id: string }).id)).kind).toBe("page");
});

test("agents publish Markdown over MCP and find it by type", async () => {
  const { req, key } = await withKey();
  const transport = new StreamableHTTPClientTransport(new URL(`${APP}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
    fetch: (u, init) => req(new URL(String(u)).pathname, init as RequestInit),
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  type Out = { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as Out;

  await call("publish_artifact", { html: "<title>A page</title>" });
  const made = await call("publish_artifact", { markdown: "# Release notes\n\n- Markdown pages\n" });
  expect(made.isError).toBeUndefined();
  const id = made.structuredContent!.id as string;
  const listed = await call("list_artifacts", { kind: "markdown" });
  expect(listed.content[0]!.text).toContain(`Release notes (markdown, id ${id}`);
  expect(listed.content[0]!.text).not.toContain("A page");
  const upload = await call("start_upload", { kind: "markdown" });
  expect(upload.content[0]!.text).toContain("file:README.md=@README.md");
  await client.close();
});

test("a reading page loads its fonts, and Mermaid only when it has a diagram, from the content host", async () => {
  const { req, key, file } = await withKey();
  const plain = (await (await req("/api/artifacts", json({ markdown: "# Plain" }, key))).json()) as { id: string };
  const diagram = (await (await req("/api/artifacts", json({ markdown: "# Flow\n\n```mermaid\ngraph LR; A-->B\n```\n" }, key))).json()) as { id: string };
  const page = (id: string) => file(id, "index.md", { "sec-fetch-dest": "iframe" }).then((r) => r.text());
  expect(await page(plain.id)).not.toContain("/_md/mermaid.js");
  const flow = await page(diagram.id);
  expect(flow).toContain('<script src="/_md/mermaid.js"');
  expect(flow).toContain('<pre class="mermaid">graph LR; A--&gt;B');

  const asset = (path: string) => req(path, { host: contentHost(diagram.id) });
  const font = await asset("/_md/plex-sans-400.woff2");
  expect([font.status, font.headers.get("content-type")]).toEqual([200, "font/woff2"]);
  expect((await asset("/_md/mermaid.js")).status).toBe(200);
  expect((await asset("/_md/other.js")).status).toBe(404);
});

test("Copy to an editable doc makes a doc from the version's file, in the same project with the same tags", async () => {
  const { req, key, session, db } = await withKey();
  const { id } = (await (await req("/api/artifacts", json({ markdown: PLAN, project: "openartifactd", tags: ["plan"] }, key))).json()) as { id: string };
  const page = (await (await req("/api/artifacts", json({ html: "<title>Page</title>" }, key))).json()) as { id: string };
  const cookie = await session("paul");

  const made = (await screenResult(await callScreen(req, "docFromMarkdown", cookie, { id, version: 1 }))) as { id: string };
  const [doc] = await db`select kind, title, project, tags from artifacts where id = ${made.id}`;
  expect([doc!.kind, doc!.title, doc!.project, doc!.tags]).toEqual(["doc", "Launch plan", "openartifactd", ["plan"]]);
  const md = await (await req(`/api/docs/${made.id}/export.md`, { headers: { cookie } })).text();
  expect(md).toContain("## Goals");
  expect(md).not.toContain("owner: Paul");
  // A callout has no block in a doc: it stays a quote, led by its name.
  expect(md).toContain("**Warning**");
  expect(md).not.toContain("[!WARNING]");
  // The Markdown artifact is untouched, and only Markdown can be copied this way.
  const [orig] = await db`select kind, latest_version from artifacts where id = ${id}`;
  expect([orig!.kind, orig!.latest_version]).toEqual(["markdown", 1]);
  expect("thrown" in (await screenResult(await callScreen(req, "docFromMarkdown", cookie, { id: page.id, version: 1 })))).toBe(true);
});

test("Markdown rendering: unique heading ids, callouts, and titles from a heading or front matter", () => {
  const { html, env } = markdownArticle("# Plan\n\n## Risks\n\ntext\n\n## Risks\n\n> [!TIP]\n> Short one.\n\n> plain quote\n");
  expect(env.headings!.map((h) => h.id)).toEqual(["plan", "risks", "risks-1"]);
  expect(html).toContain('<blockquote class="alert alert-tip">\n<p><span class="alert-title">Tip</span>Short one.</p>');
  expect(html).toContain("<blockquote>\n<p>plain quote</p>");
  expect(markdownTitle("Setext title\n============\n")).toBe("Setext title");
  expect(markdownTitle("---\ntitle: \"From front matter\"\n---\n# Heading\n")).toBe("From front matter");
  // A rule at the top with plain text under it is not front matter: the text stays on the page.
  expect(markdownArticle("---\nJust text\n---\n# Real\n").html).toContain("Just text");
});
