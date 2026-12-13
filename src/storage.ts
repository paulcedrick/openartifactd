import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { S3Client } from "bun";
import type { Config } from "./config.ts";

/** Where artifact files live: a folder on disk, or any S3-compatible bucket. */
export interface Storage {
  put(key: string, data: Uint8Array, type: string): Promise<void>;
  get(key: string): Promise<Uint8Array | null>;
  /** Removes one file. A file that isn't there is not an error. */
  delete(key: string): Promise<void>;
  /** Every file under `prefix`, which must end with "/", with its size in bytes. */
  list(prefix: string): Promise<{ key: string; size: number }[]>;
  /** Removes every file under `prefix`, which must end with "/". */
  deleteAll(prefix: string): Promise<void>;
}

/** Keys under a page: all its versions' files and its doc images. */
export const pagePrefix = (id: string) => `a/${id}/`;
export const versionPrefix = (id: string, version: number) => `a/${id}/v${version}/`;
export const docFileKey = (id: string, name: string) => `a/${id}/files/${name}`;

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
      async delete(key) {
        await rm(path(key), { force: true });
      },
      async list(prefix) {
        if (!prefix.endsWith("/")) throw new Error("list needs a folder prefix");
        const names = await readdir(path(prefix.slice(0, -1)), { recursive: true }).catch((e: { code?: string }) => {
          if (e.code === "ENOENT") return [] as string[];
          throw e;
        });
        const out: { key: string; size: number }[] = [];
        for (const name of names) {
          const key = prefix + name.split("\\").join("/");
          const s = await stat(path(key));
          if (s.isFile()) out.push({ key, size: s.size });
        }
        return out.sort((a, b) => (a.key < b.key ? -1 : 1));
      },
      async deleteAll(prefix) {
        if (!prefix.endsWith("/")) throw new Error("deleteAll needs a folder prefix");
        await rm(path(prefix.slice(0, -1)), { recursive: true, force: true });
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
    async delete(key) {
      // S3 answers a delete of a missing key with success too.
      await client.delete(key);
    },
    list,
    async deleteAll(prefix) {
      if (!prefix.endsWith("/")) throw new Error("deleteAll needs a folder prefix");
      for (const f of await list(prefix)) await client.delete(f.key);
    },
  };

  async function list(prefix: string) {
    if (!prefix.endsWith("/")) throw new Error("list needs a folder prefix");
    const out: { key: string; size: number }[] = [];
    let token: string | undefined;
    do {
      const r = await client.list({ prefix, ...(token ? { continuationToken: token } : {}) });
      for (const c of r.contents ?? []) out.push({ key: c.key, size: c.size ?? 0 });
      token = r.isTruncated ? r.nextContinuationToken : undefined;
    } while (token);
    return out;
  }
}

export const fileKey = (id: string, version: number, path: string) => `a/${id}/v${version}/${path}`;
