// What an update does, step by step, and how it ends on a version that works. Everything that touches Docker, the
// network or the disk goes through Host, so tests can drive every path without Docker.
//
//   pull       the new image, by exact version, from our repository only
//   backup     pg_dump into the backups volume, after checking there's room
//   preflight  the new image starts beside the running app, migrates, and must answer /healthz with its version
//   switch     OA_VERSION in .env changes, and compose recreates the app: a few seconds of downtime
//   watch      for a minute the app must stay healthy on the new version, or the old .env line goes back
//
// Nothing before "switch" touches the running app, so a failure there changes nothing. Releases only add to the
// schema, so the old version runs on whatever the new one migrated.

import { IMAGE, isRelease, readVersionLine, writeVersionLine } from "./shared.ts";

export type Health = { status: string; version: string; schema?: number };

export interface Host {
  pull(ref: string): Promise<void>;
  /** The registry digest of a local image, or null for one built here. */
  digest(ref: string): Promise<string | null>;
  dbSize(): Promise<number>;
  freeBytes(dir: string): Promise<number>;
  dump(file: string): Promise<void>;
  listBackups(dir: string): Promise<{ file: string; bytes: number; created_at: string }[]>;
  removeFile(file: string): Promise<void>;
  startPreflight(version: string, name: string): Promise<void>;
  isRunning(name: string): Promise<boolean>;
  logs(name: string, lines: number): Promise<string>;
  remove(name: string): Promise<void>;
  upApp(): Promise<void>;
  appLogs(lines: number): Promise<string>;
  /** Replaces the updater's own container with the given version's updater, from a helper container. */
  swapUpdater(version: string): Promise<void>;
  /** /healthz of the app, or of a container by name. null when it doesn't answer. */
  health(host: string): Promise<Health | null>;
  readEnv(): Promise<string>;
  writeEnv(text: string): Promise<void>;
  readState(): Promise<string | null>;
  writeState(text: string): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): Date;
}

export type Step = "pull" | "backup" | "preflight" | "switch" | "watch" | "rollback";

export type Job = {
  id: string;
  kind: "update" | "go-back";
  /** The version running before, as /healthz reported it. */
  from: string;
  to: string;
  /** OA_VERSION in .env before the switch, to put back on failure (null: the line was missing or empty). */
  env_before: string | null;
  by: string | null;
  state: "running" | "done" | "failed" | "rolled_back";
  step: Step | null;
  started_at: string;
  finished_at: string | null;
  error: string | null;
  backup: string | null;
  log: string[];
};

export type Settings = {
  /** The updater's own version. */
  version: string;
  backupDir: string;
  keepBackups: number;
  /** UPDATER_PULL=never: use images already on this machine (closed networks, and the end-to-end test). */
  pull: boolean;
  watchSeconds: number;
  preflightSeconds: number;
  appHost: string;
};

export class Busy extends Error {}

const HISTORY = 20;
const LOG_LINES = 300;

export class Updater {
  private job: Job | null = null;
  private history: Job[] = [];
  private loaded = false;
  private running: Promise<void> = Promise.resolve();

  constructor(
    private host: Host,
    private s: Settings,
  ) {}

  async status() {
    await this.load();
    const last = this.history[0];
    const canGoBack = !this.job && last?.kind === "update" && last.state === "done" ? { to: last.from } : null;
    return {
      version: this.s.version,
      job: this.job,
      history: this.history.map(({ log: _, ...j }) => j),
      backups: await this.host.listBackups(this.s.backupDir).catch(() => []),
      can_go_back: canGoBack,
    };
  }

  /** Starts an update and returns at once; follow it with status(). */
  async update(version: string, by: string | null): Promise<Job> {
    if (!isRelease(version)) throw new Error("Give a release version such as 0.5.1.");
    await this.load();
    if (this.job) throw new Busy(`An update to ${this.job.to} is already running.`);
    const from = (await this.host.health(this.s.appHost))?.version ?? "unknown";
    if (from === version) throw new Error(`${version} is already running.`);
    const job = this.newJob("update", from, version, by);
    this.running = this.run(job, () => this.doUpdate(job));
    return job;
  }

  /** Goes back to the version that ran before the last successful update. */
  async goBack(by: string | null): Promise<Job> {
    await this.load();
    if (this.job) throw new Busy(`An update to ${this.job.to} is already running.`);
    const last = this.history[0];
    if (!last || last.kind !== "update" || last.state !== "done") throw new Error("There is no update to go back from.");
    const job = this.newJob("go-back", last.to, last.from, by);
    job.env_before = last.env_before;
    this.running = this.run(job, () => this.doGoBack(job, last));
    return job;
  }

