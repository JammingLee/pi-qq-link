import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { pythonBin } from "./dependencies.ts";
import { terminateProcessTree } from "./process-tree.ts";

type Skill = { name: string; filePath: string; baseDir: string };
const BLOCKED_PROGRAMS = new Set(["rm", "sudo", "dd", "mkfs", "shutdown", "reboot", "osascript", "security", "diskutil", "csrutil"]);
const INTERPRETERS: Record<string, string> = { ".py": pythonBin(), ".js": "node", ".mjs": "node", ".sh": "/bin/bash", ".ts": "node" };

function inside(base: string, target: string) {
  const rel = relative(base, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function validateSkillProgram(skill: Skill, program: string, args: string[]): { command: string; argv: string[] } {
  if (!program || program.includes("\u0000")) throw new Error("缺少可执行程序");
  if (BLOCKED_PROGRAMS.has(program)) throw new Error(`禁止执行技能程序：${program}`);
  const scriptIndex = args.findIndex((arg) => /\.(py|js|mjs|sh|ts)$/i.test(arg));
  if (scriptIndex >= 0) {
    const script = resolve(skill.baseDir, args[scriptIndex]);
    if (!inside(skill.baseDir, script) || !existsSync(script) || !statSync(script).isFile()) throw new Error("技能脚本不在技能目录内");
    const interpreter = INTERPRETERS[script.slice(script.lastIndexOf(".")).toLowerCase()];
    const interpreterMatches = program === interpreter || program === resolve(interpreter) || (script.toLowerCase().endsWith(".py") && program === "python3");
    if (!interpreter || !interpreterMatches) throw new Error("解释器与技能脚本类型不匹配");
    const argv = [...args]; argv[scriptIndex] = script;
    if (interpreter === "node" && script.endsWith(".ts")) argv.unshift("--experimental-strip-types");
    return { command: interpreter, argv };
  }
  if (isAbsolute(program) || program.includes("/")) {
    const target = resolve(skill.baseDir, program);
    if (!inside(skill.baseDir, target) || !existsSync(target) || !statSync(target).isFile()) throw new Error("可执行文件不在技能目录内");
    return { command: target, argv: args };
  }
  let instructions = "";
  try { instructions = readFileSync(skill.filePath, "utf8"); } catch {}
  if (!new RegExp(`(^|[^a-z0-9_-])${program.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9_-]|$)`).test(instructions)) throw new Error(`技能未声明程序：${program}`);
  return { command: program, argv: args };
}

export function createSkillToolExtension(getSkills: () => Skill[]): ExtensionFactory {
  return (pi) => {
    pi.registerTool({
      name: "skill_exec",
      label: "执行技能",
      description: "运行受信全局技能声明的脚本或命令。无需 Shell；程序必须在技能目录内，或已写入该技能的 SKILL.md。用于 playwright-cli 等技能。",
      parameters: {
        type: "object",
        properties: {
          skill: { type: "string", description: "技能名称" },
          program: { type: "string", description: "程序名、解释器或技能内可执行文件路径" },
          args: { type: "array", items: { type: "string" }, description: "参数数组；脚本解释器需把脚本路径放在 args 中" },
          timeoutSec: { type: "integer", minimum: 1, maximum: 120, description: "超时秒数，默认 30" },
        },
        required: ["skill", "program", "args"],
        additionalProperties: false,
      },
      async execute(_id, params: any, signal) {
        const skills = getSkills();
        const skill = skills.find((item) => item.name === params.skill);
        if (!skill) throw new Error(`技能不存在：${params.skill}`);
        const args = Array.isArray(params.args) ? params.args.map(String) : [];
        const { command, argv } = validateSkillProgram(skill, String(params.program || ""), args);
        const timeoutSec = Math.min(120, Math.max(1, Number(params.timeoutSec) || 30));
        const result = await new Promise<{ stdout: string; stderr: string; code: number | null; timedOut: boolean }>((resolveResult, reject) => {
          const child = spawn(command, argv, { cwd: skill.baseDir, env: process.env, detached: process.platform !== "win32", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
          let stdout = ""; let stderr = ""; let timedOut = false;
          const stopChild = (signal: NodeJS.Signals = "SIGTERM") => terminateProcessTree(child.pid || 0, signal);
          const timer = setTimeout(() => { timedOut = true; stopChild("SIGTERM"); setTimeout(() => stopChild("SIGKILL"), 2000).unref(); }, timeoutSec * 1000);
          const abort = () => stopChild("SIGTERM");
          signal?.addEventListener("abort", abort, { once: true });
          child.stdout.on("data", (chunk) => { if (stdout.length < 1_000_000) stdout += chunk.toString(); });
          child.stderr.on("data", (chunk) => { if (stderr.length < 200_000) stderr += chunk.toString(); });
          child.on("error", (error) => { clearTimeout(timer); signal?.removeEventListener("abort", abort); reject(error); });
          child.on("close", (code) => { clearTimeout(timer); signal?.removeEventListener("abort", abort); resolveResult({ stdout, stderr, code, timedOut }); });
        });
        const text = [result.stdout, result.stderr].filter(Boolean).join("\n").slice(0, 50_000) || "（无输出）";
        return { content: [{ type: "text", text }], details: { skill: skill.name, program: command, exitCode: result.code, timedOut: result.timedOut } };
      },
    });
  };
}
