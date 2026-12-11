import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type TaskPhase = "idle" | "queued" | "running" | "stopping" | "completed" | "failed" | "stopped";

export type TaskSnapshot = {
  phase: TaskPhase;
  startedAt?: number;
  updatedAt: number;
  history?: Array<{ phase: TaskPhase; at: number }>;
};

export class TaskStateMachine {
  private states = new Map<string, TaskSnapshot>();
  private readonly statePath?: string;

  constructor(statePath?: string) {
    this.statePath = statePath;
    this.load();
  }

  start(key: string, now = Date.now()): TaskSnapshot {
    const value = { phase: "running" as const, startedAt: now, updatedAt: now, history: [{ phase: "running" as const, at: now }] };
    this.states.set(key, value);
    this.save();
    return value;
  }

  update(key: string, phase: TaskPhase, now = Date.now()): TaskSnapshot {
    const previous = this.states.get(key);
    const value = { phase, startedAt: previous?.startedAt, updatedAt: now, history: [...(previous?.history || []), { phase, at: now }].slice(-20) };
    this.states.set(key, value);
    this.save();
    return value;
  }

  get(key: string): TaskSnapshot | undefined {
    return this.states.get(key);
  }

  clear(key: string): void {
    this.states.delete(key);
    this.save();
  }

  private load() {
    if (!this.statePath || !existsSync(this.statePath)) return;
    try {
      const value = JSON.parse(readFileSync(this.statePath, "utf8"));
      for (const [key, item] of Object.entries(value.tasks || {}) as Array<[string, TaskSnapshot]>) {
        const phase = item.phase === "running" || item.phase === "stopping" || item.phase === "queued" ? "failed" : item.phase;
        this.states.set(key, { ...item, phase, updatedAt: Date.now() });
      }
    } catch { /* corrupt task cache must not block startup */ }
  }

  private save() {
    if (!this.statePath) return;
    try {
      mkdirSync(dirname(this.statePath), { recursive: true, mode: 0o700 });
      const temp = `${this.statePath}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify({ version: 1, tasks: Object.fromEntries(this.states) }, null, 2) + "\n", { mode: 0o600 });
      renameSync(temp, this.statePath);
    } catch { /* task persistence is best-effort */ }
  }
}

export class TaskActivityGate {
  private active = true;
  private readonly isActive: () => boolean;
  constructor(isActive: () => boolean) { this.isActive = isActive; }
  get canSend(): boolean { return this.active && this.isActive(); }
  cancel(): void { this.active = false; }
}

export class SerialOutputQueue {
  private tails = new Map<string, Promise<void>>();

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(task);
    const tail = next.then(() => {}, () => {});
    this.tails.set(key, tail);
    void tail.finally(() => { if (this.tails.get(key) === tail) this.tails.delete(key); }).catch(() => {});
    return next;
  }
}
