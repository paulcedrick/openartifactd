import { describe, expect, test } from "bun:test";
import { Busy, preflightName, Updater, type Health, type Host, type Job, type Settings } from "../src/updater/core.ts";
import { isRelease, readVersionLine, sameSecret, updaterToken, writeVersionLine } from "../src/updater/shared.ts";

type Behaviour = "ok" | "crash" | "never-healthy" | "dies-after-switch";

/** A pretend server: one app container, a database, a backups folder and a clock that sleeps instantly. */
class FakeHost implements Host {
  env = "APP_URL=https://a.example.com\nOA_VERSION=stable\nSESSION_SECRET=s\n";
  /** What each tag runs. "stable" is what the server ran before. */
  images: Record<string, string> = { stable: "0.2.0", "0.2.0": "0.2.0", "0.2.1": "0.2.1", "0.3.0": "0.3.0" };
  behaviour: Record<string, Behaviour> = {};
  running = "0.2.0";
  appUp = true;
  preflight: { name: string; version: string; started: number } | null = null;
  backups: { file: string; bytes: number; created_at: string }[] = [];
  free = 10 * 2 ** 30;
  state: string | null = null;
  calls: string[] = [];
  t = Date.parse("2026-12-08T12:00:00Z");
  switchedAt = 0;

  pull = async (ref: string) => {
    this.calls.push(`pull ${ref}`);
    const tag = ref.split(":").at(-1)!.replace(/-updater$/, "");
    if (!this.images[tag]) throw new Error(`manifest for ${ref} not found`);
  };
  digest = async (ref: string) => `ghcr.io/paulcedrick/openartifactd@sha256:${ref.split(":").at(-1)}`;
  dbSize = async () => 50 * 2 ** 20;
  freeBytes = async () => this.free;
  dump = async (file: string) => {
    this.calls.push(`dump ${file}`);
    this.backups.push({ file, bytes: 1000, created_at: new Date(this.t).toISOString() });
  };
  listBackups = async () => [...this.backups];
  removeFile = async (file: string) => {
    this.backups = this.backups.filter((b) => b.file !== file);
  };
  startPreflight = async (version: string, name: string) => {
    this.calls.push(`preflight ${version}`);
    this.preflight = { name, version, started: this.t };
  };
  isRunning = async (name: string) => this.preflight?.name === name && this.behaviour[this.preflight.version] !== "crash";
  logs = async () => "Migration 0002_x failed, so none were applied";
  remove = async (name: string) => {
    this.calls.push(`remove ${name}`);
    if (this.preflight?.name === name) this.preflight = null;
  };
  upApp = async () => {
    const tag = readVersionLine(this.env) ?? "stable";
    this.calls.push(`up ${tag}`);
    this.running = this.images[tag]!;
    this.switchedAt = this.t;
  };
  appLogs = async () => "app log";
  swapUpdater = async (v: string) => void this.calls.push(`swap updater ${v}`);
  health = async (host: string): Promise<Health | null> => {
    if (host === "app") {
      const b = this.behaviour[this.running];
      if (!this.appUp || (b === "dies-after-switch" && this.t - this.switchedAt > 5000)) return null;
      return { status: "ok", version: this.running };
    }
    const p = this.preflight;
    if (!p || p.name !== host) return null;
    const b = this.behaviour[p.version];
    return b === "crash" || b === "never-healthy" ? null : { status: "ok", version: p.version };
  };
  readEnv = async () => this.env;
  writeEnv = async (text: string) => void (this.env = text);
  readState = async () => this.state;
  writeState = async (text: string) => void (this.state = text);
  sleep = async (ms: number) => void (this.t += ms);
  now = () => new Date(this.t);
}

const settings: Settings = { version: "0.2.0", backupDir: "/backups", keepBackups: 2, pull: true, watchSeconds: 60, preflightSeconds: 30, appHost: "app" };

async function run(h: FakeHost, version: string): Promise<Job> {
  const u = new Updater(h, settings);
  await u.update(version, "yuki");
  await u.idle();
  return (await u.status()).history[0] as Job;
}

