import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { GROUP_CONTEXT_PATH } from "./config.ts";
import type { QqAttachment, QqInbound } from "./security.ts";

export type GroupContextEntry = {
  messageId: string;
  authorOpenid: string;
  authorName?: string;
  authorRole?: string;
  content: string;
  timestamp: string;
  mentioned: boolean;
  attachments: QqAttachment[];
  ark?: QqInbound["ark"];
};

type Store = { version: 1; groups: Record<string, GroupContextEntry[]> };

export class GroupContextStore {
  private readonly path: string;
  constructor(path = GROUP_CONTEXT_PATH) { this.path = path; }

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

  add(msg: QqInbound, limit = 30) {
    if (msg.kind !== "group") return;
    const store = this.read();
    const max = Math.max(1, Math.min(200, limit));
    const entry: GroupContextEntry = {
      messageId: msg.messageId,
      authorOpenid: msg.authorOpenid,
      authorName: msg.authorName,
      authorRole: msg.authorRole,
      content: msg.content.slice(0, 4000),
      timestamp: msg.timestamp,
      mentioned: msg.mentioned === true,
      attachments: msg.attachments.map((attachment, index) => ({ ...attachment, id: attachment.id || `${msg.messageId}:${index}` })),
      ark: msg.ark,
    };
    const entries = [entry, ...(store.groups[msg.conversationOpenid] || []).filter((item) => item.messageId !== msg.messageId)].slice(0, max);
    store.groups[msg.conversationOpenid] = entries;
    this.write(store);
  }

  list(groupOpenid: string, limit = 20): GroupContextEntry[] {
    const max = Math.max(1, Math.min(200, limit));
    return (this.read().groups[groupOpenid] || []).slice(0, max);
  }

  findAttachment(groupOpenid: string, attachmentId: string): { entry: GroupContextEntry; attachment: QqAttachment } | null {
    const entry = (this.read().groups[groupOpenid] || []).find((item) => item.attachments.some((attachment) => attachment.id === attachmentId));
    const attachment = entry?.attachments.find((item) => item.id === attachmentId);
    return entry && attachment ? { entry, attachment } : null;
  }

  format(groupOpenid: string, limit = 20): string {
    const entries = this.list(groupOpenid, limit);
    if (!entries.length) return "该群暂无已接收的群聊上下文。";
    return entries.map((entry, index) => {
      const who = entry.authorName || entry.authorOpenid;
      const files = entry.attachments.map((attachment) => `${attachment.filename}（id=${attachment.id}，${attachment.size} bytes）`).join("、");
      return `${index + 1}. [${entry.timestamp || "时间未知"}] ${who}${entry.mentioned ? " @Pi" : ""}: ${entry.content || "（无文本）"}${files ? `\n   附件：${files}` : ""}${entry.ark ? `\n   卡片：${entry.ark.name || entry.ark.type || "未知"}` : ""}`;
    }).join("\n");
  }

  clear(groupOpenid: string) {
    const store = this.read();
    delete store.groups[groupOpenid];
    this.write(store);
  }
}
