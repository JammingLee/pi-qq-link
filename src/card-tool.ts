import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { QqInbound } from "./security.ts";

function inside(base: string, target: string) {
  const rel = relative(base, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function createQQCardToolExtension(
  workspace: string,
  send: (msg: QqInbound, card: { title: string; description: string; url: string; picUrl: string }) => Promise<void>,
  uploadImage: ((path: string) => Promise<{ url: string; previewUrl: string }>) | undefined,
  msg: QqInbound,
): ExtensionFactory {
  return (pi) => {
    pi.registerTool({
      name: "qq_send_card",
      label: "发送 QQ 图文卡片",
      description: "发送标题、描述、图片和跳转链接组成的 QQ 图文卡片。适合新闻摘要、报告结果和链接分享；不适合替代普通对话。",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "标题，1-50 字" },
          description: { type: "string", description: "描述，1-200 字" },
          url: { type: "string", description: "点击卡片跳转的 HTTPS 链接" },
          imagePath: { type: "string", description: "本地图片路径，上传素材后使用临时预览图" },
          imageUrl: { type: "string", description: "公网 HTTPS 图片 URL，与 imagePath 二选一" },
        },
        required: ["title", "description", "url"],
        additionalProperties: false,
      },
      async execute(_id, params: any) {
        let picUrl = String(params.imageUrl || "").trim();
        if (params.imagePath) {
          if (!uploadImage) throw new Error("QQ 素材上传未配置");
          const raw = String(params.imagePath).trim();
          const target = isAbsolute(raw) ? resolve(raw) : resolve(workspace, raw);
          const roots = [resolve(workspace), resolve(homedir(), "Desktop"), resolve(homedir(), "Downloads")];
          if (!roots.some((root) => inside(root, target))) throw new Error("只能使用工作区、桌面或下载目录中的图片");
          const info = await stat(target);
          if (!info.isFile()) throw new Error("图片路径不是文件");
          const uploaded = await uploadImage(target);
          picUrl = uploaded.previewUrl;
        }
        if (!picUrl) throw new Error("请提供 imagePath 或 imageUrl");
        await send(msg, { title: String(params.title || ""), description: String(params.description || ""), url: String(params.url || ""), picUrl });
        return { content: [{ type: "text", text: "已发送 QQ 图文卡片。" }], details: { title: params.title, url: params.url } };
      },
    });
  };
}
