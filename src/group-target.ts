import type { QqInbound } from "./security.ts";

export function normalizeAllowedGroups(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

export function resolveGroupOpenid(allowedGroupOpenids: string[], requested?: string, fallback?: string): string {
  const allowed = normalizeAllowedGroups(allowedGroupOpenids);
  const groupOpenid = String(requested || "").trim();
  if (groupOpenid) {
    if (!allowed.includes(groupOpenid)) throw new Error("目标群不在 QQ 群白名单中");
    return groupOpenid;
  }
  const current = String(fallback || "").trim();
  if (current && allowed.includes(current)) return current;
  if (allowed.length === 1) return allowed[0];
  if (!allowed.length) throw new Error("当前没有配置允许主动发送的 QQ 群");
  throw new Error(`有多个允许群，请提供 groupOpenid：${allowed.join("、")}`);
}

export function groupSelectionHint(allowedGroupOpenids: string[]): string {
  const allowed = normalizeAllowedGroups(allowedGroupOpenids);
  if (!allowed.length) return "当前尚未配置允许的群。";
  return `允许的群 OpenID：${allowed.join("、")}。${allowed.length === 1 ? "只有一个允许群时省略 groupOpenid 即发送到该群。" : "有多个允许群时必须明确提供 groupOpenid。"}`;
}

export function groupTargetFrom(source: QqInbound, groupOpenid: string): QqInbound {
  return {
    kind: "group",
    eventId: source.eventId,
    messageId: "",
    authorOpenid: source.authorOpenid,
    conversationOpenid: groupOpenid,
    content: "",
    timestamp: new Date().toISOString(),
    messageType: 0,
    messageSeq: "",
    activeOnly: true,
    attachments: [],
  };
}
