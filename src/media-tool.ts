import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { stat } from "node:fs/promises";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { CONFIG_DIR } from "./config.ts";
import type { QqInbound } from "./security.ts";
import { pythonBin } from "./dependencies.ts";

function inside(base: string, target: string) {
  const rel = relative(base, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function mediaType(path: string, explicit?: string): 1 | 2 | 3 {
  if (explicit === "image" || explicit === "video" || explicit === "voice") return explicit === "image" ? 1 : explicit === "video" ? 2 : 3;
  const ext = extname(path).toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"].includes(ext)) return 1;
  if ([".mp4", ".mov", ".m4v"].includes(ext)) return 2;
  if ([".mp3", ".wav", ".ogg", ".silk", ".flac", ".m4a", ".aac", ".amr"].includes(ext)) return 3;
  throw new Error("无法识别媒体类型，请显式指定 image、video 或 voice");
}

function run(command: string, args: string[], timeout = 60_000): Promise<void> {
  return new Promise((resolveRun, reject) => {
    execFile(command, args, { timeout, maxBuffer: 2 * 1024 * 1024 }, (error) => error ? reject(error) : resolveRun());
  });
}

export function createQqMediaToolExtension(
  workspace: string,
  send: (msg: QqInbound, path: string, type: 1 | 2 | 3) => Promise<void>,
  msg: QqInbound,
): ExtensionFactory {
  return (pi) => {
    pi.registerTool({
      name: "qq_send_media",
      label: "发送 QQ 图片、视频或语音",
      description: "把本机图片、MP4 视频或语音发送到当前 QQ 会话。仅允许工作区、桌面和下载目录；最大 200 MB，超过 5 MB 自动分片上传。用户要求发图片、视频或语音时使用。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "文件绝对路径，或相对 QQ 工作区的路径" },
          type: { type: "string", enum: ["image", "video", "voice"], description: "媒体类型，省略时按扩展名识别" },
        },
        required: ["path"],
        additionalProperties: false,
      },
      async execute(_id, params: any) {
        const raw = String(params.path || "").trim();
        if (!raw) throw new Error("请提供文件路径");
        const target = isAbsolute(raw) ? resolve(raw) : resolve(workspace, raw);
        const roots = [resolve(workspace), resolve(homedir(), "Desktop"), resolve(homedir(), "Downloads")];
        if (!roots.some((root) => inside(root, target))) throw new Error("只能发送工作区、桌面或下载目录中的媒体");
        const info = await stat(target);
        if (!info.isFile()) throw new Error("路径不是文件");
        if (info.size > 200 * 1024 * 1024) throw new Error("媒体超过 200 MB 硬限制");
        const type = mediaType(target, params.type ? String(params.type) : undefined);
        await send(msg, target, type);
        return { content: [{ type: "text", text: `已发送${type === 1 ? "图片" : type === 2 ? "视频" : "语音"}：${basename(target)}（${info.size} bytes）` }], details: { path: target, type, size: info.size } };
      },
    });

    pi.registerTool({
      name: "qq_speak",
      label: "QQ 语音回复",
      description: "把文字合成为中文语音并发送到当前 QQ 会话。用户要求语音回复或播报时使用。",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "要朗读的文字，最多 1000 字" },
          voice: { type: "string", description: "Edge TTS 声音，默认 zh-CN-XiaoxiaoNeural" },
        },
        required: ["text"],
        additionalProperties: false,
      },
      async execute(_id, params: any) {
        const text = String(params.text || "").trim();
        if (!text) throw new Error("请提供要朗读的文字");
        if (text.length > 1000) throw new Error("语音文字最多 1000 字");
        const dir = mkdtempSync(join(CONFIG_DIR, "files", "tts-"));
        const file = join(dir, "speech.mp3");
        try {
          await run(pythonBin(), ["-m", "edge_tts", "--voice", String(params.voice || "zh-CN-XiaoxiaoNeural"), "--text", text, "--write-media", file, "--no-progress"], 90_000);
          await send(msg, file, 3);
          return { content: [{ type: "text", text: "已发送语音回复。" }], details: { characters: text.length } };
        } finally { rmSync(dir, { recursive: true, force: true }); }
      },
    });
  };
}
