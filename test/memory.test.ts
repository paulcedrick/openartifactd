// Project memory (src/memory.ts): agents start a session with a project's MEMORY.md and the rules, keep notebooks up
// to date without overwriting each other, and forget what turned out wrong; people can restore it for 30 days.

import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { APP, json, setup } from "./helpers.ts";
import { Artifacts } from "../src/artifacts.ts";
import { FIRST_WORKSPACE as W1, Workspaces } from "../src/workspaces.ts";
import type { Extension } from "../src/extension.ts";

type Ctx = Awaited<ReturnType<typeof setup>>;
type Result = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };

/** The official MCP client, connected with a key, optionally to /mcp?project=… */
async function agent(t: Ctx, key: string, project?: string) {
  const url = new URL(`${APP}/mcp${project ? `?project=${encodeURIComponent(project)}` : ""}`);
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
    fetch: (input, init) => t.app.fetch(new Request(input, init)) as Promise<Response>,
  });
  const client = new Client({ name: "test-agent", version: "1.0.0" });
  await client.connect(transport);
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as Result;
  return { client, call };
}

const text = (r: Result) => r.content.map((c) => c.text).join("\n");
const version = (r: Result) => r.structuredContent!.version as string;
const notebook = (title: string, description: string, body: string) => `---\nname: ${title}\ndescription: ${description}\n---\n${body}\n`;

test("a session opened in a project starts with its rules and index; one opened with none lists the projects that have memory", async () => {
  const t = await setup();
  const key = await t.apiKey("claude-ana");
  const a = await agent(t, key, "openartifactd");
  // Nothing saved yet: the session is told how to start it.
  expect(a.client.getInstructions()).toContain('memory_write MEMORY.md with if_version "new"');
  const idx = await a.call("memory_write", { name: "MEMORY.md", text: "# openartifactd memory\n- Release rule: tag a release when a feature merges.\n", if_version: "new" });
  expect(idx.isError).toBeFalsy();
  await a.client.close();

  const next = await agent(t, key, "openartifactd");
  const start = next.client.getInstructions()!;
  expect(start).toContain("Release rule: tag a release when a feature merges.");
  expect(start).toContain("Never save keys, passwords or other secrets");
  // The project's tools default to the one in the link.
  // Claude Code shows the structured result instead of the text, so the rules must be in it too.
  const index = await next.call("memory_read", { name: "MEMORY.md" });
  expect(index.structuredContent!.text).toContain("Release rule");
  expect(index.structuredContent!.rules).toContain("Never save keys, passwords or other secrets");

  // An index too long for the start text (Claude Code keeps about 4,000 characters) isn't sent half: the session is told to read it.
  const long = `# openartifactd memory\n${Array.from({ length: 60 }, (_, i) => `- Fact ${i}: a line about the deploy, region and keys.`).join("\n")}\n- LAST LINE\n`;
  await next.call("memory_write", { name: "MEMORY.md", text: long, if_version: version(await next.call("memory_read", { name: "MEMORY.md" })) });
  const crowded = await agent(t, key, "openartifactd");
  const startLong = crowded.client.getInstructions()!;
  expect(startLong.length).toBeLessThanOrEqual(3_800);
  expect(startLong).not.toContain("Fact 0");
  expect(startLong).toContain("too long to send here. Read it with memory_read MEMORY.md");

  const elsewhere = await agent(t, key);
  expect(elsewhere.client.getInstructions()).toContain("Projects with memory: openartifactd.");
  expect((await elsewhere.call("memory_list", {})).structuredContent!.projects).toEqual([expect.objectContaining({ project: "openartifactd", notebooks: 1 })]);
  const noProject = await elsewhere.call("memory_read", { name: "MEMORY.md" });
  expect(noProject.isError).toBe(true);
  expect(text(noProject)).toContain("pass project");
});

