import { basename } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { QqInbound } from "./security.ts";
import { groupSelectionHint, groupTargetFrom, normalizeAllowedGroups, resolveGroupOpenid } from "./group-target.ts";
import { resolveAllowedLocalFile } from "./local-files.ts";
import { detectMediaType } from "./media-tool.ts";

type GroupCard = { title: string; description: string; url: string; picUrl: string };

export function createQQGroupAssetToolsExtension(
  workspace: string,
  senders: {
    file: (msg: QqInbound, path: string) => Promise<string[]>;
    media: (msg: QqInbound, path: string, type: 1 | 2 | 3) => Promise<string[]>;
    mediaUrl: (msg: QqInbound, url: string, type: 1 | 2 | 3) => Promise<string[]>;
    card: (msg: QqInbound, card: GroupCard) => Promise<string[]>;
  },
  uploadImage: ((path: string) => Promise<{ url: string; previewUrl: string }>) | undefined,
  allowedGroupOpenids: string[],
  msg: QqInbound,
): ExtensionFactory {
  const allowed = normalizeAllowedGroups(allowedGroupOpenids);
  const hint = groupSelectionHint(allowed);
  return (pi) => {
    pi.registerTool({
      name: "qq_send_group_file",
      label: "发送文件到 QQ 群",
      description: `把本机文件作为 QQ 群文件发送到白名单群，可用于私聊中发送生成的文档、压缩包或其他文件。仅允许工作区、桌面和下载目录，最大 200 MB。${hint}`,
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "文件绝对路径，或相对 QQ 工作区的路径" },
          groupOpenid: { type: "string", description: "目标群 OpenID；只有一个允许群时可省略" },
        },
        required: ["path"],
        additionalProperties: false,
      },
      async execute(_id, params: any) {
        const { target, size } = await resolveAllowedLocalFile(workspace, String(params.path || ""));
        const groupOpenid = resolveGroupOpenid(allowed, String(params.groupOpenid || "").trim(), msg.kind === "group" ? msg.conversationOpenid : undefined);
        const messageIds = await senders.file(groupTargetFrom(msg, groupOpenid), target);
        return {
          content: [{ type: "text", text: `已发送文件到 QQ 群：${basename(target)}（${size} bytes）。` }],
          details: { groupOpenid, path: target, size, messageIds },
        };
      },
    });

    pi.registerTool({
      name: "qq_send_group_media",
      label: "发送图片、视频或语音到 QQ 群",
      description: `把本机图片、MP4 视频或语音发送到白名单 QQ 群。仅允许工作区、桌面和下载目录，最大 200 MB，超过 5 MB 自动分片上传。${hint}`,
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "媒体文件绝对路径，或相对 QQ 工作区的路径" },
          type: { type: "string", enum: ["image", "video", "voice"], description: "媒体类型，省略时按扩展名识别" },
          groupOpenid: { type: "string", description: "目标群 OpenID；只有一个允许群时可省略" },
        },
        required: ["path"],
        additionalProperties: false,
      },
      async execute(_id, params: any) {
        const { target, size } = await resolveAllowedLocalFile(workspace, String(params.path || ""), "媒体");
        const type = detectMediaType(target, params.type ? String(params.type) : undefined);
        const groupOpenid = resolveGroupOpenid(allowed, String(params.groupOpenid || "").trim(), msg.kind === "group" ? msg.conversationOpenid : undefined);
        const messageIds = await senders.media(groupTargetFrom(msg, groupOpenid), target, type);
        return {
          content: [{ type: "text", text: `已发送${type === 1 ? "图片" : type === 2 ? "视频" : "语音"}到 QQ 群：${basename(target)}（${size} bytes）。` }],
          details: { groupOpenid, path: target, type, size, messageIds },
        };
      },
    });

    pi.registerTool({
      name: "qq_send_group_url_media",
      label: "发送 URL 图片、视频或语音到 QQ 群",
      description: `把公网 HTTPS 图片、MP4 视频或语音 URL 上传到 QQ 并发送到白名单群。${hint}`,
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "公网 HTTPS 媒体 URL" },
          type: { type: "string", enum: ["image", "video", "voice"], description: "媒体类型" },
          groupOpenid: { type: "string", description: "目标群 OpenID；只有一个允许群时可省略" },
        },
        required: ["url", "type"],
        additionalProperties: false,
      },
      async execute(_id, params: any) {
        const url = String(params.url || "").trim();
        if (!url) throw new Error("请提供媒体 URL");
        const type = detectMediaType(new URL(url).pathname, String(params.type || ""));
        const groupOpenid = resolveGroupOpenid(allowed, String(params.groupOpenid || "").trim(), msg.kind === "group" ? msg.conversationOpenid : undefined);
        const messageIds = await senders.mediaUrl(groupTargetFrom(msg, groupOpenid), url, type);
        return { content: [{ type: "text", text: `已发送 URL ${type === 1 ? "图片" : type === 2 ? "视频" : "语音"}到 QQ 群。` }], details: { groupOpenid, url, type, messageIds } };
      },
    });

    pi.registerTool({
      name: "qq_send_group_card",
      label: "发送图文卡片到 QQ 群",
      description: `发送标题、描述、图片和跳转链接组成的 QQ 图文卡片到白名单群，适合新闻摘要、报告结果和链接分享。${hint}`,
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "标题，1-50 字" },
          description: { type: "string", description: "描述，1-200 字" },
          url: { type: "string", description: "点击卡片跳转的 HTTPS 链接" },
          imagePath: { type: "string", description: "本地图片路径，上传素材后使用临时预览图" },
          imageUrl: { type: "string", description: "公网 HTTPS 图片 URL，与 imagePath 二选一" },
          groupOpenid: { type: "string", description: "目标群 OpenID；只有一个允许群时可省略" },
        },
        required: ["title", "description", "url"],
        additionalProperties: false,
      },
      async execute(_id, params: any) {
        let picUrl = String(params.imageUrl || "").trim();
        if (params.imagePath) {
          if (!uploadImage) throw new Error("QQ 素材上传未配置");
          const { target } = await resolveAllowedLocalFile(workspace, String(params.imagePath), "图片", 10 * 1024 * 1024);
          picUrl = (await uploadImage(target)).previewUrl;
        }
        if (!picUrl) throw new Error("请提供 imagePath 或 imageUrl");
        const groupOpenid = resolveGroupOpenid(allowed, String(params.groupOpenid || "").trim(), msg.kind === "group" ? msg.conversationOpenid : undefined);
        const card: GroupCard = {
          title: String(params.title || ""),
          description: String(params.description || ""),
          url: String(params.url || ""),
          picUrl,
        };
        const messageIds = await senders.card(groupTargetFrom(msg, groupOpenid), card);
        return {
          content: [{ type: "text", text: "已发送 QQ 图文卡片到群。" }],
          details: { groupOpenid, title: card.title, url: card.url, messageIds },
        };
      },
    });
  };
}