describe("an update", () => {
  test("pulls, backs up, tries the new version beside the old, switches, watches, then updates the updater", async () => {
    const h = new FakeHost();
    const u = new Updater(h, settings);
    const started = await u.update("0.2.1", "yuki");
    expect(started).toMatchObject({ state: "running", from: "0.2.0", to: "0.2.1", by: "yuki" });
    await expect(u.update("0.3.0", "sam")).rejects.toBeInstanceOf(Busy);
    await u.idle();

    const s = await u.status();
    expect(s.job).toBeNull();
    expect(s.history[0]).toMatchObject({ state: "done", from: "0.2.0", to: "0.2.1", env_before: "stable", error: null });
    expect(s.can_go_back).toEqual({ to: "0.2.0" });
    expect(h.running).toBe("0.2.1");
    expect(readVersionLine(h.env)).toBe("0.2.1");
    expect(h.env).toContain("APP_URL=https://a.example.com\n"); // the rest of .env is untouched
    expect(h.calls).toEqual([
      "pull ghcr.io/paulcedrick/openartifactd:0.2.1",
      "pull ghcr.io/paulcedrick/openartifactd:0.2.1-updater",
      "dump /backups/openartifactd-0.2.0-20261208-120000.dump",
      "preflight 0.2.1",
      `remove ${preflightName(s.history[0] as Job)}`,
      "up 0.2.1",
      "swap updater 0.2.1",
    ]);
    expect(h.backups.map((b) => b.file)).toEqual(["/backups/openartifactd-0.2.0-20261208-120000.dump"]);
  });

  test("a new version that fails to start changes nothing", async () => {
    const h = new FakeHost();
    h.behaviour["0.2.1"] = "crash";
    const job = await run(h, "0.2.1");
    expect(job.state).toBe("failed");
    expect(job.step).toBe("preflight");
    expect(job.error).toContain("0.2.1 stopped while starting. Nothing was changed.");
    expect(job.error).toContain("Migration 0002_x failed"); // the new version's own log explains why
    expect(h.calls.some((c) => c.startsWith("up "))).toBe(false);
    expect(h.preflight).toBeNull();
    expect(readVersionLine(h.env)).toBe("stable");
    expect(h.running).toBe("0.2.0");
  });

  test("a new version that never reports healthy changes nothing", async () => {
    const h = new FakeHost();
    h.behaviour["0.2.1"] = "never-healthy";
    const job = await run(h, "0.2.1");
    expect(job).toMatchObject({ state: "failed", step: "preflight" });
    expect(job.error).toContain("didn't report itself healthy within 30s");
    expect(h.running).toBe("0.2.0");
  });

  test("a version that isn't published fails at the pull", async () => {
    const h = new FakeHost();
    const job = await run(h, "9.9.9");
    expect(job).toMatchObject({ state: "failed", step: "pull" });
    expect(job.error).toContain("not found");
  });

  test("no room for the backup stops before anything happens", async () => {
    const h = new FakeHost();
    h.free = 70 * 2 ** 20;
    const job = await run(h, "0.2.1");
    expect(job).toMatchObject({ state: "failed", step: "backup" });
    expect(job.error).toContain("Not enough space for a backup");
    expect(h.calls.filter((c) => c.startsWith("dump") || c.startsWith("preflight"))).toEqual([]);
  });

  test("unhealthy after the switch: the old .env line goes back and the old version runs again", async () => {
    const h = new FakeHost();
    h.behaviour["0.2.1"] = "dies-after-switch";
    const job = await run(h, "0.2.1");
    expect(job).toMatchObject({ state: "rolled_back", step: "rollback" });
    expect(job.error).toContain("0.2.1 wasn't healthy during the first 60s. 0.2.0 is running again.");
    expect(readVersionLine(h.env)).toBe("stable");
    expect(h.running).toBe("0.2.0");
    expect(h.calls.filter((c) => c.startsWith("up "))).toEqual(["up 0.2.1", "up stable"]);
    expect(h.calls).not.toContain("swap updater 0.2.1");
  });

  test("a missing OA_VERSION line is missing again after a rollback", async () => {
    const h = new FakeHost();
    h.env = "APP_URL=https://a.example.com\n";
    h.behaviour["0.2.1"] = "dies-after-switch";
    await run(h, "0.2.1");
    expect(h.env).toBe("APP_URL=https://a.example.com\nOA_VERSION=\n");
    expect(h.running).toBe("0.2.0");
  });

  test("only the last few backups are kept", async () => {
    const h = new FakeHost();
    for (const v of ["0.2.1", "0.3.0"]) await run(h, v);
    h.images["0.3.1"] = "0.3.1";
    await run(h, "0.3.1");
    expect(h.backups.map((b) => b.file.split("/").pop()!.split("-")[1])).toEqual(["0.2.1", "0.3.0"]);
  });

  test("only release versions are accepted", async () => {
    const u = new Updater(new FakeHost(), settings);
    for (const bad of ["latest", "edge", "0.2", "0.2.1-rc.1", "0.2.1;rm -rf /", "../0.2.1", "0.2.1@sha256:x"]) {
      await expect(u.update(bad, null)).rejects.toThrow("Give a release version");
    }
    await expect(u.update("0.2.0", null)).rejects.toThrow("0.2.0 is already running");
  });
});

