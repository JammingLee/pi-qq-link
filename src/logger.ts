import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR } from "./config.ts";

const LOG_PATH = join(CONFIG_DIR, "logs", "events.jsonl");
const MAX_BYTES = 2 * 1024 * 1024;

function sanitize(value: unknown, key = ""): unknown {
  if (/secret|token|password|authorization/i.test(key)) return "[redacted]";
  if (typeof value === "string") return value.length > 2000 ? `${value.slice(0, 2000)}...` : value;
  if (Array.isArray(value)) return value.map((item) => sanitize(item));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitize(v, k)]));
  return value;
}

export function logEvent(event: string, details: Record<string, unknown> = {}) {
  try {
    mkdirSync(join(CONFIG_DIR, "logs"), { recursive: true, mode: 0o700 });
    try { if (statSync(LOG_PATH).size > MAX_BYTES) renameSync(LOG_PATH, `${LOG_PATH}.1`); } catch {}
    appendFileSync(LOG_PATH, JSON.stringify({ at: new Date().toISOString(), event, details: sanitize(details) }) + "\n", { mode: 0o600 });
  } catch { /* logging must never break message handling */ }
}

export function readRecentEvents(limit = 100): string[] {
  try {
    const lines = readFileSync(LOG_PATH, "utf8").trim().split("\n");
    return lines.slice(-limit);
  } catch { return []; }
}
