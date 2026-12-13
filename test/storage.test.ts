// Storage on disk and in an S3 bucket: what deleting and counting a page's files rely on.

import { afterAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeStorage, type Storage } from "../src/storage.ts";

/**
 * Enough of S3 for the storage code: put, get, delete and ListObjectsV2, path-style. It answers at most two keys
 * per list call, so code that ignores the continuation token sees only the first page.
 */
const objects = new Map<string, Uint8Array>();
const s3 = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    const key = decodeURIComponent(url.pathname.replace(/^\/bucket\/?/, ""));
    if (req.method === "PUT") {
      objects.set(key, new Uint8Array(await req.arrayBuffer()));
      return new Response(null, { status: 200 });
    }
    if (req.method === "DELETE") {
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    if (url.searchParams.get("list-type") === "2") {
      const prefix = url.searchParams.get("prefix") ?? "";
      const after = url.searchParams.get("continuation-token") ?? "";
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix) && k > after).sort();
      const page = keys.slice(0, 2);
      const more = keys.length > 2;
      const contents = page.map((k) => `<Contents><Key>${k}</Key><Size>${objects.get(k)!.byteLength}</Size></Contents>`).join("");
      return new Response(
        `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>bucket</Name><Prefix>${prefix}</Prefix><KeyCount>${page.length}</KeyCount><MaxKeys>2</MaxKeys><IsTruncated>${more}</IsTruncated>${contents}${more ? `<NextContinuationToken>${page.at(-1)}</NextContinuationToken>` : ""}</ListBucketResult>`,
        { headers: { "content-type": "application/xml" } },
      );
    }
    const data = objects.get(key);
    return data
      ? new Response(data as Uint8Array<ArrayBuffer>)
      : new Response(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchKey</Code><Message>none</Message></Error>`, { status: 404, headers: { "content-type": "application/xml" } });
  },
});
afterAll(() => s3.stop());

const kinds: [string, () => Storage][] = [
  ["on disk", () => makeStorage({ kind: "fs", dir: mkdtempSync(join(tmpdir(), "oa-store-")) })],
  [
    "in an S3 bucket",
    () => {
      objects.clear();
      return makeStorage({ kind: "s3", endpoint: `http://127.0.0.1:${s3.port}`, region: "auto", bucket: "bucket", accessKeyId: "k", secretAccessKey: "s" });
    },
  ],
];

for (const [where, make] of kinds) {
  test(`${where}: a page's files are listed with their sizes, deleted one at a time or by folder, and nothing else goes`, async () => {
    const storage = make();
    const put = (key: string, size: number) => storage.put(key, new Uint8Array(size), "text/html");
    await put("a/p1/v1/index.html", 10);
    await put("a/p1/v1/css/app.css", 20);
    await put("a/p1/v2/index.html", 30);
    await put("a/p1/files/pic.png", 40);
    await put("a/p10/v1/index.html", 50); // shares "a/p1" but is another page

    expect(await storage.list("a/p1/")).toEqual([
      { key: "a/p1/files/pic.png", size: 40 },
      { key: "a/p1/v1/css/app.css", size: 20 },
      { key: "a/p1/v1/index.html", size: 10 },
      { key: "a/p1/v2/index.html", size: 30 },
    ]);
    expect(await storage.list("a/nothing/")).toEqual([]);

    await storage.deleteAll("a/p1/v1/");
    expect((await storage.list("a/p1/")).map((f) => f.key)).toEqual(["a/p1/files/pic.png", "a/p1/v2/index.html"]);
    await storage.delete("a/p1/files/pic.png");
    await storage.delete("a/p1/files/pic.png"); // already gone: not an error
    expect(await storage.get("a/p1/files/pic.png")).toBeNull();
    await storage.deleteAll("a/p1/");
    expect(await storage.list("a/p1/")).toEqual([]);
    expect((await storage.list("a/p10/")).map((f) => f.key)).toEqual(["a/p10/v1/index.html"]);
    await expect(storage.deleteAll("a/p10")).rejects.toThrow(/folder/);
    await expect(storage.list("a/p1")).rejects.toThrow(/folder/);
  });
}
