import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { GROUP_STATE_PATH } from "./config.ts";
import type { QqGroupEvent } from "./security.ts";

export type GroupStateEntry = { type: string; timestamp: string; data: Record<string, any>; updatedAt: string };
type Store = { version: 1; groups: Record<string, GroupStateEntry> };

export class GroupStateStore {
  private readonly path: string;
  constructor(path = GROUP_STATE_PATH) { this.path = path; }

  private read(): Store {
    try {
      const value = existsSync(this.path) ? JSON.parse(readFileSync(this.path, "utf8")) : { version: 1, groups: {} };
      return { version: 1, groups: value.groups || {} };
    } catch { return { version: 1, groups: {} }; }
  }

  private write(value: Store) {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const temp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, this.path);
  }

  apply(event: QqGroupEvent) {
    const store = this.read();
    store.groups[event.groupOpenid] = { type: event.type, timestamp: event.timestamp, data: event.data, updatedAt: new Date().toISOString() };
    this.write(store);
  }

  get(groupOpenid: string): GroupStateEntry | undefined { return this.read().groups[groupOpenid]; }

  format(groupOpenid: string): string {
    const entry = this.get(groupOpenid);
    if (!entry) return "暂无群机器人状态事件。";
    return `最近事件：${entry.type}\n时间：${entry.timestamp || entry.updatedAt}\n详情：${JSON.stringify(entry.data).slice(0, 2000)}`;
  }
}
