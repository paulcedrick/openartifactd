import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { S3Client } from "bun";
import type { Config } from "./config.ts";

/** Where artifact files live: a folder on disk, or any S3-compatible bucket. */
export interface Storage {
  put(key: string, data: Uint8Array, type: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
}

export function makeStorage(cfg: Config["storage"]): Storage {
  if (cfg.kind === "fs") {
    const root = resolve(cfg.dir);
    const path = (key: string) => {
      const p = resolve(join(root, key));
      if (!p.startsWith(root + "/")) throw new Error("bad storage key");
      return p;
    };
    return {
      async put(key, data) {
        const p = path(key);
        await mkdir(dirname(p), { recursive: true });
        await Bun.write(p, data);
      },
      async get(key) {
        const f = Bun.file(path(key));
        return (await f.exists()) ? new Uint8Array(await f.arrayBuffer()) : null;
      },
    };
  }

  const client = new S3Client({
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    bucket: cfg.bucket,
    endpoint: cfg.endpoint,
    region: cfg.region,
  });
  return {
    async put(key, data, type) {
      await client.write(key, data, { type });
    },
    async get(key) {
      const f = client.file(key);
      try {
        return new Uint8Array(await f.arrayBuffer());
      } catch (e) {
        if ((e as { code?: string }).code === "NoSuchKey") return null;
        throw e;
      }
    },
  };
}

export const fileKey = (id: string, version: number, path: string) => `a/${id}/v${version}/${path}`;
