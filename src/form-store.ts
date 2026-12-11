import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type PersistedForm = {
  id: string;
  key: string;
  question: string;
  options: string[];
  multiple: boolean;
  validation?: { type: string; pattern?: string };
  createdAt: number;
  expiresAt: number;
};

export type FormAnswer = { id: string; key: string; answers: string[]; at: number };

export class FormAnswerMailbox {
  private answers = new Map<string, FormAnswer>();
  private readonly statePath?: string;

  constructor(statePath?: string) { this.statePath = statePath; this.load(); }

  put(answer: FormAnswer): void { this.answers.set(`${answer.key}:${answer.id}`, answer); this.save(); }
  take(key: string): FormAnswer[] {
    const result = [...this.answers.values()].filter((item) => item.key === key);
    for (const item of result) this.answers.delete(`${item.key}:${item.id}`);
    if (result.length) this.save();
    return result;
  }

  private load() {
    if (!this.statePath || !existsSync(this.statePath)) return;
    try {
      const value = JSON.parse(readFileSync(this.statePath, "utf8"));
      for (const item of Array.isArray(value?.answers) ? value.answers : []) if (item && typeof item.key === "string" && Array.isArray(item.answers)) this.answers.set(`${item.key}:${item.id}`, item);
    } catch { /* corrupt mailbox must not block startup */ }
  }

  private save() {
    if (!this.statePath) return;
    try {
      mkdirSync(dirname(this.statePath), { recursive: true, mode: 0o700 });
      const temp = `${this.statePath}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify({ version: 1, answers: [...this.answers.values()] }, null, 2) + "\n", { mode: 0o600 });
      renameSync(temp, this.statePath);
    } catch { /* mailbox persistence is best-effort */ }
  }
}

export class FormStore {
  private forms = new Map<string, PersistedForm>();
  private readonly statePath?: string;

  constructor(statePath?: string) {
    this.statePath = statePath;
    this.load();
  }

  list(): PersistedForm[] { return [...this.forms.values()]; }
  get(id: string): PersistedForm | undefined { return this.forms.get(id); }

  put(form: PersistedForm): void {
    this.forms.set(form.id, form);
    this.save();
  }

  remove(id: string): void {
    this.forms.delete(id);
    this.save();
  }

  clearExpired(now = Date.now()): void {
    for (const [id, form] of this.forms) if (form.expiresAt <= now) this.forms.delete(id);
    this.save();
  }

  private load() {
    if (!this.statePath || !existsSync(this.statePath)) return;
    try {
      const value = JSON.parse(readFileSync(this.statePath, "utf8"));
      for (const form of Array.isArray(value?.forms) ? value.forms : []) {
        if (!form || typeof form.id !== "string" || typeof form.key !== "string" || !Array.isArray(form.options) || !Number.isFinite(form.expiresAt)) continue;
        this.forms.set(form.id, form);
      }
    } catch { /* corrupt form cache must not block startup */ }
  }

  private save() {
    if (!this.statePath) return;
    try {
      mkdirSync(dirname(this.statePath), { recursive: true, mode: 0o700 });
      const temp = `${this.statePath}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify({ version: 1, forms: [...this.forms.values()] }, null, 2) + "\n", { mode: 0o600 });
      renameSync(temp, this.statePath);
    } catch { /* form persistence is best-effort */ }
  }
}
