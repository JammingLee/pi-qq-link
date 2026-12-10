import { spawn, spawnSync } from "node:child_process";
import { closeSync, openSync, existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CONFIG_DIR, loadConfig } from "./config.ts";
import { alive, freshGateway, readGateway } from "./gateway.ts";
import { runtimePath } from "./dependencies.ts";

export const PROJECT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SUPERVISOR = join(PROJECT_DIR, "daemon", "supervisor.mjs");
export const LAUNCH_AGENT = join(process.env.HOME || "", "Library", "LaunchAgents", "ai.pi.qq.plist");
export const LAUNCH_LABEL = "ai.pi.qq";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function serviceCommand(...args: string[]) {
  return spawnSync("launchctl", args, { encoding: "utf8" });
}

export function launchAgentLoaded() {
  const result = spawnSync("launchctl", ["print", `gui/${process.getuid?.() ?? 501}/${LAUNCH_LABEL}`], { encoding: "utf8" });
  return result.status === 0;
}

export async function startDaemon() {
  const current = freshGateway();
  if (current) return { status: "already-running", gateway: current };
  if (!loadConfig()) throw new Error("QQ 未配置");
  mkdirSync(join(CONFIG_DIR, "logs"), { recursive: true, mode: 0o700 });
  const fd = openSync(join(CONFIG_DIR, "logs", "supervisor.log"), "a", 0o600);
  const child = spawn(process.execPath, [SUPERVISOR], {
    cwd: process.env.HOME || PROJECT_DIR, detached: true, stdio: "ignore",
    env: { ...process.env, PI_QQ_SUPERVISOR: "1", PATH: runtimePath() },
  });
  child.unref(); closeSync(fd);
  for (let i = 0; i < 30; i++) {
    await sleep(250);
    const ready = freshGateway();
    if (ready?.owner.status === "connected") return { status: "started", gateway: ready };
  }
  const gateway = readGateway();
  throw new Error(`QQ daemon 启动超时${gateway?.qq.lastError ? `：${gateway.qq.lastError}` : "，请查看 logs/supervisor.log"}`);
}

export async function stopDaemon() {
  const gateway = freshGateway() || readGateway();
  if (!gateway) return { status: "not-running" };
  const pid = gateway.owner.supervisorPid;
  if (alive(pid)) {
    try { process.kill(pid, "SIGTERM"); } catch {}
  } else if (alive(gateway.owner.pid)) {
    try { process.kill(gateway.owner.pid, "SIGTERM"); } catch {}
  }
  for (let i = 0; i < 60; i++) {
    await sleep(250);
    if (!freshGateway()) return { status: "stopped", pid };
  }
  throw new Error("QQ daemon 停止超时");
}

export async function restartDaemon() { await stopDaemon(); return startDaemon(); }

export async function requestRestart() {
  const gateway = freshGateway() || readGateway();
  if (!gateway) return { status: "not-running" };
  const pid = gateway.owner.supervisorPid;
  if (alive(pid)) {
    try { process.kill(pid, "SIGUSR1"); } catch {}
  }
  return { status: "restarting", supervisorPid: pid };}

export function installLaunchAgent() {
  const template = join(PROJECT_DIR, "daemon", "ai.pi.qq.plist");
  if (!existsSync(template)) throw new Error("Missing LaunchAgent template");
  const config = loadConfig();
  if (!config) throw new Error("QQ 未配置");
  const xml = readFileSync(template, "utf8")
    .replaceAll("__NODE__", process.execPath)
    .replaceAll("__SUPERVISOR__", SUPERVISOR)
    .replaceAll("__HOME__", process.env.HOME || "")
    .replaceAll("__PATH__", runtimePath())
    .replaceAll("__LOG_DIR__", join(CONFIG_DIR, "logs"));
  mkdirSync(dirname(LAUNCH_AGENT), { recursive: true });
  writeFileSync(LAUNCH_AGENT, xml, { mode: 0o644 });
  chmodSync(LAUNCH_AGENT, 0o644);
  if (launchAgentLoaded()) serviceCommand("kickstart", "-k", `gui/${process.getuid?.() ?? 501}/${LAUNCH_LABEL}`);
  else {
    const loaded = serviceCommand("bootstrap", `gui/${process.getuid?.() ?? 501}`, LAUNCH_AGENT);
    if (loaded.status !== 0) throw new Error(loaded.stderr || "LaunchAgent bootstrap failed");
  }
}

export function uninstallLaunchAgent() {
  if (launchAgentLoaded()) serviceCommand("bootout", `gui/${process.getuid?.() ?? 501}/${LAUNCH_LABEL}`);
  try { unlinkSync(LAUNCH_AGENT); } catch {}
}

export async function setAutostart(enabled: boolean) {
  if (enabled) installLaunchAgent(); else uninstallLaunchAgent();
}

export async function daemonStatus() {
  const current = freshGateway();
  return {
    state: current ? (current.owner.status === "connected" ? "connected" : "starting") : "stopped",
    launchAgent: launchAgentLoaded(), gateway: current || readGateway(),
  };
}

export function daemonModuleUrl() { const entry = existsSync(join(PROJECT_DIR, "dist", "daemon.js")) ? join(PROJECT_DIR, "dist", "daemon.js") : join(PROJECT_DIR, "src", "daemon.ts"); return pathToFileURL(entry).href; }
