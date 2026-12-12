import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_DIR } from "./config.ts";
import type { QqInbound } from "./security.ts";
import { sessionKey } from "./security.ts";

export type TaskPhase = "queued" | "running" | "waiting_tool" | "completed" | "failed" | "stopped" | "interrupted";

export type TaskJournalEntry = {
  id: string;
  messageId: string;
  session: string;
  phase: TaskPhase;
  startedAt: number;
  updatedAt: number;
  lastProgressAt: number;
  tool?: string;
  error?: string;
  message?: QqInbound;
  notifiedAt?: number;
};

export class TaskJournal {
  private entries = new Map<string, TaskJournalEntry>();
  private readonly statePath: string;

  constructor(statePath = join(CONFIG_DIR, "task-journal.json")) {
    this.statePath = statePath;
    this.load();
  }

  start(msg: QqInbound, now = Date.now()): TaskJournalEntry {
    const session = sessionKey(msg);
    const entry: TaskJournalEntry = { id: msg.messageId, messageId: msg.messageId, session, phase: "running", startedAt: now, updatedAt: now, lastProgressAt: now, message: msg };
    this.entries.set(entry.id, entry);
    this.save();
    return entry;
  }

  progress(msg: QqInbound, detail: { tool?: string } = {}, now = Date.now()): void {
    const entry = this.entries.get(msg.messageId);
    if (!entry) return;
    entry.phase = detail.tool ? "waiting_tool" : "running";
    entry.tool = detail.tool;
    entry.updatedAt = now;
    entry.lastProgressAt = now;
    this.save();
  }

  finish(msg: QqInbound, phase: "completed" | "failed" | "stopped", error?: string, now = Date.now()): void {
    const entry = this.entries.get(msg.messageId);
    if (!entry) return;
    entry.phase = phase;
    entry.error = error?.slice(0, 500);
    entry.updatedAt = now;
    entry.lastProgressAt = now;
    this.save();
  }

  get(messageId: string): TaskJournalEntry | undefined { return this.entries.get(messageId); }

  interrupted(): TaskJournalEntry[] {
    return [...this.entries.values()].filter((entry) => entry.phase === "interrupted" && entry.message && !entry.notifiedAt);
  }

  markNotified(messageId: string, now = Date.now()): void {
    const entry = this.entries.get(messageId);
    if (!entry) return;
    entry.notifiedAt = now;
    entry.updatedAt = now;
    this.save();
  }

  private load() {
    if (!existsSync(this.statePath)) return;
    try {
      const value = JSON.parse(readFileSync(this.statePath, "utf8"));
      for (const entry of Array.isArray(value?.tasks) ? value.tasks : []) {
        if (!entry || typeof entry.id !== "string" || typeof entry.session !== "string") continue;
        const phase: TaskPhase = ["queued", "running", "waiting_tool"].includes(entry.phase) ? "interrupted" : entry.phase;
        this.entries.set(entry.id, { ...entry, phase, error: phase === "interrupted" ? "Bridge restarted before task completion" : entry.error });
      }
    } catch { /* corrupt journal must not block startup */ }
  }

  private save() {
    try {
      mkdirSync(dirname(this.statePath), { recursive: true, mode: 0o700 });
      const temp = `${this.statePath}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify({ version: 1, tasks: [...this.entries.values()].slice(-500) }, null, 2) + "\n", { mode: 0o600 });
      renameSync(temp, this.statePath);
    } catch { /* journal persistence is best-effort */ }
  }
}
