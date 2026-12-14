// Page traffic: how many bytes the pages domain served for each workspace this month (published pages and their
// files, opened in the viewer or on their own). Shown on the usage screen; an extension may cap it.
//
//   content host ── served bytes ──> add(ws) ── in memory ──every 30 s──> page_traffic (one row per workspace and month)
//                                                    │
//   usage screen, limits ── thisMonth(ws) ──────────┴── row as last read + what hasn't been written yet
//
// Counting stays in memory between writes so serving a file costs no database write. A crash loses at most the last
// 30 seconds of counts; a clean stop writes them (src/start.ts).

import type { Db } from "./db.ts";
import type { WorkspaceId } from "./workspaces.ts";

const FLUSH_MS = 30_000;
/** How long a workspace's stored count is trusted before it is read again (another server may have added to it). */
const READ_MS = 60_000;

/** The first day of the current month, in UTC: the row a byte served now is counted in. */
export const monthOf = (d = new Date()) => `${d.toISOString().slice(0, 7)}-01`;

export class Traffic {
  private pending = new Map<WorkspaceId, number>();
  private stored = new Map<WorkspaceId, { month: string; bytes: number; at: number }>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private flushing: Promise<void> | null = null;

  constructor(private db: Db) {}

  /** Counts bytes served for a workspace's page. */
  add(ws: WorkspaceId, bytes: number) {
    if (bytes <= 0) return;
    this.pending.set(ws, (this.pending.get(ws) ?? 0) + bytes);
  }

  /** Bytes served for the workspace this month: what is stored plus what isn't written yet. */
  async thisMonth(ws: WorkspaceId): Promise<number> {
    const month = monthOf();
    let s = this.stored.get(ws);
    if (!s || s.month !== month || Date.now() - s.at > READ_MS) {
      const [r] = await this.db.in(ws)`select bytes::float8 as bytes from page_traffic where workspace_id = ${ws} and month = ${month}`;
      s = { month, bytes: Number(r?.bytes ?? 0), at: Date.now() };
      this.stored.set(ws, s);
    }
    return s.bytes + (this.pending.get(ws) ?? 0);
  }

  /** Writes the counts kept in memory. One write at a time; a call during one waits for it and writes again. */
  async flush(): Promise<void> {
    while (this.flushing) await this.flushing;
    if (!this.pending.size) return;
    const batch = this.pending;
    this.pending = new Map();
    const month = monthOf();
    this.flushing = (async () => {
      for (const [ws, bytes] of batch) {
        try {
          await this.db.in(ws)`
            insert into page_traffic (workspace_id, month, bytes) values (${ws}, ${month}, ${bytes})
            on conflict (workspace_id, month) do update set bytes = page_traffic.bytes + excluded.bytes`;
          const s = this.stored.get(ws);
          if (s?.month === month) s.bytes += bytes;
        } catch (e) {
          // A workspace deleted meanwhile has nothing to count. Counts are a measure, not a bill: one failed write is
          // logged and dropped rather than retried forever.
          console.error(`Page traffic: couldn't count ${bytes} bytes for workspace ${ws}:`, e);
        }
      }
    })().finally(() => (this.flushing = null));
    await this.flushing;
  }

  start() {
    this.timer ??= setInterval(() => void this.flush().catch((e) => console.error("Page traffic: write failed:", e)), FLUSH_MS);
    this.timer.unref?.();
  }

  async close() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.flush();
  }
}
