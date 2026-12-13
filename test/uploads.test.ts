import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { INLINE_LIMIT } from "../src/mcp.ts";
import { contentHost, setup } from "./helpers.ts";
import { FIRST_WORKSPACE as W1 } from "../src/workspaces.ts";

type Text = { text: string }[];

async function connect(label = "claude-yuki") {
  const ctx = await setup();
  const key = await ctx.apiKey(label);
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost:8787/mcp"), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
    fetch: (input, init) => ctx.app.fetch(new Request(input, init)) as Promise<Response>,
  });
  const client = new Client({ name: "claude-code", version: "1.0.0" });
  await client.connect(transport);
  return { ...ctx, key, client };
}

/** What `curl -F 'file:<path>=@<file>'` sends. */
function form(files: Record<string, string>, fields: Record<string, string> = {}) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  for (const [path, body] of Object.entries(files)) f.append(`file:${path}`, new File([body], path.split("/").pop()!));
  return { method: "POST", body: f };
}

const uploadPath = (structured: unknown) => new URL((structured as { upload_url: string }).upload_url).pathname;

test("start_upload gives a one-time link that publishes files without the API key", async () => {
  const { client, req } = await connect();
  const start = await client.callTool({ name: "start_upload", arguments: { title: "Infra plan", project: "infra", tags: ["Plan"], note: "First cut" } });
  expect(start.isError).toBeFalsy();
  const s = start.structuredContent as { upload_url: string; command: string; artifact_id: null };
  expect(s.upload_url).toMatch(/^http:\/\/localhost:8787\/u\/[A-Za-z0-9]{43}$/);
  expect(s.command).toBe(`curl -sS --fail-with-body ${s.upload_url} -F 'file:index.html=@index.html'`);
  expect((start.content as Text)[0]!.text).toContain("This creates a new artifact.");

  const res = await req(uploadPath(s), form({ "index.html": "<h1>Plan</h1><link href=assets/app.css>", "assets/app.css": "h1{}" }));
  expect(res.status).toBe(201);
  const made = (await res.json()) as { id: string; version: number; url: string };
  expect(made.version).toBe(1);
  expect(made.url).toBe(`http://localhost:8787/a/${made.id}`);

  // The link is spent.
  const again = await req(uploadPath(s), form({ "index.html": "<h1>x</h1>" }));
  expect(again.status).toBe(404);
  expect(((await again.json()) as { error: string }).error).toContain("start_upload");

  const got = await client.callTool({ name: "get_artifact", arguments: { id: made.id } });
  const info = got.structuredContent as { title: string; project: string; tags: string[]; versions: { note: string; by: string }[] };
  expect([info.title, info.project, info.tags]).toEqual(["Infra plan", "infra", ["plan"]]);
  expect(info.versions[0]).toMatchObject({ note: "First cut", by: "claude-yuki" });

  // A new version at the same link; fields sent with the upload win over start_upload's.
  const next = await client.callTool({ name: "start_upload", arguments: { id: made.id.toUpperCase(), note: "from start_upload" } });
  expect((next.content as Text)[0]!.text).toContain(`new version of ${made.id}`);
  const v2 = await req(uploadPath(next.structuredContent), form({ "index.html": "<h1>Plan v2</h1>" }, { note: "Shorter" }));
  expect(v2.status).toBe(200);
  expect(await v2.json()).toMatchObject({ id: made.id, version: 2 });
  const after = (await client.callTool({ name: "get_artifact", arguments: { id: made.id } })).structuredContent as typeof info;
  expect(after.versions[0]!.note).toBe("Shorter");
  expect(after.title).toBe("Infra plan");
});

test("a refused upload keeps the link usable; bad ids, expiry and revoked keys are refused", async () => {
  const { client, req, db, auth } = await connect();
  const bad = await client.callTool({ name: "start_upload", arguments: { id: "nosuch12" } });
  expect(bad.isError).toBe(true);
  expect((bad.content as Text)[0]!.text).toContain("No artifact with id nosuch12");

  const start = await client.callTool({ name: "start_upload", arguments: { title: "Retry" } });
  const path = uploadPath(start.structuredContent);
  const refused = await req(path, form({ "index.html": "<h1>x</h1>", "tool.exe": "MZ" }));
  expect(refused.status).toBe(400);
  expect(((await refused.json()) as { error: string }).error).toContain("File type not allowed");
  expect((await req(path, form({ "index.html": "<h1>x</h1>" }))).status).toBe(201);

  expect((await req("/u/short", form({ "index.html": "x" }))).status).toBe(404);

  const late = await client.callTool({ name: "start_upload", arguments: { title: "Late" } });
  await db`update upload_tokens set expires_at = now() - interval '1 second'`;
  expect((await req(uploadPath(late.structuredContent), form({ "index.html": "<h1>x</h1>" }))).status).toBe(404);

  const revoked = await client.callTool({ name: "start_upload", arguments: { title: "Revoked" } });
  const [k] = await db`select id from api_keys where label = 'claude-yuki'`;
  await auth.revokeKey(W1, Number(k.id), { userId: 0, role: "admin" });
  expect((await req(uploadPath(revoked.structuredContent), form({ "index.html": "<h1>x</h1>" }))).status).toBe(404);
});

