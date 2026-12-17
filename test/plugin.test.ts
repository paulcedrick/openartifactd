import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup } from "./helpers.ts";

// The plugin is installed straight from this repository by Claude Code (through the marketplace file) and by
// Antigravity (from its GitHub folder), so what they read here is what people get.
const root = join(import.meta.dir, "..");
const json = (p: string) => JSON.parse(readFileSync(join(root, p), "utf8"));

describe("the openartifactd plugin", () => {
  test("Claude Code's marketplace points at a folder that holds the plugin", () => {
    const market = json(".claude-plugin/marketplace.json");
    for (const p of market.plugins) expect(existsSync(join(root, p.source, ".claude-plugin/plugin.json"))).toBe(true);
  });

  test("in Antigravity, the MCP server's address is the one the person enters when turning the plugin on", () => {
    const dir = "plugins/openartifactd";
    expect(json(`${dir}/.antigravity-plugin/plugin.json`).name).toBe("openartifactd");
    const servers = Object.values(json(`${dir}/mcp_config.json`).mcpServers) as { serverUrl: string; variables?: { name: string }[] }[];
    expect(servers.length).toBe(1);
    for (const s of servers) {
      const used = [...s.serverUrl.matchAll(/\$\{(\w+)\}/g)].map((m) => m[1]!);
      // An address with no variable would send every install to one server; an undeclared one is never asked for.
      expect(used.length).toBeGreaterThan(0);
      for (const v of used) expect((s.variables ?? []).map((d) => d.name)).toContain(v);
    }
  });

  describe("the Claude Code start hook", () => {
    const dir = "plugins/openartifactd";
    const hooks = json(`${dir}/hooks/hooks.json`);
    const command: string = hooks.hooks.SessionStart[0].hooks[0].command;
    const script = join(root, dir, "hooks/session-start.sh");
    /** Runs the hook as Claude Code does, in a fresh repository whose origin is `remote`. */
    const run = async (remote: string | null, env: Record<string, string> = {}) => {
      const repo = mkdtempSync(join(tmpdir(), "oa-repo-"));
      await Bun.$`git init -q ${repo}`.quiet();
      if (remote) await Bun.$`git -C ${repo} remote add origin ${remote}`.quiet();
      const p = Bun.spawn(["bash", "-c", command], { cwd: repo, env: { PATH: process.env.PATH!, HOME: repo, CLAUDE_PLUGIN_ROOT: join(root, dir), ...env }, stdout: "pipe" });
      return { out: await new Response(p.stdout).text(), code: await p.exited };
    };

    test("is the plugin's script, run at every kind of session start", () => {
      expect(command).toContain("${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh");
      expect(existsSync(script)).toBe(true);
      expect(hooks.hooks.SessionStart[0].matcher.split("|").sort()).toEqual(["clear", "compact", "resume", "startup"]);
    });

    test("names the repository's project and asks the session to read its index", async () => {
      for (const remote of ["git@github.com:acme/openartifactd.git", "https://github.com/acme/openartifactd", "https://github.com/acme/openartifactd.git/"]) {
        const { out, code } = await run(remote);
        expect(code).toBe(0);
        expect(out).toContain('memory_read with project "openartifactd" and name "MEMORY.md"');
      }
      expect((await run(null, { OA_PROJECT: "Open Artifactd" })).out).toContain('project "Open Artifactd"');
    });

    test("with a server and key, puts the project's rules and index in the session itself", async () => {
      const t = await setup();
      const key = await t.apiKey("claude-ana");
      const put = await t.req("/api/projects/openartifactd/memory/MEMORY.md", {
        method: "PUT",
        headers: { authorization: `Bearer ${key}`, "if-none-match": "*", "content-type": "text/markdown" },
        body: "# openartifactd\n- Release rule: tag after merge.\n",
      });
      expect(put.status).toBe(201);
      const server = Bun.serve({ port: 0, fetch: (r) => t.app.fetch(r) });
      try {
        const { out } = await run("git@github.com:acme/openartifactd.git", { OA_URL: `http://localhost:${server.port}`, OA_KEY: key });
        expect(out).toContain("- Release rule: tag after merge.");
        expect(out).toContain("How to use project memory");
        // A wrong key falls back to asking the session to read it.
        expect((await run("git@github.com:acme/openartifactd.git", { OA_URL: `http://localhost:${server.port}`, OA_KEY: "oa_wrong_wrong_wrong_wrong_wrong" })).out).toContain("memory_read with project");
      } finally {
        server.stop(true);
      }
    });
  });
});
