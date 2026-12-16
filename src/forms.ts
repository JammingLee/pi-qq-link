import { randomUUID } from "node:crypto";
import type { QqClient } from "./qq-client.ts";
import type { CommandButtons } from "./interactions.ts";
import type { QqInbound } from "./security.ts";
import { sessionKey } from "./security.ts";
import { logEvent } from "./logger.ts";
import { FormStore, FormAnswerMailbox } from "./form-store.ts";

type PendingForm = {
  id: string;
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
  private readonly store?: FormStore;
  private readonly mailbox?: FormAnswerMailbox;

  constructor(store?: FormStore, mailbox?: FormAnswerMailbox) { this.store = store; this.mailbox = mailbox; this.store?.clearExpired(); }

  async ask(msg: QqInbound, client: QqClient, buttons: CommandButtons, question: string, options: string[] = [], multiple = false, seq = 1, onSent?: () => void, validation?: { type: string; pattern?: string }, timeoutSec = 120): Promise<string[]> {
    const id = randomUUID().slice(0, 8);
    const key = sessionKey(msg);
    const cleanOptions = options.map((item) => item.trim()).filter(Boolean).slice(0, 4);
    if (multiple && cleanOptions.length < 2) throw new Error("多选表单至少需要两个选项");
    if (!multiple && cleanOptions.length > 0 && cleanOptions.length < 2) throw new Error("单选表单至少需要两个选项");
    return new Promise<string[]>((resolve) => {
      logEvent("form.opened", { id, key, question, options: cleanOptions, multiple });
      const expiresAt = Date.now() + Math.max(10, Math.min(600, timeoutSec)) * 1000;
      const timer = setTimeout(() => { this.pending.delete(id); this.store?.remove(id); logEvent("form.timeout", { id, key }); resolve([]); }, Math.max(10, Math.min(600, timeoutSec)) * 1000);
      timer.unref?.();
      this.pending.set(id, { id, key, question, options: cleanOptions, multiple, selected: new Set(), resolve, timer, client, seq, onSent, validation });
      this.store?.put({ id, key, question, options: cleanOptions, multiple, validation, createdAt: Date.now(), expiresAt });
      const rows = cleanOptions.map((option, index) => [buttons.issue(key, "answer", `${id}:${index}`, option.slice(0, 10))]);
      if (multiple) rows.push([buttons.issue(key, "answer", `${id}:done`, "完成")]);
      void client.reply(msg, `**${question}**${cleanOptions.length ? `\n如果按钮无响应，请直接回复选项文字或编号${multiple ? "（多选项用逗号分隔）" : ""}。` : "\n请直接回复文字答案。"}`, seq, cleanOptions.length ? buttons.keyboard(rows) : undefined, true).then(() => onSent?.()).catch((error) => {
        clearTimeout(timer); this.pending.delete(id); this.store?.remove(id); resolve([]); console.error("[qq] form send failed", error);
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
      clearTimeout(form.timer); this.pending.delete(id); this.store?.remove(id); this.mailbox?.put({ id, key, answers: result, at: Date.now() }); form.resolve(result); logEvent("form.answered", { id, key, answers: result }); return result;
    }
    const index = Number(rawIndex);
    if (!Number.isInteger(index) || index < 0 || index >= form.options.length) return undefined;
    if (form.multiple) {
      if (form.selected.has(index)) form.selected.delete(index); else form.selected.add(index);
      return undefined;
    }
    const result = [form.options[index]];
    clearTimeout(form.timer); this.pending.delete(id); this.store?.remove(id); this.mailbox?.put({ id, key, answers: result, at: Date.now() }); form.resolve(result); logEvent("form.answered", { id, key, answers: result }); return result;
  }

  answerRaw(key: string, data: string): boolean {
    let payload = String(data || "");
    if (!payload.startsWith("qq:")) {
      try { const decoded = Buffer.from(payload, "base64url").toString("utf8"); if (decoded.startsWith("qq:")) payload = decoded; } catch { return false; }
    }
    const marker = ":answer:";
    const index = payload.indexOf(marker);
    if (index < 0) return false;
    let value = "";
    try { value = decodeURIComponent(payload.slice(index + marker.length)); } catch { return false; }
    const formId = value.split(":")[0];
    const form = this.pending.get(formId);
    if (!form || form.key !== key) return false;
    this.answer(key, value);
    return true;
  }

  async answerText(msg: QqInbound): Promise<boolean> {
    const key = sessionKey(msg);
    for (const [id, form] of this.pending) {
      if (form.key !== key) continue;
      const answer = msg.content.trim();
      let answers: string[];
      if (form.options.length) {
        const exact = form.options.findIndex((option) => option.toLowerCase() === answer.toLowerCase());
        const tokens = exact >= 0 ? [answer] : form.multiple ? answer.split(/[，,、;；\s]+/).filter(Boolean) : [answer];
        const selected: number[] = [];
        for (const token of tokens) {
          let index = form.options.findIndex((option) => option.toLowerCase() === token.toLowerCase());
          if (index < 0 && /^\d+$/.test(token)) index = Number(token) - 1;
          if (index < 0 || index >= form.options.length) {
            await form.client.reply(msg, `请回复选项文字或编号${form.multiple ? "，多选项用逗号分隔" : ""}。`, form.seq, undefined, true).then(() => { form.onSent?.(); form.seq++; }).catch(() => {});
            return true;
          }
          selected.push(index);
        }
        answers = [...new Set(selected)].sort((a, b) => a - b).map((index) => form.options[index]);
      } else {
        const valid = !form.validation || form.validation.type === "nonempty" ? Boolean(answer) : form.validation.type === "number" ? /^-?\d+(\.\d+)?$/.test(answer) : form.validation.type === "email" ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(answer) : form.validation.pattern ? new RegExp(form.validation.pattern).test(answer) : true;
        if (!valid) {
          await form.client.reply(msg, "格式不正确，请重新回答。", form.seq, undefined, true).then(() => { form.onSent?.(); form.seq++; }).catch(() => {});
          return true;
        }
        answers = [answer];
      }
      clearTimeout(form.timer); this.pending.delete(id); this.store?.remove(id); this.mailbox?.put({ id, key, answers, at: Date.now() }); form.resolve(answers); logEvent("form.answered", { id, key, answers, source: "text" }); return true;
    }
    return false;
  }

  answerRestoredText(msg: QqInbound): boolean {
    const key = sessionKey(msg);
    if ([...this.pending.values()].some((form) => form.key === key)) return false;
    const candidates = (this.store?.list() || []).filter((form) => form.key === key && form.expiresAt > Date.now());
    const answer = msg.content.trim();
    for (const form of candidates) {
      let answers: string[] = [];
      if (!form.options.length) answers = [answer];
      else {
        const tokens = form.multiple ? answer.split(/[，,、;；\s]+/).filter(Boolean) : [answer];
        const selected: number[] = [];
        for (const token of tokens) {
          let index = form.options.findIndex((option) => option.toLowerCase() === token.toLowerCase());
          if (index < 0 && /^\d+$/.test(token)) index = Number(token) - 1;
          if (index < 0 || index >= form.options.length) { selected.length = 0; break; }
          selected.push(index);
        }
        answers = [...new Set(selected)].sort((a, b) => a - b).map((index) => form.options[index]);
      }
      if (!answers.length) continue;
      this.mailbox?.put({ id: form.id, key, answers, at: Date.now() });
      this.store?.remove(form.id);
      logEvent("form.answer_restored", { id: form.id, key, answers });
      return true;
    }
    return false;
  }

  clear() { for (const form of this.pending.values()) { clearTimeout(form.timer); this.store?.remove(form.id); form.resolve([]); } this.pending.clear(); }

  cancelKey(key: string) {
    for (const [id, form] of this.pending) {
      if (form.key !== key) continue;
      clearTimeout(form.timer); this.pending.delete(id); this.store?.remove(id); form.resolve([]);
    }
  }
}
