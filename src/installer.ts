// The app's side of the Update button. It asks the updater service (src/updater, its own container) to install the
// release the daily check offers, or to go back, and passes on its progress. The app never touches Docker itself.

import type { UpdaterConfig } from "./config.ts";
import type { Job } from "./updater/core.ts";
import type { Updates } from "./updates.ts";

export type Backup = { file: string; bytes: number; created_at: string };

/** What the updater's GET /status answers. */
export type UpdaterStatus = {
  version: string;
  job: Job | null;
  history: Omit<Job, "log">[];
  backups: Backup[];
  can_go_back: { to: string } | null;
};

export type Progress = { reachable: true; updater: UpdaterStatus } | { reachable: false; reason: string; /** How this server is updated instead (UPDATE_COMMAND). */ command?: string };

export type Started = { ok: true; job: Job } | { ok: false; status: 400 | 409 | 503; error: string };

const TIMEOUT = 5_000;

class Unreachable extends Error {}

export class Installer {
  constructor(
    private cfg: UpdaterConfig,
    private updates: Updates,
    private fetcher: typeof fetch = fetch,
  ) {}

  /** The running or last job, history and backups; or why the updater can't be asked. */
  async progress(): Promise<Progress> {
    try {
      const r = await this.call("GET", "/status");
      if (r.status !== 200) return this.unreachable(errorOf(r.body) ?? `The updater answered ${r.status}.`);
      return { reachable: true, updater: r.body as UpdaterStatus };
    } catch (e) {
      return this.unreachable((e as Error).message);
    }
  }

  private unreachable(reason: string): Progress {
    return { reachable: false, reason, command: this.cfg.url ? undefined : this.cfg.command };
  }

  /** Installs `version`, which must be the release the update check offers right now. */
  async install(version: string, by: string): Promise<Started> {
    const s = this.updates.current();
    if (s.state !== "available" || s.latest !== version) {
      const offered = s.state === "available" ? ` This server offers ${s.latest}.` : "";
      return { ok: false, status: 409, error: `Only the release this server offers can be installed.${offered}` };
    }
    return this.start("/update", { version, by });
  }

  /** Puts back the version that ran before the last successful update. */
  goBack(by: string): Promise<Started> {
    return this.start("/go-back", { by });
  }

  private async start(path: string, body: unknown): Promise<Started> {
    try {
      const r = await this.call("POST", path, body);
      if (r.status === 202) return { ok: true, job: (r.body as { job: Job }).job };
      return { ok: false, status: r.status === 409 ? 409 : 400, error: errorOf(r.body) ?? `The updater answered ${r.status}.` };
    } catch (e) {
      return { ok: false, status: 503, error: (e as Error).message };
    }
  }

  private async call(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
    const { url, token, command } = this.cfg;
    if (!url && command) throw new Unreachable(`This server is updated with a command: ${command}`);
    if (!url) throw new Unreachable("The updater is turned off on this server (UPDATER_URL=off).");
    if (!token) throw new Unreachable("No updater token: set SESSION_SECRET or UPDATER_TOKEN.");
    let res: Response;
    try {
      res = await this.fetcher(`${url}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT),
      });
    } catch {
      throw new Unreachable(`The updater service isn't reachable at ${url}.`);
    }
    if (res.status === 401) throw new Unreachable("The updater refused the app's token. UPDATER_TOKEN must be the same for both, or unset for both.");
    return { status: res.status, body: await res.json().catch(() => null) };
  }
}

const errorOf = (body: unknown): string | null =>
  body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error : null;