  /** Resolves when the current job, if any, has ended. */
  idle(): Promise<void> {
    return this.running;
  }

  /** After the updater itself restarted: finish what was interrupted, or undo it. */
  async resume(): Promise<void> {
    await this.load();
    const job = this.job;
    if (!job) return;
    this.say(job, `The updater restarted during "${job.step}".`);
    if (job.step === "switch" || job.step === "watch" || job.step === "rollback") {
      const h = await this.host.health(this.s.appHost);
      if (job.step !== "rollback" && h?.status === "ok" && h.version === job.to) {
        return this.finish(job, "done", null);
      }
      return this.run(job, () => this.rollback(job, "The updater restarted before the new version was confirmed healthy."));
    }
    await this.host.remove(preflightName(job)).catch(() => {});
    return this.finish(job, "failed", `The updater restarted during ${job.step}. Nothing was changed.`);
  }

  // ---------- steps ----------

  private async doUpdate(job: Job): Promise<void> {
    const ref = `${IMAGE}:${job.to}`;

    await this.step(job, "pull");
    if (this.s.pull) {
      this.say(job, `Pulling ${ref}`);
      await this.host.pull(ref);
      await this.host.pull(`${ref}-updater`).catch((e) => this.say(job, `No updater image for ${job.to} (${msg(e)}); the updater stays as it is.`));
    }
    const digest = await this.host.digest(ref);
    this.say(job, digest ? `Image ${digest}` : `Using the local image ${ref}`);

    await this.step(job, "backup");
    const size = await this.host.dbSize();
    const free = await this.host.freeBytes(this.s.backupDir);
    if (free < size * 1.2 + 64 * 2 ** 20) {
      throw new Error(`Not enough space for a backup: the database is ${mb(size)} and the backups volume has ${mb(free)} free.`);
    }
    const file = `${this.s.backupDir}/openartifactd-${job.from}-${stamp(this.host.now())}.dump`;
    await this.host.dump(file);
    job.backup = file;
    this.say(job, `Backed up the database to ${file}`);
    await this.prune(job);

    await this.step(job, "preflight");
    const name = preflightName(job);
    this.say(job, `Starting ${job.to} beside the running app to migrate and check it`);
    await this.host.startPreflight(job.to, name);
    try {
      await this.waitHealthy(name, job.to, this.s.preflightSeconds, async () => {
        if (!(await this.host.isRunning(name))) throw new Error(`${job.to} stopped while starting. Nothing was changed.\n${await this.host.logs(name, 30)}`);
      });
    } catch (e) {
      if (e instanceof Timeout) throw new Error(`${job.to} didn't report itself healthy within ${this.s.preflightSeconds}s. Nothing was changed.\n${await this.host.logs(name, 30)}`);
      throw e;
    } finally {
      await this.host.remove(name).catch(() => {});
    }
    this.say(job, `${job.to} started, migrated and answered /healthz`);

    await this.step(job, "switch");
    const env = await this.host.readEnv();
    job.env_before = readVersionLine(env);
    await this.save();
    await this.host.writeEnv(writeVersionLine(env, job.to));
    this.say(job, `Set OA_VERSION=${job.to} in .env (was ${job.env_before ?? "unset"}) and recreated the app`);
    await this.host.upApp();

    await this.step(job, "watch");
    const problem = await this.watch(job.to);
    if (problem) return this.rollback(job, problem);

    await this.finish(job, "done", null);
    if (this.s.version !== job.to) {
      this.host.swapUpdater(job.to).catch(() => {});
    }
  }

  private async doGoBack(job: Job, last: Job): Promise<void> {
    await this.step(job, "switch");
    const env = await this.host.readEnv();
    await this.host.writeEnv(writeVersionLine(env, last.env_before));
    this.say(job, `Set OA_VERSION back to ${last.env_before ?? "unset"} and recreated the app`);
    await this.host.upApp();
    await this.step(job, "watch");
    const problem = await this.watch(job.to);
    if (problem) throw new Error(`${problem}\n${await this.host.appLogs(30)}`);
    await this.finish(job, "done", null);
  }