test("a change made with an old version is refused with the current text and who made it, and nothing is lost", async () => {
  const t = await setup();
  const ana = await agent(t, await t.apiKey("claude-ana"), "cloud");
  const codex = await agent(t, await t.apiKey("codex-ben"), "cloud");
  const first = await ana.call("memory_write", { name: "deploy.md", text: notebook("Deploy", "Read before deploying", "- Runs on Coolify."), if_version: "new" });
  const v1 = version(first);

  // Both read version 1; codex saves first.
  expect((await codex.call("memory_append", { name: "deploy.md", text: "- DNS moved to Cloudflare.", if_version: v1 })).isError).toBeFalsy();
  const late = await ana.call("memory_edit", { name: "deploy.md", old_text: "Coolify", new_text: "Coolify (coolify.example.com)", if_version: v1 });
  expect(late.isError).toBe(true);
  expect(text(late)).toContain("changed since you read it (codex-ben");
  const current = late.structuredContent!.current as { text: string; version: string };
  expect(current.text).toContain("DNS moved to Cloudflare.");

  // Retried with the version it was handed, the edit lands on top of codex's line.
  expect((await ana.call("memory_edit", { name: "deploy.md", old_text: "Coolify", new_text: "Coolify (coolify.example.com)", if_version: current.version })).isError).toBeFalsy();
  const now = await ana.call("memory_read", { name: "deploy.md" });
  expect(now.structuredContent!.text).toBe(notebook("Deploy", "Read before deploying", "- Runs on Coolify (coolify.example.com).\n- DNS moved to Cloudflare.").replace(/\n$/, "") + "\n");

  // Creating what exists, and changing without a version, are refused too.
  expect(text(await codex.call("memory_write", { name: "deploy.md", text: notebook("Deploy", "x", "- y"), if_version: "new" }))).toContain("already exists");
  expect((await codex.call("memory_append", { name: "deploy.md", text: "- z", if_version: "" })).isError).toBe(true);
  expect(text(await ana.call("memory_read", { name: "deploy.md" }))).not.toContain("- z");
});

test("two agents saving the same version at the same moment: one wins, the other is told to merge", async () => {
  const t = await setup();
  const a = await agent(t, await t.apiKey("claude-ana"), "cloud");
  const b = await agent(t, await t.apiKey("codex-ben"), "cloud");
  const v = version(await a.call("memory_write", { name: "deploy.md", text: notebook("Deploy", "d", "- one"), if_version: "new" }));
  const results = await Promise.all([
    ...Array.from({ length: 4 }, (_, i) => a.call("memory_append", { name: "deploy.md", text: `- from ana ${i}`, if_version: v })),
    ...Array.from({ length: 4 }, (_, i) => b.call("memory_append", { name: "deploy.md", text: `- from ben ${i}`, if_version: v })),
  ]);
  expect(results.filter((r) => !r.isError)).toHaveLength(1);
  const saved = (await a.call("memory_read", { name: "deploy.md" })).structuredContent!.text as string;
  expect(saved.match(/- from (ana|ben)/g)).toHaveLength(1);
});

test("notebooks need a name and description, sizes are capped, and edits must match once", async () => {
  const t = await setup();
  const a = await agent(t, await t.apiKey("claude-ana"), "cloud");

  const bare = await a.call("memory_write", { name: "deploy.md", text: "- Runs on Coolify.", if_version: "new" });
  expect(bare.isError).toBe(true);
  expect(text(bare)).toContain("needs front matter with a name and a description");
  expect(text(await a.call("memory_write", { name: "Deploy Notes.md", text: notebook("D", "d", "x"), if_version: "new" }))).toContain("try deploy-notes.md");

  const big = await a.call("memory_write", { name: "MEMORY.md", text: `# m\n${"- a line about one notebook\n".repeat(320)}`, if_version: "new" });
  expect(big.isError).toBe(true);
  expect(text(big)).toContain("over its 8 KB limit");
  expect((await a.call("memory_write", { name: "huge.md", text: notebook("Huge", "h", "x".repeat(33 * 1024)), if_version: "new" })).isError).toBe(true);

  // Over 4 KB saves, with a reminder to split; a notebook missing from the index gets a reminder to add its line.
  const long = await a.call("memory_write", { name: "long.md", text: notebook("Long", "Read for everything", "x".repeat(5 * 1024)), if_version: "new" });
  expect(long.isError).toBeFalsy();
  expect(text(long)).toContain("split it by subject");
  expect(text(long)).toContain("Add long.md to MEMORY.md now, one line: - [Long](long.md): Read for everything");

  const twice = await a.call("memory_write", { name: "pins.md", text: notebook("Pins", "p", "- pin a\n- pin a"), if_version: "new" });
  expect(text(await a.call("memory_edit", { name: "pins.md", old_text: "pin a", new_text: "pin b", if_version: version(twice) }))).toContain("2 times");
  expect(text(await a.call("memory_edit", { name: "pins.md", old_text: "pin c", new_text: "pin b", if_version: version(twice) }))).toContain("isn't in pins.md");
});

