import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { setup } from "./helpers.ts";

/** Connects the official MCP client to the app, the same way any agent would. */
async function connect(key: string, env: Record<string, string> = {}) {
  const ctx = await setup(env);
  const realKey = key === "issue" ? await ctx.apiKey("claude-yuki") : key;
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost:8787/mcp"), {
    requestInit: { headers: { authorization: `Bearer ${realKey}` } },
    fetch: (input, init) => ctx.app.fetch(new Request(input, init)) as Promise<Response>,
  });
  const client = new Client({ name: "test-agent", version: "1.0.0" });
  await client.connect(transport);
  return { ...ctx, client };
}

test("an MCP client can publish, update, find and read artifacts", async () => {
  const { client } = await connect("issue");
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual(["add_comment", "create_deck", "create_doc", "delete_artifact", "edit_deck", "edit_doc", "get_artifact", "guide", "list_artifacts", "list_comments", "list_tags", "memory_append", "memory_edit", "memory_forget", "memory_list", "memory_read", "memory_write", "publish_artifact", "read_artifact", "read_deck", "read_doc", "reply_comment", "resolve_comment", "start_upload", "update_artifact"]);
  expect(tools.find((t) => t.name === "read_artifact")!._meta).toEqual({ "anthropic/maxResultSizeChars": 500_000 });

  const pub = await client.callTool({
    name: "publish_artifact",
    arguments: { title: "Onboarding option A", html: "<h1>Checklist</h1>", project: "onboarding", tags: ["design"] },
  });
  expect(pub.isError).toBeFalsy();
  const { id, url, version } = pub.structuredContent as { id: string; url: string; version: number };
  expect(version).toBe(1);
  expect(url).toBe(`http://localhost:8787/a/${id}`);

  const upd = await client.callTool({ name: "publish_artifact", arguments: { id, html: "<h1>Checklist v2</h1>", note: "Shorter" } });
  expect((upd.structuredContent as { version: number }).version).toBe(2);
  expect((upd.content as { text: string }[])[0]!.text).toContain("Published version 2 of");

  const found = await client.callTool({ name: "list_artifacts", arguments: { query: "onboarding" } });
  expect((found.structuredContent as { artifacts: { id: string }[] }).artifacts.map((a) => a.id)).toEqual([id]);

  const got = await client.callTool({ name: "get_artifact", arguments: { id } });
  const info = got.structuredContent as { title: string; versions: { version: number; note: string | null; by: string }[] };
  expect(info.title).toBe("Onboarding option A");
  expect(info.versions.map((v) => [v.version, v.note, v.by])).toEqual([
    [2, "Shorter", "claude-yuki"],
    [1, null, "claude-yuki"],
  ]);

  const bad = await client.callTool({ name: "publish_artifact", arguments: { title: "x", files: [{ path: "a.exe", content: "x" }] } });
  expect(bad.isError).toBe(true);
  await client.close();
});

test("agents are told to read the guide, which is brand-neutral by default", async () => {
  const { client } = await connect("issue");
  expect(client.getInstructions()).toContain("call guide");
  const { tools } = await client.listTools();
  for (const name of ["publish_artifact", "start_upload"]) {
    expect(tools.find((t) => t.name === name)!.description).toContain("guide tool first");
  }

  const all = await client.callTool({ name: "guide", arguments: {} });
  expect(all.isError).toBeFalsy();
  const text = (all.content as { text: string }[])[0]!.text;
  expect(text).toStartWith("# How to make a good page on openartifactd");
  for (const heading of ["## Pages: when and how", "## Design", "## Tools, dashboards and interactive pages", "## Diagrams", "## Check the page before you publish"]) {
    expect(text).toContain(heading);
  }
  expect(text).toContain("TL;DR");
  expect(text).toContain("| A bug or incident | Cause chain");
  expect(text).toContain("openartifactd has no house style");

  const one = await client.callTool({ name: "guide", arguments: { topic: "diagrams" } });
  const diagrams = (one.content as { text: string }[])[0]!.text;
  expect(diagrams).toStartWith("## Diagrams");
  expect(diagrams).not.toContain("## Design");

  const bad = await client.callTool({ name: "guide", arguments: { topic: "fonts" } });
  expect(bad.isError).toBe(true);
  expect((bad.content as { text: string }[])[0]!.text).toContain("pages, design, ui, diagrams, check");
  await client.close();
});

test("a server's house style is added to the guide's design topic", async () => {
  const { client } = await connect("issue", {
    SITE_NAME: "Acme Artifacts",
    HOUSE_STYLE: "Accent teal #0F766E, tint mint #CCFBF1.\\n- Dark ink text, generous whitespace.",
  });
  const design = (await client.callTool({ name: "guide", arguments: { topic: "design" } })).content as { text: string }[];
  expect(design[0]!.text).toContain("## House style for Acme Artifacts");
  expect(design[0]!.text).toContain("the house style wins");
  expect(design[0]!.text).toEndWith("Accent teal #0F766E, tint mint #CCFBF1.\n- Dark ink text, generous whitespace.");
  const check = (await client.callTool({ name: "guide", arguments: { topic: "check" } })).content as { text: string }[];
  expect(check[0]!.text).not.toContain("House style");
  await client.close();
});

test("MCP needs a valid API key", async () => {
  await expect(connect("oa_wrong")).rejects.toThrow();
});
