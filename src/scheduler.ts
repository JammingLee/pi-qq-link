import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_DIR } from "./config.ts";
import type { QqInbound } from "./security.ts";

export type Reminder = {
  id: string;
  kind: "group" | "c2c";
  conversationOpenid: string;
  authorOpenid: string;
  text: string;
  at: number;
  mode: "message" | "prompt";
  repeat: "none" | "daily" | "weekly" | "monthly" | "interval";
  intervalSec?: number;
  timeZone?: string;
  until?: number;
  paused?: boolean;
  missedPolicy?: "run" | "skip";
  retryAt?: number;
  attempts?: number;
  status: "pending" | "sent" | "cancelled";
  createdAt: number;
};

const FILE = join(CONFIG_DIR, "reminders.json");

function read(): Reminder[] {
  try { const value = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : []; return Array.isArray(value) ? value : []; }
  catch { return []; }
}

function write(value: Reminder[]) {
  mkdirSync(dirname(FILE), { recursive: true, mode: 0o700 });
  const temp = `${FILE}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  chmodSync(temp, 0o600); renameSync(temp, FILE);
}

export function reminderInbound(reminder: Reminder): QqInbound {
  return {
    kind: reminder.kind,
    eventId: `reminder-${reminder.id}-${reminder.at}`,
    messageId: `reminder-${reminder.id}-${reminder.at}`,
    activeOnly: true,
    authorOpenid: reminder.authorOpenid,
    conversationOpenid: reminder.conversationOpenid,
    content: reminder.mode === "prompt" ? reminder.text : "",
    timestamp: new Date().toISOString(),
    messageType: 0,
    messageSeq: "",
    attachments: [],
  };
}

export class ReminderScheduler {
  private timer?: ReturnType<typeof setInterval>;
  private send: (reminder: Reminder) => Promise<void>;
  private inFlight = new Set<string>();
  constructor(send: (reminder: Reminder) => Promise<void>) { this.send = send; }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.runDue().catch(() => {}); }, 15_000);
    this.timer.unref?.();
    void this.runDue().catch(() => {});
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }

  add(input: { kind: "group" | "c2c"; conversationOpenid: string; authorOpenid: string; text: string; at: number; mode?: "message" | "prompt"; repeat?: Reminder["repeat"]; intervalSec?: number; timeZone?: string; until?: number; missedPolicy?: "run" | "skip" }): Reminder {
    if (!input.text.trim()) throw new Error("提醒内容不能为空");
    if (!Number.isFinite(input.at) || input.at <= Date.now()) throw new Error("提醒时间必须晚于当前时间");
    const repeat = input.repeat || "none";
    if (repeat === "interval" && (!input.intervalSec || input.intervalSec < 60)) throw new Error("周期任务间隔至少 60 秒");
    const reminder: Reminder = { id: randomUUID().slice(0, 8), ...input, text: input.text.trim().slice(0, 2000), at: input.at, mode: input.mode || "message", repeat, intervalSec: input.intervalSec, timeZone: input.timeZone, until: input.until, paused: false, missedPolicy: input.missedPolicy || "run", status: "pending", createdAt: Date.now() };
    const items = read(); items.push(reminder); write(items); return reminder;
  }

  list(msg: Pick<QqInbound, "kind" | "conversationOpenid" | "authorOpenid">): Reminder[] {
    return read().filter((item) => item.kind === msg.kind && item.conversationOpenid === msg.conversationOpenid && item.authorOpenid === msg.authorOpenid && item.status === "pending").sort((a, b) => a.at - b.at);
  }

  cancel(id: string, msg: Pick<QqInbound, "kind" | "conversationOpenid" | "authorOpenid">): boolean {
    const items = read(); const item = items.find((entry) => entry.id === id && entry.kind === msg.kind && entry.conversationOpenid === msg.conversationOpenid && entry.authorOpenid === msg.authorOpenid && entry.status === "pending");
    if (!item) return false; item.status = "cancelled"; write(items); return true;
  }

  setPaused(id: string, msg: Pick<QqInbound, "kind" | "conversationOpenid" | "authorOpenid">, paused: boolean): boolean {
    const items = read(); const item = items.find((entry) => entry.id === id && entry.kind === msg.kind && entry.conversationOpenid === msg.conversationOpenid && entry.authorOpenid === msg.authorOpenid && entry.status === "pending");
    if (!item) return false; item.paused = paused; write(items); return true;
  }

  async runDue() {
    const now = Date.now();
    for (const reminder of read().filter((item) => item.status === "pending" && !item.paused && (item.retryAt ?? item.at) <= now)) {
      if (reminder.until && reminder.at > reminder.until) {
        const items = read(); const item = items.find((entry) => entry.id === reminder.id); if (item) { item.status = "cancelled"; write(items); }
        continue;
      }
      if (reminder.missedPolicy === "skip" && now - reminder.at > 300_000) {
        const items = read(); const item = items.find((entry) => entry.id === reminder.id);
        if (item) { if (item.repeat === "none" || (item.until && nextReminderAt(item) > item.until)) item.status = "cancelled"; else item.at = nextReminderAt(item); write(items); }
        continue;
      }
      if (this.inFlight.has(reminder.id)) continue;
      this.inFlight.add(reminder.id);
      try {
        await this.send(reminder);
        const items = read(); const item = items.find((entry) => entry.id === reminder.id);
        if (item) {
          if (item.repeat === "none") item.status = "sent";
          else {
            item.at = nextReminderAt(item);
            if (item.until && item.at > item.until) item.status = "sent";
          }
          item.retryAt = undefined;
          item.attempts = 0;
          write(items);
        }
      } catch {
        // Keep pending reminders retryable with exponential backoff; the next tick will try again.
        const items = read();
        const item = items.find((entry) => entry.id === reminder.id);
        if (item) {
          item.attempts = (item.attempts || 0) + 1;
          item.retryAt = Date.now() + Math.min(3_600_000, 60_000 * 2 ** Math.min(item.attempts - 1, 6));
          write(items);
        }
      } finally {
        this.inFlight.delete(reminder.id);
      }
    }
  }
}

function nextReminderAt(reminder: Reminder): number {
  const date = new Date(reminder.at);
  if (reminder.repeat === "interval") return reminder.at + (reminder.intervalSec || 3600) * 1000;
  if (reminder.repeat === "daily") { date.setDate(date.getDate() + 1); return date.getTime(); }
  if (reminder.repeat === "weekly") { date.setDate(date.getDate() + 7); return date.getTime(); }
  if (reminder.repeat === "monthly") {
    const day = date.getDate(); const year = date.getFullYear(); const month = date.getMonth() + 1;
    const lastDay = new Date(year, month + 1, 0).getDate();
    date.setFullYear(year, month, Math.min(day, lastDay)); return date.getTime();
  }
  return reminder.at;
}

export function parseReminderTime(input: string, now = new Date()): number | undefined {
  const value = input.trim();
  const relative = value.match(/^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?$/i);
  if (relative && (relative[1] || relative[2] || relative[3])) return now.getTime() + ((Number(relative[1] || 0) * 3600) + (Number(relative[2] || 0) * 60) + Number(relative[3] || 0)) * 1000;
  const absolute = value.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/);
  if (absolute) { const date = new Date(Number(absolute[1]), Number(absolute[2]) - 1, Number(absolute[3]), Number(absolute[4]), Number(absolute[5])); return Number.isFinite(date.getTime()) ? date.getTime() : undefined; }
  const day = value.match(/^(今天|明天|后天)[ T](\d{2}):(\d{2})$/);
  if (day) { const date = new Date(now); date.setDate(date.getDate() + (day[1] === "今天" ? 0 : day[1] === "明天" ? 1 : 2)); date.setHours(Number(day[2]), Number(day[3]), 0, 0); return date.getTime(); }
  return undefined;
}
