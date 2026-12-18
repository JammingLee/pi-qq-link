import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { QqInbound } from "./security.ts";
import { groupSelectionHint, groupTargetFrom, normalizeAllowedGroups, resolveGroupOpenid } from "./group-target.ts";

export function createQQGroupSendToolExtension(
  send: (msg: QqInbound, text: string) => Promise<string[]>,
  allowedGroupOpenids: string[],
  msg: QqInbound,
): ExtensionFactory {
  const allowed = normalizeAllowedGroups(allowedGroupOpenids);
  return (pi) => {
    pi.registerTool({
      name: "qq_send_group",
      label: "发送到 QQ 群",
      description: `主动发送 Markdown 文本到白名单 QQ 群，可用于私聊中把总结、报告或通知发到群里。${groupSelectionHint(allowed)}`,
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "要发送到群里的文本内容", maxLength: 10000 },
          groupOpenid: { type: "string", description: "目标群 OpenID；只有一个允许群时可省略" },
        },
        required: ["text"],
        additionalProperties: false,
      },
      async execute(_id, params: any) {
        const text = String(params.text || "").trim();
        if (!text) throw new Error("群发内容不能为空");
        if (text.length > 10000) throw new Error("群发内容不能超过 10000 个字符");
        const groupOpenid = resolveGroupOpenid(allowed, String(params.groupOpenid || "").trim(), msg.kind === "group" ? msg.conversationOpenid : undefined);
        const target = groupTargetFrom(msg, groupOpenid);
        const messageIds = await send(target, text);
        return {
          content: [{ type: "text", text: `已发送到 QQ 群（${messageIds.length} 条消息）。` }],
          details: { groupOpenid, messageIds },
        };
      },
    });
  };
}
