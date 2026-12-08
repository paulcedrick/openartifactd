// The daily look for a newer release. It reads the image tags on GHCR (public, no login) and the release notes from
// GitHub's API, and keeps the answer in memory for admins to see. It never downloads or installs anything: that is
// the updater's job, after an admin confirms.

import type { UpdateConfig } from "./config.ts";

export type Release = { version: string; name: string; notes: string; url: string; published_at: string | null };

export type UpdateStatus =
  | { state: "off"; reason: string }
  | { state: "pending"; channel: string; current: string }
  | { state: "error"; channel: string; current: string; error: string; checkedAt: string }
  | { state: "current"; channel: string; current: string; latest: string; checkedAt: string }
  | { state: "available"; channel: string; current: string; latest: string; releases: Release[]; releasesUrl: string; checkedAt: string };

type Semver = [number, number, number];

/** A plain release version, 0.5.1. Anything else (0.5.1-dev, edge-1a2b3c, stable) is null. */
export function parseVersion(v: string): Semver | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export const compareVersions = (a: Semver, b: Semver) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** The newest of `tags` that the channel allows: every release on stable, one minor line on 0.5. */
export function newestOnChannel(tags: string[], channel: string): string | null {
  const line = /^(\d+)\.(\d+)$/.exec(channel);
  let best: Semver | null = null;
  for (const t of tags) {
    const v = parseVersion(t);
    if (!v || t.startsWith("v")) continue;
    if (line && (v[0] !== Number(line[1]) || v[1] !== Number(line[2]))) continue;
    if (!best || compareVersions(v, best) > 0) best = v;
  }
  return best ? best.join(".") : null;
}

const DAY = 24 * 3600_000;
const RETRY = 3600_000;
const NOTES_MAX = 20_000;

export class Updates {
  private status: UpdateStatus;
  private running?: Promise<UpdateStatus>;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    private cfg: UpdateConfig,
    private version: string,
    private fetcher: typeof fetch = fetch,
  ) {
    this.status = this.initial();
  }

  private initial(): UpdateStatus {
    if (!this.cfg.enabled) return { state: "off", reason: "Update checks are turned off (UPDATE_CHECK=off)." };
    if (this.cfg.channel === "edge") return { state: "off", reason: "This server follows edge, which changes with every merge, so it isn't compared." };
    if (!parseVersion(this.version)) return { state: "off", reason: `${this.version} is not a release build, so it isn't compared with releases.` };
    return { state: "pending", channel: this.cfg.channel, current: this.version };
  }

  /** What the last check found. */
  current(): UpdateStatus {
    return this.status;
  }

  /** Checks a minute after start, then once a day; after a failure, again in an hour. */
  start(firstDelay = 60_000): void {
    if (this.status.state === "off") return;
    const run = async (): Promise<void> => {
      const s = await this.check();
      this.timer = setTimeout(run, s.state === "error" ? RETRY : DAY);
      this.timer.unref?.();
    };
    this.timer = setTimeout(run, firstDelay);
    this.timer.unref?.();
  }

  stop(): void {
    clearTimeout(this.timer);
  }

  /** Looks now. Never throws: a failure becomes the "error" state, and the last good answer is replaced by it. */
  check(): Promise<UpdateStatus> {
    if (this.status.state === "off") return Promise.resolve(this.status);
    this.running ??= this.look()
      .catch((e): UpdateStatus => ({
        state: "error",
        channel: this.cfg.channel,
        current: this.version,
        error: (e as Error).message,
        checkedAt: new Date().toISOString(),
      }))
      .then((s) => {
        this.status = s;
        this.running = undefined;
        return s;
      });
    return this.running;
  }

  private async get(url: string, headers: Record<string, string> = {}): Promise<Response> {
    const r = await this.fetcher(url, { headers: { "user-agent": `openartifactd/${this.version}`, ...headers }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`${new URL(url).host} answered HTTP ${r.status}`);
    return r;
  }

  private async look(): Promise<UpdateStatus> {
    const { registry, repository } = this.cfg.image;
    // GHCR hands out an anonymous pull token for public images.
    const { token } = (await (await this.get(`${registry}/token?scope=repository:${repository}:pull`)).json()) as { token: string };
    const { tags } = (await (await this.get(`${registry}/v2/${repository}/tags/list?n=1000`, { authorization: `Bearer ${token}` })).json()) as {
      tags: string[] | null;
    };
    const latest = newestOnChannel(tags ?? [], this.cfg.channel);
    const checkedAt = new Date().toISOString();
    const base = { channel: this.cfg.channel, current: this.version, checkedAt };
    const cur = parseVersion(this.version)!;
    if (!latest) throw new Error(`No releases on the ${this.cfg.channel} channel`);
    if (compareVersions(parseVersion(latest)!, cur) <= 0) return { state: "current", ...base, latest };
    return { state: "available", ...base, latest, releases: await this.notes(cur, parseVersion(latest)!), releasesUrl: this.releasesPage() };
  }

  private releasesPage(): string {
    const m = /\/repos\/([^/]+\/[^/]+)\/releases$/.exec(this.cfg.releasesApi);
    return m ? `https://github.com/${m[1]}/releases` : this.cfg.releasesApi;
  }

  /** Notes of every release after the running one, up to the one offered, newest first. Missing notes aren't fatal. */
  private async notes(after: Semver, upTo: Semver): Promise<Release[]> {
    try {
      const list = (await (await this.get(`${this.cfg.releasesApi}?per_page=50`, { accept: "application/vnd.github+json" })).json()) as {
        tag_name: string;
        name: string | null;
        body: string | null;
        html_url: string;
        published_at: string | null;
        draft: boolean;
        prerelease: boolean;
      }[];
      return list
        .flatMap((r) => {
          const v = parseVersion(r.tag_name);
          if (!v || r.draft || r.prerelease || compareVersions(v, after) <= 0 || compareVersions(v, upTo) > 0) return [];
          const notes = (r.body ?? "").length > NOTES_MAX ? `${r.body!.slice(0, NOTES_MAX)}…` : (r.body ?? "");
          return [{ v, release: { version: v.join("."), name: r.name || `v${v.join(".")}`, notes, url: r.html_url, published_at: r.published_at } }];
        })
        .sort((a, b) => compareVersions(b.v, a.v))
        .map((x) => x.release);
    } catch {
      return [];
    }
  }
}
