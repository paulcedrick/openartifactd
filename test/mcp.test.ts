import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { setup } from "./helpers.ts";

/** Connects the official MCP client to the app, the same way any agent would. */
async function connect(key: string) {
  const ctx = await setup();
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
  expect(tools.map((t) => t.name).sort()).toEqual(["add_comment", "create_doc", "edit_doc", "get_artifact", "list_artifacts", "list_comments", "publish_artifact", "read_artifact", "read_doc", "reply_comment", "resolve_comment", "start_upload"]);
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

test("MCP needs a valid API key", async () => {
  await expect(connect("oa_wrong")).rejects.toThrow();
});
