import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, relative, resolve } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { QqInbound } from "./security.ts";

function inside(base: string, target: string) {
  const rel = relative(base, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function createQqFileToolExtension(workspace: string, send: (msg: QqInbound, path: string) => Promise<void>, msg: QqInbound): ExtensionFactory {
  return (pi) => {
    pi.registerTool({
      name: "qq_send_file",
      label: "发送 QQ 文件",
      description: "把本机文件作为 QQ 群文件或单聊文件发送。仅允许工作区、桌面和下载目录中的文件，最大 200 MB；超过 5 MB 自动使用分片上传。用户要求把生成文件发到 QQ 时使用。",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "文件绝对路径，或相对 QQ 工作区的路径" } },
        required: ["path"],
        additionalProperties: false,
      },
      async execute(_id, params: any) {
        const raw = String(params.path || "").trim();
        if (!raw) throw new Error("请提供文件路径");
        const target = isAbsolute(raw) ? resolve(raw) : resolve(workspace, raw);
        const roots = [resolve(workspace), resolve(homedir(), "Desktop"), resolve(homedir(), "Downloads")];
        if (!roots.some((root) => inside(root, target))) throw new Error("只能发送工作区、桌面或下载目录中的文件");
        const info = await stat(target);
        if (!info.isFile()) throw new Error("路径不是文件");
        if (info.size > 200 * 1024 * 1024) throw new Error("文件超过 200 MB 硬限制");
        await send(msg, target);
        return { content: [{ type: "text", text: `已发送文件：${basename(target)}（${info.size} bytes）` }], details: { path: target, size: info.size } };
      },
    });
  };
}
