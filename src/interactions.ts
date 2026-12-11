import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type QqKeyboard = {
  content: { rows: { buttons: QqButton[] }[] };
};

export type QqButton = {
  id: string;
  render_data: { label: string; visited_label: string; style: number };
  action: { type: 1; permission: { type: 2; specify_role_ids: string[]; specify_user_ids: string[] }; click_limit: 1; data: string; at_bot_show_channel_list: false };
};

type Pending = { key: string; action: "model" | "thinking" | "resume" | "resume_page" | "continue" | "stop" | "new" | "status" | "answer"; value: string; expiresAt: number };
const ACTIONS = new Set<Pending["action"]>(["model", "thinking", "resume", "resume_page", "continue", "stop", "new", "status", "answer"]);

export class InteractionDedupe {
  private seen = new Map<string, number>();
  private readonly statePath?: string;

  constructor(statePath?: string) { this.statePath = statePath; this.load(); }

  claim(id: string, now = Date.now()): boolean {
    if (!id) return false;
    for (const [key, at] of this.seen) if (now - at > 86_400_000) this.seen.delete(key);
    if (this.seen.has(id)) return false;
    this.seen.set(id, now);
    this.save();
    return true;
  }

  private load() {
    if (!this.statePath || !existsSync(this.statePath)) return;
    try {
      const value = JSON.parse(readFileSync(this.statePath, "utf8"));
      for (const [id, at] of Object.entries(value.seen || {})) if (Number.isFinite(at)) this.seen.set(id, Number(at));
    } catch { /* corrupt dedupe cache must not block startup */ }
  }

  private save() {
    if (!this.statePath) return;
    try {
      mkdirSync(dirname(this.statePath), { recursive: true, mode: 0o700 });
      const temp = `${this.statePath}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify({ version: 1, seen: Object.fromEntries(this.seen) }, null, 2) + "\n", { mode: 0o600 });
      renameSync(temp, this.statePath);
    } catch { /* dedupe persistence is best-effort */ }
  }
}

export class CommandButtons {
  private pending = new Map<string, Pending>();
  private statePath?: string;

  constructor(statePath?: string) {
    this.statePath = statePath;
    this.load();
  }

  issue(key: string, action: Pending["action"], value: string, label: string): QqButton {
    const nonce = randomBytes(9).toString("base64url");
    this.pending.set(nonce, { key, action, value, expiresAt: Date.now() + 10 * 60_000 });
    for (const [id, item] of this.pending) if (item.expiresAt < Date.now()) this.pending.delete(id);
    this.save();
    const parts = key.split(":");
    const authorOpenid = parts.length >= 3 ? parts[2] : "";
    return {
      id: `b_${nonce}`,
      render_data: { label, visited_label: "已选择", style: 1 },
      action: {
        type: 1,
        permission: { type: 2, specify_role_ids: [], specify_user_ids: authorOpenid ? [authorOpenid] : [] },
        click_limit: 1,
        data: `qq:${nonce}:${action}:${encodeURIComponent(value)}`,
        at_bot_show_channel_list: false,
      },
    };
  }

  keyboard(rows: QqButton[][]): QqKeyboard {
    return { content: { rows: rows.filter((row) => row.length > 0).slice(0, 5).map((buttons) => ({ buttons: buttons.slice(0, 5) })) } };
  }

  consume(data: string, key: string): Pending | null {
    let payload = String(data || "");
    if (!payload.startsWith("qq:")) {
      try { const decoded = Buffer.from(payload, "base64url").toString("utf8"); if (decoded.startsWith("qq:")) payload = decoded; } catch {}
    }
    const [prefix, nonce, action, rawValue] = payload.split(":");
    if (prefix !== "qq" || !nonce) return null;
    const item = this.pending.get(nonce);
    if (!item) return null;
    if (item.key !== key || item.expiresAt < Date.now() || !ACTIONS.has(action as Pending["action"])) return null;
    let value = "";
    try { value = decodeURIComponent(rawValue || ""); } catch { return null; }
    if (value !== item.value) return null;
    this.pending.delete(nonce);
    this.save();
    return item;
  }

  clear() { this.pending.clear(); this.save(); }

  private load() {
    if (!this.statePath || !existsSync(this.statePath)) return;
    try {
      const value = JSON.parse(readFileSync(this.statePath, "utf8"));
      const items = Array.isArray(value?.pending) ? value.pending : [];
      for (const item of items.slice(-500)) {
        if (!item || typeof item.nonce !== "string" || typeof item.key !== "string" || typeof item.value !== "string" || !ACTIONS.has(item.action) || !Number.isFinite(item.expiresAt) || item.expiresAt < Date.now()) continue;
        this.pending.set(item.nonce, { key: item.key, action: item.action, value: item.value, expiresAt: item.expiresAt });
      }
    } catch { /* a corrupt cache must not prevent the bridge from starting */ }
  }

  private save() {
    if (!this.statePath) return;
    try {
      mkdirSync(dirname(this.statePath), { recursive: true, mode: 0o700 });
      const temp = `${this.statePath}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify({ version: 1, pending: [...this.pending.entries()].map(([nonce, item]) => ({ nonce, ...item })) }, null, 2) + "\n", { mode: 0o600 });
      renameSync(temp, this.statePath);
    } catch { /* button persistence is best-effort */ }
  }
}