test("text that looks like a key or password is refused", async () => {
  const t = await setup();
  const a = await agent(t, await t.apiKey("claude-ana"), "cloud");
  for (const secret of ["ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8", "TASQMATE_API_KEY=tq_9f8e7d6c5b4a39281706f5e4", "-----BEGIN OPENSSH PRIVATE KEY-----"]) {
    const r = await a.call("memory_write", { name: "keys.md", text: notebook("Keys", "k", `- ${secret}`), if_version: "new" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("never save secrets");
  }
  // Naming where a secret lives is fine.
  expect((await a.call("memory_write", { name: "keys.md", text: notebook("Keys", "k", "- The key is in $TASQMATE_API_KEY."), if_version: "new" })).isError).toBeFalsy();
});

test("forgetting hides a notebook from agents and takes its index line out; people restore it, line and all, for 30 days", async () => {
  const t = await setup();
  const key = await t.apiKey("claude-ana");
  const a = await agent(t, key, "cloud");
  const idx = await a.call("memory_write", { name: "MEMORY.md", text: "# cloud memory\n- [Pricing](pricing.md): plans and prices\n- Region: eu-west.\n", if_version: "new" });
  const p = await a.call("memory_write", { name: "pricing.md", text: notebook("Pricing", "Read before changing plans", "- Team is $29."), if_version: "new" });
  expect(text(p)).not.toContain("Add pricing.md");

  expect(text(await a.call("memory_forget", { name: "pricing.md", if_version: version(p), reason: "" }))).toContain("Give a reason");
  expect(text(await a.call("memory_forget", { name: "MEMORY.md", if_version: version(idx), reason: "x" }))).toContain("can't be forgotten");
  const gone = await a.call("memory_forget", { name: "pricing.md", if_version: version(p), reason: "Prices changed; the plan page has them" });
  expect(gone.isError).toBeFalsy();

  expect((await a.call("memory_read", { name: "pricing.md" })).isError).toBe(true);
  expect(((await a.call("memory_list", {})).structuredContent!.notebooks as { name: string }[]).map((n) => n.name)).toEqual(["MEMORY.md"]);
  expect((await a.call("memory_read", { name: "MEMORY.md" })).structuredContent!.text).toBe("# cloud memory\n- Region: eu-west.\n");
  const next = await agent(t, key, "cloud");
  expect(next.client.getInstructions()).not.toContain("pricing.md");

  // People see it in the forgotten list, with the reason, and bring it back.
  const cookie = await t.session("ana");
  const listed = (await (await t.req("/api/projects/cloud/memory?forgotten=1", { headers: { cookie } })).json()) as { forgotten: { id: number; name: string; reason: string }[] };
  expect(listed.forgotten.map((f) => [f.name, f.reason])).toEqual([["pricing.md", "Prices changed; the plan page has them"]]);
  const back = await t.req(`/api/projects/cloud/memory/forgotten/${listed.forgotten[0]!.id}/restore`, { method: "POST", headers: { cookie, origin: APP } });
  expect(back.status).toBe(200);
  expect(text(await a.call("memory_read", { name: "pricing.md" }))).toContain("Team is $29.");
  expect((await a.call("memory_read", { name: "MEMORY.md" })).structuredContent!.text).toContain("- [Pricing](pricing.md): plans and prices");

  // After 30 days it can't be restored: it's gone.
  const again = await a.call("memory_read", { name: "pricing.md" });
  await a.call("memory_forget", { name: "pricing.md", if_version: version(again), reason: "Old" });
  await t.db`update memory_notebooks set forgotten_at = now() - interval '31 days' where name = 'pricing.md'`;
  const later = (await (await t.req("/api/projects/cloud/memory?forgotten=1", { headers: { cookie } })).json()) as { forgotten: unknown[] };
  expect(later.forgotten).toEqual([]);
  expect((await t.db`select count(*)::int as n from memory_notebooks where name = 'pricing.md'`)[0].n).toBe(0);
});

test("an agent's repository name finds the project pages already use, and another workspace's memory stays out of reach", async () => {
  const t = await setup({ WORKSPACES: "many" });
  const key = await t.apiKey("claude-ana");
  await t.req("/api/artifacts", json({ html: "<title>Plan</title>", project: "Open Artifactd" }, key));
  const a = await agent(t, key, "openartifactd");
  const w = await a.call("memory_write", { name: "MEMORY.md", text: "# m\n- Fact one.\n", if_version: "new" });
  expect(w.structuredContent!.project).toBe("Open Artifactd");
  expect(a.client.getInstructions()).toContain('This session\'s project is "Open Artifactd"');

  const owner = await t.auth.upsertUser({ provider: "github", subject: "9", login: "zed", name: "Zed", email: null, avatar_url: null });
  const w2 = (await new Workspaces(t.db).create({ name: "Two" }, owner.id)).id;
  const other = (await t.auth.createKey(w2, "intruder", owner.id)).key;
  const r = await t.req("/api/projects/Open%20Artifactd/memory/MEMORY.md", { headers: { authorization: `Bearer ${other}` } });
  expect(r.status).toBe(404);
  const b = await agent(t, other, "Open Artifactd");
  expect(b.client.getInstructions()).not.toContain("Fact one.");
  expect((await b.call("memory_list", {})).structuredContent!.notebooks).toEqual([]);
});

test("the HTTP API reads and saves notebooks with ETag and If-Match, and refuses a stale save", async () => {
  const t = await setup();
  const key = await t.apiKey("script");
  const auth = { authorization: `Bearer ${key}` };
  const put = (body: string, h: Record<string, string>) => t.req("/api/projects/docs/memory/style.md", { method: "PUT", headers: { ...auth, "content-type": "text/markdown", ...h }, body });
  const made = await put(notebook("Style", "Read before writing docs", "- Sentence case."), { "if-none-match": "*" });
  expect(made.status).toBe(201);
  const etag = made.headers.get("etag")!;
  const got = await t.req("/api/projects/docs/memory/style.md", { headers: { ...auth, accept: "text/markdown" } });
  expect(got.headers.get("etag")).toBe(etag);
  expect(await got.text()).toContain("- Sentence case.");
  expect((await put(notebook("Style", "Read before writing docs", "- Title case."), { "if-match": etag })).status).toBe(200);
  const stale = await put(notebook("Style", "Read before writing docs", "- Lower case."), { "if-match": etag });
  expect(stale.status).toBe(409);
  expect(((await stale.json()) as { current: { text: string } }).current.text).toContain("Title case");
  // The plugin's start hook reads the rules and index as one text.
  const start = await t.req("/api/projects/docs/memory/start", { headers: auth });
  expect(await start.text()).toContain('This session\'s project is "docs"');
  expect((await t.req("/api/projects/docs/memory/style.md")).status).toBe(401);
});

test("memory counts toward storage, and a storage limit refuses a save", async () => {
  let full = false;
  const extension: Extension = { limits: { check: async (_ws, a) => (a.kind === "storage.add" && full ? { ok: false, reason: "Storage is full (1 GB)." } : { ok: true }) } };
  const t = await setup({}, { extension });
  const a = await agent(t, await t.apiKey("claude-ana"), "cloud");
  const body = notebook("Deploy", "d", "x".repeat(1000));
  await a.call("memory_write", { name: "deploy.md", text: body, if_version: "new" });
  const usage = await new Artifacts(t.db, t.storage, 1 << 20).usage(W1);
  // The notebook's text, and the change that recorded it.
  expect(usage.memoryBytes).toBe(2 * Buffer.byteLength(body));
  expect(usage.bytes).toBe(usage.memoryBytes);
  full = true;
  const refused = await a.call("memory_write", { name: "more.md", text: notebook("More", "m", "- y"), if_version: "new" });
  expect(refused.isError).toBe(true);
  expect(text(refused)).toContain("Storage is full");
});

test("the guide has a memory topic with the rules, apart from the whole guide", async () => {
  const t = await setup();
  const a = await agent(t, await t.apiKey("claude-ana"));
  const topic = text(await a.call("guide", { topic: "memory" }));
  expect(topic).toContain("## Project memory");
  expect(topic).toContain("memory_forget");
  expect(text(await a.call("guide", {}))).not.toContain("## Project memory");
});