  /** Puts the old OA_VERSION line back and waits for the old version to come up. */
  private async rollback(job: Job, reason: string): Promise<void> {
    await this.step(job, "rollback");
    this.say(job, `${reason} Going back to ${job.from}.`);
    const logs = await this.host.appLogs(30).catch(() => "");
    try {
      await this.host.writeEnv(writeVersionLine(await this.host.readEnv(), job.env_before));
      await this.host.upApp();
      await this.waitHealthy(this.s.appHost, job.from === "unknown" ? null : job.from, 120);
    } catch (e) {
      return this.finish(job, "failed", `${reason} Going back to ${job.from} failed too: ${msg(e)} Restore the backup ${job.backup} (see docs/migrations.md).\n${logs}`);
    }
    await this.finish(job, "rolled_back", `${reason} ${job.from} is running again.\n${logs}`);
  }

  /** A minute on the new version: it must answer with that version, and the last three checks must all pass. */
  private async watch(version: string): Promise<string | null> {
    const recent: boolean[] = [];
    const rounds = Math.max(3, Math.ceil(this.s.watchSeconds / 3));
    for (let i = 0; i < rounds; i++) {
      await this.host.sleep(3000);
      const h = await this.host.health(this.s.appHost);
      recent.push(h?.status === "ok" && h.version === version);
    }
    return recent.slice(-3).every(Boolean) ? null : `${version} wasn't healthy during the first ${this.s.watchSeconds}s.`;
  }

  private async waitHealthy(host: string, version: string | null, seconds: number, each?: () => Promise<void>): Promise<void> {
    const until = this.host.now().getTime() + seconds * 1000;
    while (this.host.now().getTime() < until) {
      const h = await this.host.health(host);
      if (h?.status === "ok" && (version === null || h.version === version)) return;
      await each?.();
      await this.host.sleep(1000);
    }
    throw new Timeout();
  }

  private async prune(job: Job): Promise<void> {
    const all = (await this.host.listBackups(this.s.backupDir)).sort((a, b) => b.created_at.localeCompare(a.created_at));
    for (const b of all.slice(this.s.keepBackups)) {
      await this.host.removeFile(b.file);
      this.say(job, `Removed the old backup ${b.file}`);
    }
  }

  // ---------- bookkeeping ----------

  private newJob(kind: Job["kind"], from: string, to: string, by: string | null): Job {
    const now = this.host.now();
    return {
      id: `${stamp(now)}-${Math.random().toString(36).slice(2, 6)}`,
      kind,
      from,
      to,
      env_before: null,
      by,
      state: "running",
      step: null,
      started_at: now.toISOString(),
      finished_at: null,
      error: null,
      backup: null,
      log: [],
    };
  }

  private async run(job: Job, body: () => Promise<void>): Promise<void> {
    this.job = job;
    await this.save();
    try {
      await body();
    } catch (e) {
      // Before the switch nothing changed; from the switch on, go back to the old version.
      if (job.state === "running" && (job.step === "switch" || job.step === "watch") && job.kind === "update") {
        await this.rollback(job, msg(e));
      } else if (job.state === "running") {
        await this.finish(job, "failed", msg(e));
      }
    }
  }

  private async step(job: Job, step: Step): Promise<void> {
    job.step = step;
    await this.save();
  }

  private say(job: Job, line: string): void {
    job.log.push(`${this.host.now().toISOString()} ${line}`);
    if (job.log.length > LOG_LINES) job.log.splice(0, job.log.length - LOG_LINES);
    console.log(line);
  }

  private async finish(job: Job, state: Job["state"], error: string | null): Promise<void> {
    job.state = state;
    job.error = error;
    job.finished_at = this.host.now().toISOString();
    this.say(job, state === "done" ? `${job.to} is running.` : `Ended ${state}: ${error?.split("\n")[0]}`);
    this.history = [job, ...this.history.filter((j) => j.id !== job.id)].slice(0, HISTORY);
    this.job = null;
    await this.save();
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const text = await this.host.readState().catch(() => null);
    if (!text) return;
    try {
      const s = JSON.parse(text) as { job: Job | null; history: Job[] };
      this.job = s.job ?? null;
      this.history = s.history ?? [];
    } catch {}
  }

  private save(): Promise<void> {
    return this.host.writeState(JSON.stringify({ job: this.job, history: this.history }, null, 1));
  }
}

class Timeout extends Error {}

export const preflightName = (job: Job) => `openartifactd-preflight-${job.id}`;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const mb = (n: number) => `${Math.round(n / 2 ** 20)} MB`;
const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
