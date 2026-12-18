import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";

function inside(base: string, target: string) {
  const rel = relative(base, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export async function resolveAllowedLocalFile(
  workspace: string,
  raw: string,
  label = "文件",
  maxBytes = 200 * 1024 * 1024,
): Promise<{ target: string; size: number }> {
  const value = String(raw || "").trim();
  if (!value) throw new Error(`请提供${label}路径`);
  const target = isAbsolute(value) ? resolve(value) : resolve(workspace, value);
  const roots = [resolve(workspace), resolve(homedir(), "Desktop"), resolve(homedir(), "Downloads")];
  if (!roots.some((root) => inside(root, target))) throw new Error(`只能发送工作区、桌面或下载目录中的${label}`);
  const info = await stat(target);
  if (!info.isFile()) throw new Error("路径不是文件");
  if (info.size > maxBytes) throw new Error(`${label}超过 ${Math.round(maxBytes / 1024 / 1024)} MB 硬限制`);
  return { target, size: info.size };
}