describe("going back", () => {
  test("after a good update, the previous version comes back with its .env line", async () => {
    const h = new FakeHost();
    const u = new Updater(h, settings);
    await u.update("0.2.1", "yuki");
    await u.idle();
    const job = await u.goBack("sam");
    expect(job).toMatchObject({ kind: "go-back", from: "0.2.1", to: "0.2.0" });
    await u.idle();
    const s = await u.status();
    expect(s.history[0]).toMatchObject({ kind: "go-back", state: "done" });
    expect(readVersionLine(h.env)).toBe("stable");
    expect(h.running).toBe("0.2.0");
    expect(s.can_go_back).toBeNull();
    await expect(u.goBack(null)).rejects.toThrow("no update to go back from");
  });
});

describe("when the updater itself restarts", () => {
  const interrupted = async (step: Job["step"], h: FakeHost) => {
    const job: Job = {
      id: "j1", kind: "update", from: "0.2.0", to: "0.2.1", env_before: "stable", by: null, state: "running", step,
      started_at: "", finished_at: null, error: null, backup: null, log: [],
    };
    h.state = JSON.stringify({ job, history: [] });
    const u = new Updater(h, settings);
    await u.resume();
    await u.idle();
    return (await u.status()).history[0]!;
  };

  test("before the switch: the job ends as failed and nothing changed", async () => {
    const h = new FakeHost();
    h.preflight = { name: "openartifactd-preflight-j1", version: "0.2.1", started: 0 };
    expect(await interrupted("preflight", h)).toMatchObject({ state: "failed", error: "The updater restarted during preflight. Nothing was changed." });
    expect(h.preflight).toBeNull();
  });

  test("during the watch, with the new version healthy: done", async () => {
    const h = new FakeHost();
    h.env = writeVersionLine(h.env, "0.2.1");
    h.running = "0.2.1";
    expect(await interrupted("watch", h)).toMatchObject({ state: "done" });
  });

  test("during the switch, with the new version not up: back to the old one", async () => {
    const h = new FakeHost();
    h.env = writeVersionLine(h.env, "0.2.1");
    h.appUp = false;
    h.upApp = async () => {
      h.appUp = true;
      h.running = h.images[readVersionLine(h.env) ?? "stable"]!;
    };
    expect(await interrupted("switch", h)).toMatchObject({ state: "rolled_back" });
    expect(readVersionLine(h.env)).toBe("stable");
    expect(h.running).toBe("0.2.0");
  });
});

describe("shared pieces", () => {
  test("OA_VERSION in .env is read and changed without touching other lines", () => {
    const env = "# versions\nOA_VERSION=\"0.5\"\nAPP_URL=x\n";
    expect(readVersionLine(env)).toBe("0.5");
    expect(writeVersionLine(env, "0.5.2")).toBe("# versions\nOA_VERSION=0.5.2\nAPP_URL=x\n");
    expect(readVersionLine("APP_URL=x\n")).toBeNull();
    expect(readVersionLine("OA_VERSION=\n")).toBeNull();
    expect(writeVersionLine("APP_URL=x\n", "0.5.2")).toBe("APP_URL=x\nOA_VERSION=0.5.2\n");
  });

  test("the token is UPDATER_TOKEN, or derived from SESSION_SECRET", () => {
    expect(updaterToken({ UPDATER_TOKEN: "t" })).toBe("t");
    const a = updaterToken({ SESSION_SECRET: "s" })!;
    expect(a).toBe(updaterToken({ SESSION_SECRET: "s" })!);
    expect(a).not.toBe(updaterToken({ SESSION_SECRET: "other" }));
    expect(a).not.toBe("s"); // not the secret itself
    expect(updaterToken({})).toBeNull();
    expect(sameSecret(a, a)).toBe(true);
    expect(sameSecret(a, `${a}x`)).toBe(false);
    expect(isRelease("10.20.30")).toBe(true);
  });
});
