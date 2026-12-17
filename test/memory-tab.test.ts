// The Memory tab (src/web/pages/memory.tsx): people read a project's memory, correct it without overwriting an
// agent's save, forget what turned out wrong, and restore it; what they do there is what agents see next.

import { expect, test } from "bun:test";
import { callScreen, screenResult, setup } from "./helpers.ts";

const notebook = (title: string, description: string, body: string) => `---\nname: ${title}\ndescription: ${description}\n---\n${body}\n`;

/** A project whose agent saved an index and two notebooks, and a signed-in person. */
async function world() {
  const t = await setup();
  const key = await t.apiKey("claude-ana");
  const api = (path: string, init: RequestInit = {}) => t.req(`/api/projects/acme-shop/memory${path}`, { ...init, headers: { authorization: `Bearer ${key}`, ...init.headers } });
  const put = async (name: string, text: string, version = "*") => {
    const r = await api(`/${name}`, { method: "PUT", headers: { "content-type": "text/markdown", ...(version === "*" ? { "if-none-match": "*" } : { "if-match": `"${version}"` }) }, body: text });
    expect(r.status).toBeLessThan(300);
    return ((await r.json()) as { version: string }).version;
  };
  await put("MEMORY.md", "# acme-shop\n- [Deploys](deploys.md): how releases go out\n- [Old CI](old-ci.md): CircleCI caches\n");
  const deploys = await put("deploys.md", notebook("Deploys", "How releases go out", "Deploys go out on Tuesdays.\n\n<img src=x onerror=\"alert(1)\">"));
  const oldCi = await put("old-ci.md", notebook("Old CI", "CircleCI caches", "Bump CACHE_VERSION to clear caches."));
  const cookie = await t.session("paul");
  const screen = <T = Record<string, unknown>>(name: string, data?: unknown) => callScreen(t.req, name, cookie, data).then((r) => screenResult<T>(r));
  const page = async (path: string) => (await t.req(path, { headers: { cookie } })).text();
  /** What an agent reading the project now gets. */
  const agentSees = async (name: string) => {
    const r = await api(`/${name}`, { headers: { accept: "text/markdown" } });
    return r.status === 200 ? r.text() : null;
  };
  return { t, cookie, screen, page, put, agentSees, versions: { deploys, oldCi } };
}

test("the Memory tab shows the project's notebooks and opens one, with agent-written HTML kept as text and index links opening notebooks", async () => {
  const w = await world();
  const html = await w.page("/p/acme-shop/memory?n=deploys.md");
  expect(html).toContain("deploys.md");
  expect(html).toContain("old-ci.md");
  expect(html).toContain("Deploys go out on Tuesdays.");
  expect(html).toContain("claude-ana");
  // Memory renders inside the app itself: an agent's raw HTML must not become markup there.
  expect(html).not.toContain('<img src="x" onerror');
  expect(html).not.toContain("<img src=x onerror");
  expect(html).toContain("&lt;img src=x onerror=");

  // MEMORY.md opens first, and its relative links lead to the notebooks on this tab, not to a missing page.
  const index = await w.page("/p/acme-shop/memory");
  expect(index).toContain('href="?n=deploys.md"');

  // A project that only has memory still has its screen, with the tab's count.
  const project = await w.page("/p/acme-shop");
  expect(project).toContain("Memory");
  expect(project).toContain('href="/p/acme-shop/memory"');
  expect((await w.t.req("/p/acme-shop", { headers: { cookie: w.cookie } })).status).toBe(200);
  expect((await w.t.req("/p/nothing-here/memory", { headers: { cookie: w.cookie } })).status).toBe(404);
});

test("a person's save is what agents read next, and a save made after an agent's is refused with the agent's text", async () => {
  const w = await world();
  const fixed = notebook("Deploys", "How releases go out", "Deploys go out on Tuesdays and Thursdays.");
  const saved = (await w.screen<{ saved: { version: string } }>("saveMemory", { project: "acme-shop", name: "deploys.md", text: fixed, version: w.versions.deploys })) as { saved: { version: string } };
  expect(saved.saved.version).not.toBe(w.versions.deploys);
  expect(await w.agentSees("deploys.md")).toContain("Tuesdays and Thursdays");

  // The agent saves again; the person's editor still holds the version they opened.
  await w.put("deploys.md", notebook("Deploys", "How releases go out", "Deploys need Maya's approval."), saved.saved.version);
  const stale = (await w.screen("saveMemory", { project: "acme-shop", name: "deploys.md", text: fixed, version: saved.saved.version })) as { error: string; current: { text: string; by: string } };
  expect(stale.error).toContain("changed since you read it");
  expect(stale.current.text).toContain("Maya's approval");
  expect(stale.current.by).toBe("claude-ana");
  expect(await w.agentSees("deploys.md")).toContain("Maya's approval");

  // The tab's history names who changed what.
  const tab = (await w.screen<{ changes: { kind: string; by: string }[] }>("memoryData", { project: "acme-shop", search: { n: "deploys.md" } })) as { changes: { kind: string; by: string }[] };
  expect(tab.changes.map((c) => `${c.by} ${c.kind}`)).toEqual(["claude-ana write", "paul write", "claude-ana create"]);
});

test("forgetting on the tab needs a reason, hides the notebook from agents with its index line, and Restore brings both back", async () => {
  const w = await world();
  const noReason = (await w.screen("forgetMemory", { project: "acme-shop", name: "old-ci.md", reason: " ", version: w.versions.oldCi })) as { error: string };
  expect(noReason.error).toContain("Give a reason");
  expect(await w.agentSees("old-ci.md")).not.toBeNull();

  const gone = (await w.screen("forgetMemory", { project: "acme-shop", name: "old-ci.md", reason: "We moved to GitHub Actions.", version: w.versions.oldCi })) as { forgotten: { name: string } };
  expect(gone.forgotten.name).toBe("old-ci.md");
  expect(await w.agentSees("old-ci.md")).toBeNull();
  expect(await w.agentSees("MEMORY.md")).not.toContain("old-ci.md");

  const listed = (await w.screen<{ forgotten: { id: number; name: string; reason: string; by: string }[] }>("memoryData", { project: "acme-shop", search: { forgotten: "1" } })) as {
    forgotten: { id: number; name: string; reason: string; by: string }[];
  };
  expect(listed.forgotten.map((f) => [f.name, f.reason, f.by])).toEqual([["old-ci.md", "We moved to GitHub Actions.", "paul"]]);

  const back = (await w.screen("restoreMemory", { project: "acme-shop", id: listed.forgotten[0]!.id })) as { restored: { name: string; index_line_restored: boolean } };
  expect(back.restored).toEqual({ name: "old-ci.md", index_line_restored: true });
  expect(await w.agentSees("old-ci.md")).toContain("CACHE_VERSION");
  expect(await w.agentSees("MEMORY.md")).toContain("[Old CI](old-ci.md)");
  // Restoring twice is refused, not a second copy.
  expect(((await w.screen("restoreMemory", { project: "acme-shop", id: listed.forgotten[0]!.id })) as { error: string }).error).toContain("Nothing forgotten");
});
