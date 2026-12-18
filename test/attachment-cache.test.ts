import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttachmentCache, attachmentCacheKey } from "../src/attachment-cache.ts";

const root = mkdtempSync(join(tmpdir(), "qq-attachment-cache-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

test("attachment cache returns stored bytes and contentType", async () => {
  const cache = new AttachmentCache(join(root, "basic"), 1024, 60);
  const key = attachmentCacheKey("g1", "a1", "a.pdf", 3);
  assert.equal(await cache.put(key, { data: Buffer.from("abc"), contentType: "application/pdf" }), true);
  const cached = await cache.get(key);
  assert.equal(cached?.data.toString(), "abc");
  assert.equal(cached?.contentType, "application/pdf");
});

test("attachment cache expires entries by mtime", async () => {
  const dir = join(root, "ttl");
  const cache = new AttachmentCache(dir, 1024, 1);
  const key = attachmentCacheKey("g1", "a2", "a.txt", 1);
  await cache.put(key, { data: Buffer.from("x"), contentType: "text/plain" });
  const old = new Date(Date.now() - 5000);
  utimesSync(join(dir, `${key}.bin`), old, old);
  assert.equal(await cache.get(key), null);
});

test("attachment cache evicts oldest entries to stay within capacity", async () => {
  const cache = new AttachmentCache(join(root, "capacity"), 10, 60);
  const first = attachmentCacheKey("g1", "first", "a.bin", 8);
  const second = attachmentCacheKey("g1", "second", "b.bin", 8);
  assert.equal(await cache.put(first, { data: Buffer.alloc(8, 1), contentType: "application/octet-stream" }), true);
  assert.equal(await cache.put(second, { data: Buffer.alloc(8, 2), contentType: "application/octet-stream" }), true);
  assert.equal(await cache.get(first), null);
  assert.equal((await cache.get(second))?.data.length, 8);
});
