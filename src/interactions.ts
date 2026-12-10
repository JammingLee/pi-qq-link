import { randomBytes } from "node:crypto";

export type QqKeyboard = {
  content: { rows: { buttons: QqButton[] }[] };
};

export type QqButton = {
  id: string;
  render_data: { label: string; visited_label: string; style: number };
  action: { type: 1; permission: { type: 2; specify_role_ids: string[]; specify_user_ids: string[] }; click_limit: 1; data: string; at_bot_show_channel_list: false };
};

type Pending = { key: string; action: "model" | "thinking" | "resume" | "resume_page" | "continue" | "stop" | "new" | "status" | "answer"; value: string; expiresAt: number };

export class CommandButtons {
  private pending = new Map<string, Pending>();

  issue(key: string, action: Pending["action"], value: string, label: string): QqButton {
    const nonce = randomBytes(9).toString("base64url");
    this.pending.set(nonce, { key, action, value, expiresAt: Date.now() + 10 * 60_000 });
    for (const [id, item] of this.pending) if (item.expiresAt < Date.now()) this.pending.delete(id);
    return {
      id: `b_${nonce}`,
      render_data: { label, visited_label: "已选择", style: 1 },
      action: {
        type: 1,
        permission: { type: 2, specify_role_ids: [], specify_user_ids: [] },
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
    if (item.key !== key || item.expiresAt < Date.now() || !["model", "thinking", "resume", "resume_page", "continue", "stop", "new", "status", "answer"].includes(action)) return null;
    let value = "";
    try { value = decodeURIComponent(rawValue || ""); } catch { return null; }
    if (value !== item.value) return null;
    this.pending.delete(nonce);
    return item;
  }

  clear() { this.pending.clear(); }
}
