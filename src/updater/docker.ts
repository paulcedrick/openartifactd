// The Host the real updater uses: the docker CLI with its compose plugin, through the Docker socket, run against the
// operator's own compose.yml and .env in the mounted project folder. Compose recreates the app exactly as the
// operator configured it.

import { readdir, rename, stat, unlink } from "node:fs/promises";
import type { Health, Host } from "./core.ts";
import { IMAGE } from "./shared.ts";

type Opts = { cwd?: string; env?: Record<string, string | undefined>; stdout?: string; timeoutMs?: number };

async function sh(cmd: string[], o: Opts = {}): Promise<string> {
  const p = Bun.spawn(cmd, {
    cwd: o.cwd,
    env: o.env as Record<string, string>,
    stdout: o.stdout ? Bun.file(o.stdout) : "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => p.kill(), o.timeoutMs ?? 120_000);
  const [out, err, code] = await Promise.all([
    o.stdout ? Promise.resolve("") : new Response(p.stdout as ReadableStream).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  clearTimeout(timer);
  if (code !== 0) {
    const why = err.trim().split("\n").slice(-6).join("\n") || `exit code ${code}`;
    throw new Error(`${cmd.slice(0, 3).join(" ")} failed: ${why}`);
  }
  return out;
}

export type DockerSettings = {
  projectDir: string;
  backupDir: string;
  /** Compose project and the folder it lives in on the host, read from the updater's own container. */
  project: string;
  hostProjectDir: string | null;
};

/** Reads the compose project name and the host path of the project folder from the updater's own container. */
export async function describeSelf(projectDir: string): Promise<{ project: string | null; hostProjectDir: string | null }> {
  try {
    const [c] = JSON.parse(await sh(["docker", "inspect", process.env.HOSTNAME ?? ""])) as {
      Config: { Labels: Record<string, string> };
      Mounts: { Source: string; Destination: string }[];
    }[];
    return {
      project: c?.Config.Labels["com.docker.compose.project"] ?? null,
      hostProjectDir: c?.Mounts.find((m) => m.Destination === projectDir)?.Source ?? null,
    };
  } catch {
    return { project: null, hostProjectDir: null };
  }
}

export class DockerHost implements Host {
  constructor(private s: DockerSettings) {}

  /** Compose reads OA_VERSION from .env; the copy in our own environment is stale after an update. */
  private env(extra: Record<string, string> = {}) {
    const { OA_VERSION: _, ...env } = process.env;
    return { ...env, ...extra };
  }

  private compose(args: string[], o: Opts = {}) {
    return sh(["docker", "compose", "-p", this.s.project, ...args], { cwd: this.s.projectDir, env: this.env(), ...o });
  }

  private psql(query: string) {
    return this.compose(["exec", "-T", "db", "sh", "-c", `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "${query}"`]);
  }

  pull = async (ref: string) => void (await sh(["docker", "pull", "-q", ref], { timeoutMs: 15 * 60_000 }));

  async digest(ref: string): Promise<string | null> {
    const out = await sh(["docker", "image", "inspect", "--format", '{{join .RepoDigests " "}}', ref]);
    return out.split(/\s+/).find((d) => d.startsWith(`${IMAGE}@sha256:`)) ?? null;
  }

  dbSize = async () => Number((await this.psql("select pg_database_size(current_database())")).trim());

  async freeBytes(dir: string): Promise<number> {
    const line = (await sh(["df", "-Pk", dir])).trim().split("\n").at(-1)!;
    return Number(line.split(/\s+/)[3]) * 1024;
  }

  async dump(file: string): Promise<void> {
    const partial = `${file}.partial`;
    await this.compose(["exec", "-T", "db", "sh", "-c", 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc'], { stdout: partial, timeoutMs: 30 * 60_000 });
    if ((await stat(partial)).size === 0) throw new Error("pg_dump wrote nothing");
    await rename(partial, file);
  }

  async listBackups(dir: string) {
    const names = (await readdir(dir)).filter((n) => /^openartifactd-.+\.dump$/.test(n));
    return Promise.all(
      names.map(async (n) => {
        const st = await stat(`${dir}/${n}`);
        return { file: `${dir}/${n}`, bytes: st.size, created_at: st.mtime.toISOString() };
      }),
    );
  }

  removeFile = (file: string) => unlink(file);

  async startPreflight(version: string, name: string): Promise<void> {
    // Same service definition as the app (env, volumes, networks), no published ports, the new image.
    await this.compose(["run", "-d", "--no-deps", "--name", name, "app"], { env: this.env({ OA_VERSION: version }) });
  }

  async isRunning(name: string): Promise<boolean> {
    return (await sh(["docker", "inspect", "-f", "{{.State.Running}}", name]).catch(() => "false")).trim() === "true";
  }

  async logs(name: string, lines: number): Promise<string> {
    const p = Bun.spawn(["docker", "logs", "--tail", String(lines), name], { stdout: "pipe", stderr: "pipe" });
    const [o, e] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return (o + e).trim();
  }

  remove = async (name: string) => void (await sh(["docker", "rm", "-f", name]));

  upApp = async () => void (await this.compose(["up", "-d", "--no-build", "--no-deps", "app"], { timeoutMs: 5 * 60_000 }));

  appLogs = (lines: number) => this.compose(["logs", "--no-color", "--tail", String(lines), "app"]).catch((e) => String(e));

  async swapUpdater(version: string): Promise<void> {
    // A container can't recreate itself, so a short-lived helper does it, with the project at its host path so
    // compose resolves the updater's own mounts correctly.
    const dir = this.s.hostProjectDir;
    if (!dir) throw new Error("Unknown project folder on the host");
    await sh([
      "docker", "run", "-d", "--rm", "--name", "openartifactd-updater-swap",
      "-v", "/var/run/docker.sock:/var/run/docker.sock", "-v", `${dir}:${dir}`, "-w", dir,
      "--entrypoint", "docker", `${IMAGE}:${version}-updater`,
      "compose", "-p", this.s.project, "up", "-d", "--no-build", "--no-deps", "updater",
    ]);
  }

  async health(host: string): Promise<Health | null> {
    try {
      const r = await fetch(`http://${host}:8787/healthz`, { signal: AbortSignal.timeout(3000) });
      return r.ok ? ((await r.json()) as Health) : null;
    } catch {
      return null;
    }
  }

  readEnv = () => Bun.file(`${this.s.projectDir}/.env`).text();

  async writeEnv(text: string): Promise<void> {
    const f = `${this.s.projectDir}/.env`;
    await Bun.write(`${f}.before-update`, await Bun.file(f).text());
    await Bun.write(f, text);
  }

  readState = async () => {
    const f = Bun.file(`${this.s.backupDir}/updater-state.json`);
    return (await f.exists()) ? f.text() : null;
  };

  async writeState(text: string): Promise<void> {
    const f = `${this.s.backupDir}/updater-state.json`;
    await Bun.write(`${f}.tmp`, text);
    await rename(`${f}.tmp`, f);
  }

  sleep = (ms: number) => Bun.sleep(ms);
  now = () => new Date();
}
