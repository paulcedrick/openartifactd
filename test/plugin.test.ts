import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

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
});
