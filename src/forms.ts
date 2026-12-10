import { randomUUID } from "node:crypto";
import type { QqClient } from "./qq-client.ts";
import type { CommandButtons } from "./interactions.ts";
import type { QqInbound } from "./security.ts";
import { sessionKey } from "./security.ts";
import { logEvent } from "./logger.ts";

type PendingForm = {
  key: string;
  question: string;
  options: string[];
  multiple: boolean;
  selected: Set<number>;
  resolve: (value: string[]) => void;
  timer: ReturnType<typeof setTimeout>;
  client: QqClient;
  seq: number;
  onSent?: () => void;
  validation?: { type: string; pattern?: string };
};

export class QQFormManager {
  private pending = new Map<string, PendingForm>();

  async ask(msg: QqInbound, client: QqClient, buttons: CommandButtons, question: string, options: string[] = [], multiple = false, seq = 1, onSent?: () => void, validation?: { type: string; pattern?: string }, timeoutSec = 120): Promise<string[]> {
    const id = randomUUID().slice(0, 8);
    const key = sessionKey(msg);
    const cleanOptions = options.map((item) => item.trim()).filter(Boolean).slice(0, 4);
    if (multiple && cleanOptions.length < 2) throw new Error("多选表单至少需要两个选项");
    if (!multiple && cleanOptions.length > 0 && cleanOptions.length < 2) throw new Error("单选表单至少需要两个选项");
    return new Promise<string[]>((resolve) => {
      logEvent("form.opened", { id, key, question, options: cleanOptions, multiple });
      const timer = setTimeout(() => { this.pending.delete(id); logEvent("form.timeout", { id, key }); resolve([]); }, Math.max(10, Math.min(600, timeoutSec)) * 1000);
      timer.unref?.();
      this.pending.set(id, { key, question, options: cleanOptions, multiple, selected: new Set(), resolve, timer, client, seq, onSent, validation });
      const rows = cleanOptions.map((option, index) => [buttons.issue(key, "answer", `${id}:${index}`, option.slice(0, 10))]);
      if (multiple) rows.push([buttons.issue(key, "answer", `${id}:done`, "完成")]);
      void client.reply(msg, `**${question}**${cleanOptions.length ? "" : "\n请直接回复文字答案。"}`, seq, cleanOptions.length ? buttons.keyboard(rows) : undefined, true).then(() => onSent?.()).catch((error) => {
        clearTimeout(timer); this.pending.delete(id); resolve([]); console.error("[qq] form send failed", error);
      });
    });
  }

  answer(key: string, value: string): string[] | undefined {
    const [id, rawIndex] = value.split(":");
    const form = this.pending.get(id);
    if (!form || form.key !== key) return undefined;
    if (rawIndex === "done") {
      if (!form.multiple) return undefined;
      const result = [...form.selected].sort((a, b) => a - b).map((index) => form.options[index]);
      clearTimeout(form.timer); this.pending.delete(id); form.resolve(result); logEvent("form.answered", { id, key, answers: result }); return result;
    }
    const index = Number(rawIndex);
    if (!Number.isInteger(index) || index < 0 || index >= form.options.length) return undefined;
    if (form.multiple) {
      if (form.selected.has(index)) form.selected.delete(index); else form.selected.add(index);
      return undefined;
    }
    const result = [form.options[index]];
    clearTimeout(form.timer); this.pending.delete(id); form.resolve(result); logEvent("form.answered", { id, key, answers: result }); return result;
  }

  async answerText(msg: QqInbound): Promise<boolean> {
    const key = sessionKey(msg);
    for (const [id, form] of this.pending) {
      if (form.key !== key || form.options.length) continue;
      const answer = msg.content.trim();
      const valid = !form.validation || form.validation.type === "nonempty" ? Boolean(answer) : form.validation.type === "number" ? /^-?\d+(\.\d+)?$/.test(answer) : form.validation.type === "email" ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(answer) : form.validation.pattern ? new RegExp(form.validation.pattern).test(answer) : true;
      if (!valid) {
        await form.client.reply(msg, "格式不正确，请重新回答。", form.seq, undefined, true).then(() => { form.onSent?.(); form.seq++; }).catch(() => {});
        return true;
      }
      clearTimeout(form.timer); this.pending.delete(id); form.resolve([answer]); logEvent("form.answered", { id, key, answers: [answer] }); return true;
    }
    return false;
  }

  clear() { for (const form of this.pending.values()) { clearTimeout(form.timer); form.resolve([]); } this.pending.clear(); }

  cancelKey(key: string) {
    for (const [id, form] of this.pending) {
      if (form.key !== key) continue;
      clearTimeout(form.timer); this.pending.delete(id); form.resolve([]);
    }
  }
}
