import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { QqInbound } from "./security.ts";

const dailyAllMentions = new Map<string, string>();

function today() { return new Date().toISOString().slice(0, 10); }

export function createQQMentionToolExtension(
  send: (msg: QqInbound, text: string) => Promise<void>,
  allowMentionAll: boolean,
  msg: QqInbound,
): ExtensionFactory {
  return (pi) => {
    pi.registerTool({
      name: "qq_mention",
      label: "QQ 原生提醒",
      description: "在群聊中发送原生 @用户 或 @全体成员 提醒。@全体成员需要机器人是群管理员、每个群每天一次，并且所有者显式开启。",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "提醒内容" },
          userOpenid: { type: "string", description: "要提醒的群成员 OpenID" },
          all: { type: "boolean", description: "是否 @全体成员" },
        },
        required: ["text"],
        additionalProperties: false,
      },
      async execute(_id, params: any) {
        if (msg.kind !== "group") throw new Error("原生 @ 提醒仅支持群聊");
        const text = String(params.text || "").trim();
        if (!text) throw new Error("提醒内容不能为空");
        if (params.all) {
          if (!allowMentionAll) throw new Error("所有者尚未开启 @全体成员权限");
          const key = `${msg.conversationOpenid}:${today()}`;
          if (dailyAllMentions.has(key)) throw new Error("该群今天已经使用过 @全体成员");
          dailyAllMentions.set(key, msg.conversationOpenid);
          try { await send(msg, `<qqbot-at-everyone />\\n${text}`); }
          catch (error) { dailyAllMentions.delete(key); throw error; }
          return { content: [{ type: "text", text: "已发送 @全体成员 提醒。" }], details: { all: true, userOpenid: "" } };
        }
        const userOpenid = String(params.userOpenid || "").trim();
        if (!userOpenid) throw new Error("请提供 userOpenid，或设置 all=true");
        await send(msg, `<qqbot-at-user id="${userOpenid.replace(/["<>]/g, "")}" />\n${text}`);
        return { content: [{ type: "text", text: `已提醒用户：${userOpenid}` }], details: { all: false, userOpenid } };
      },
    });
  };
}
