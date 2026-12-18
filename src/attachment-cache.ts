import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GROUP_ATTACHMENT_CACHE_DIR } from "./config.ts";

export type CachedAttachment = { data: Buffer; contentType: string };

export function attachmentCacheKey(groupOpenid: string, attachmentId: string, filename: string, size: number): string {
  return createHash("sha256").update(`${groupOpenid}\n${attachmentId}\n${filename}\n${size}`).digest("hex");
}

export class AttachmentCache {
  private readonly dir: string;
  private readonly maxBytes: number;
  private readonly ttlMs: number;

  constructor(dir = GROUP_ATTACHMENT_CACHE_DIR, maxBytes = 512 * 1024 * 1024, ttlSec = 86400) {
    this.dir = dir;
    this.maxBytes = Math.max(1, maxBytes);
    this.ttlMs = Math.max(1, ttlSec) * 1000;
  }

  private paths(key: string) {
    return { data: join(this.dir, `${key}.bin`), meta: join(this.dir, `${key}.json`) };
  }

  async get(key: string): Promise<CachedAttachment | null> {
    const { data: dataPath, meta: metaPath } = this.paths(key);
    try {
      const info = await stat(dataPath);
      if (Date.now() - info.mtimeMs > this.ttlMs) {
        await Promise.all([unlink(dataPath).catch(() => {}), unlink(metaPath).catch(() => {})]);
        return null;
      }
      const [data, meta] = await Promise.all([readFile(dataPath), readFile(metaPath, "utf8")]);
      const contentType = String(JSON.parse(meta).contentType || "application/octet-stream");
      return { data, contentType };
    } catch { return null; }
  }

  async put(key: string, value: CachedAttachment): Promise<boolean> {
    if (value.data.length > this.maxBytes) return false;
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await this.prune();
    let total = await this.totalBytes();
    const entries = await this.entries();
    for (const entry of entries) {
      if (total + value.data.length <= this.maxBytes) break;
      await this.remove(entry.key);
      total -= entry.size;
    }
    if (total + value.data.length > this.maxBytes) return false;
    const { data: dataPath, meta: metaPath } = this.paths(key);
    const tempData = `${dataPath}.${process.pid}.tmp`;
    const tempMeta = `${metaPath}.${process.pid}.tmp`;
    await writeFile(tempData, value.data, { mode: 0o600 });
    await writeFile(tempMeta, JSON.stringify({ contentType: value.contentType, savedAt: new Date().toISOString() }) + "\n", { mode: 0o600 });
    await rename(tempData, dataPath);
    await rename(tempMeta, metaPath);
    return true;
  }

  private async entries(): Promise<Array<{ key: string; path: string; size: number; mtimeMs: number }>> {
    try {
      const names = await readdir(this.dir);
      const rows = await Promise.all(names.filter((name) => name.endsWith(".bin")).map(async (name) => {
        const path = join(this.dir, name);
        try {
          const info = await stat(path);
          return { key: name.slice(0, -4), path, size: info.size, mtimeMs: info.mtimeMs };
        } catch { return null; }
      }));
      return rows.filter((row): row is { key: string; path: string; size: number; mtimeMs: number } => Boolean(row)).sort((a, b) => a.mtimeMs - b.mtimeMs);
    } catch { return []; }
  }

  private async totalBytes(): Promise<number> {
    return (await this.entries()).reduce((sum, entry) => sum + entry.size, 0);
  }

  private async remove(key: string): Promise<void> {
    const { data, meta } = this.paths(key);
    await Promise.all([unlink(data).catch(() => {}), unlink(meta).catch(() => {})]);
  }

  private async prune(): Promise<void> {
    const cutoff = Date.now() - this.ttlMs;
    for (const entry of await this.entries()) if (entry.mtimeMs < cutoff) await this.remove(entry.key);
  }
}
