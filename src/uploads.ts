import type { Actor } from "./artifacts.ts";
import { randomString, sha256 } from "./crypto.ts";
import type { Db } from "./db.ts";
import { asWorkspace, type WorkspaceId } from "./workspaces.ts";

/** What start_upload was called with. Fields sent with the upload itself win over these. */
export type UploadMeta = { id?: string; kind?: "page" | "deck" | "markdown"; title?: string; project?: string | null; tags?: string[]; note?: string | null };

export const UPLOAD_TTL_MINUTES = 10;

/** One-time upload links: made by an API key over MCP, used once by curl without the key. */
export class Uploads {
  constructor(private db: Db) {}

  async create(ws: WorkspaceId, actor: Actor, meta: UploadMeta, now = Date.now()): Promise<{ token: string; expiresAt: Date }> {
    const token = randomString(43);
    const expiresAt = new Date(now + UPLOAD_TTL_MINUTES * 60_000);
    // any-workspace: tidies away every workspace's long-expired links.
    await this.db.any`delete from upload_tokens where expires_at < now() - interval '1 day'`;
    await this.db.in(ws)`insert into upload_tokens (workspace_id, id, key_id, user_id, meta, expires_at)
                  values (${ws}, ${sha256(token)}, ${actor.keyId ?? null}, ${actor.userId ?? null}, ${meta}, ${expiresAt})`;
    return { token, expiresAt };
  }

  /** Marks the link used. Null if it's unknown, expired, already used, or its key was revoked. */
  async claim(token: string): Promise<{ ws: WorkspaceId; actor: Actor; meta: UploadMeta } | null> {
    if (!/^[A-Za-z0-9]{43}$/.test(token)) return null;
    // any-workspace: the link itself is the credential, and it carries its workspace.
    const [row] = await this.db.any`
      update upload_tokens t set used_at = now()
      where t.id = ${sha256(token)} and t.used_at is null and t.expires_at > now()
        and (t.key_id is null or exists (select 1 from api_keys k where k.id = t.key_id and k.revoked_at is null))
      returning t.workspace_id, t.key_id, t.user_id, t.meta`;
    if (!row) return null;
    return {
      ws: asWorkspace(row.workspace_id),
      actor: { keyId: row.key_id ?? undefined, userId: row.user_id ?? undefined },
      meta: (typeof row.meta === "string" ? JSON.parse(row.meta) : row.meta) as UploadMeta,
    };
  }

  /** Gives the link back after an upload that was refused (bad file type, too large), so it can be retried. */
  async release(token: string): Promise<void> {
    // any-workspace: the link that was just claimed, by its secret.
    await this.db.any`update upload_tokens set used_at = null where id = ${sha256(token)}`;
  }
}