test("read_artifact returns text files inline and download links that work without cookies", async () => {
  const { client, req } = await connect();
  const pub = await client.callTool({
    name: "publish_artifact",
    arguments: {
      title: "Design A",
      files: [
        { path: "index.html", content: "<h1>Option A</h1>" },
        { path: "assets/app.css", content: "h1{color:teal}" },
        { path: "logo.png", content: Buffer.from([137, 80, 78, 71]).toString("base64"), encoding: "base64" },
      ],
    },
  });
  const { id } = pub.structuredContent as { id: string };
  await client.callTool({ name: "publish_artifact", arguments: { id, html: "<h1>Option A v2</h1>" } });

  const read = await client.callTool({ name: "read_artifact", arguments: { id } });
  const out = (read.content as Text)[0]!.text;
  expect(out).toContain("version 2 of 2");
  expect(out).toContain("===== index.html =====\n<h1>Option A v2</h1>");

  const old = await client.callTool({ name: "read_artifact", arguments: { id, version: 1 } });
  const oldText = (old.content as Text)[0]!.text;
  expect(oldText).toContain("<h1>Option A</h1>");
  expect(oldText).toContain("===== assets/app.css =====\nh1{color:teal}");
  expect(oldText).not.toContain("===== logo.png");
  expect(oldText).toContain(`mkdir -p artifact-${id} && cd artifact-${id}`);
  expect(oldText).toContain(`?v=1`);

  const s = old.structuredContent as { files: { path: string; url: string }[]; download_script: string };
  expect(s.files.map((f) => f.path).sort()).toEqual(["assets/app.css", "index.html", "logo.png"]);
  const css = new URL(s.files.find((f) => f.path === "assets/app.css")!.url);
  expect(css.host).toBe(contentHost(id));
  const fetched = await req(css.pathname, { host: css.host });
  expect(fetched.status).toBe(200);
  expect(await fetched.text()).toBe("h1{color:teal}");
  expect(s.download_script).toContain(`curl -fsS --create-dirs -o 'assets/app.css' '${css.href}'`);

  const links = await client.callTool({ name: "read_artifact", arguments: { id, inline: false } });
  expect((links.content as Text)[0]!.text).not.toContain("=====");

  const one = await client.callTool({ name: "read_artifact", arguments: { id, version: 1, path: "assets/app.css" } });
  expect((one.content as Text)[0]!.text).not.toContain("===== index.html");
  expect((one.content as Text)[0]!.text).toContain("===== assets/app.css");

  const missing = await client.callTool({ name: "read_artifact", arguments: { id, path: "nope.css" } });
  expect(missing.isError).toBe(true);
  expect((missing.content as Text)[0]!.text).toContain("Files: index.html");
  const noVersion = await client.callTool({ name: "read_artifact", arguments: { id, version: 9 } });
  expect((noVersion.content as Text)[0]!.text).toContain("The latest is 2");
});

test("read_artifact leaves out pages too large to show inline", async () => {
  const { client } = await connect();
  const big = "<p>" + "x".repeat(INLINE_LIMIT) + "</p>";
  const pub = await client.callTool({ name: "publish_artifact", arguments: { title: "Big", html: big } });
  const { id } = pub.structuredContent as { id: string };
  const out = ((await client.callTool({ name: "read_artifact", arguments: { id } })).content as Text)[0]!.text;
  expect(out).toContain("too large to show here");
  expect(out.length).toBeLessThan(5000);
});

test("401 replies say what's wrong and carry WWW-Authenticate", async () => {
  const { req } = await setup();
  const none = await req("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  expect(none.status).toBe(401);
  // /mcp points MCP clients at sign-in (test/oauth.test.ts); the REST API asks for a key.
  expect(none.headers.get("www-authenticate")).toBe('Bearer resource_metadata="http://localhost:8787/.well-known/oauth-protected-resource/mcp"');
  expect(((await none.json()) as { error: string }).error).toContain("send an API key");
  const api = await req("/api/artifacts");
  expect(api.headers.get("www-authenticate")).toBe('Bearer realm="localhost:8787"');
  expect(((await api.json()) as { error: string }).error).toContain("Send an API key");
  const wrong = await req("/api/artifacts", { headers: { authorization: "Bearer oa_nope" } });
  expect(wrong.status).toBe(401);
  expect(((await wrong.json()) as { error: string }).error).toContain("unknown or revoked");
});
