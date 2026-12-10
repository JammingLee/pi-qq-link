import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CONFIG_DIR, loadConfig } from "./config.ts";
import { runtimePath } from "./dependencies.ts";
import { alive, freshGateway, readGateway, type Gateway } from "./gateway.ts";
import { bridgeProcessEnv } from "./process-env.ts";
import {
  installService, restartSystemdService, serviceInfo,
  stopSystemdService, uninstallService,
  type ServiceInfo,
} from "./service.ts";

export const PROJECT_DIR = join(fileURLToPath(new URL("..", import.meta.url)));
export const SUPERVISOR = join(PROJECT_DIR, "daemon", "supervisor.mjs");
export const QQCTL = join(PROJECT_DIR, "bin", "qqctl.mjs");
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export { launchAgentLoaded } from "./service.ts";

function spawnSupervisor(): void {
  const child = spawn(process.execPath, [SUPERVISOR], {
    cwd: homedir(), detached: true, stdio: "ignore", windowsHide: true,
    env: bridgeProcessEnv({ PI_QQ_SUPERVISOR: "1", PATH: runtimePath() }),
  });
  child.on("error", () => {});
  child.unref();
}

async function waitForGateway(timeoutMs = 15_000): Promise<Gateway | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const current = freshGateway();
    if (current) return current;
    await sleep(250);
  }
  return freshGateway();
}

export async function startDaemon() {
  const current = freshGateway();
  if (current) return { status: "already-running", gateway: current };
  if (!loadConfig()) throw new Error("QQ 未配置");
  mkdirSync(join(CONFIG_DIR, "logs"), { recursive: true, mode: 0o700 });
  spawnSupervisor();
  const gateway = await waitForGateway();
  if (!gateway) throw new Error("QQ daemon 启动超时，请查看 logs/supervisor.log");
  return { status: "started", gateway };
}

function windowsKillTree(pid: number): void {
  const result = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0 && alive(pid)) throw new Error(`Windows taskkill failed: ${String(result.stderr || result.stdout || result.error).trim()}`);
}

function signalProcess(pid: number, signal: NodeJS.Signals): void {
  try {
    if (process.platform === "win32" && signal === "SIGTERM") windowsKillTree(pid);
    else process.kill(pid, signal);
  } catch {}
}

export async function stopDaemon() {
  const service = serviceInfo();
  if (service.platform === "linux" && service.active) stopSystemdService();
  const gateway = freshGateway() || readGateway();
  if (!gateway) return { status: "not-running" };
  const pid = gateway.owner.supervisorPid;
  if (!(service.platform === "linux" && service.active)) {
    if (alive(pid)) signalProcess(pid, "SIGTERM");
    else if (alive(gateway.owner.pid)) signalProcess(gateway.owner.pid, "SIGTERM");
  }
  for (let index = 0; index < 80; index++) {
    await sleep(250);
    if (!freshGateway()) return { status: "stopped", pid };
  }
  throw new Error("QQ daemon 停止超时");
}

export async function restartDaemon() {
  const service = serviceInfo();
  if (service.platform === "linux" && service.installed) {
    if (!loadConfig()) throw new Error("QQ 未配置");
    restartSystemdService();
    const gateway = await waitForGateway();
    if (!gateway) throw new Error("systemd 已请求重启，但未检测到 QQ 心跳；请查看 journalctl --user -u pi-qq-link");
    return { status: "restarted", gateway };
  }
  await stopDaemon();
  return startDaemon();
}

export async function requestRestart() {
  const gateway = freshGateway() || readGateway();
  if (!gateway) return { status: "not-running" };
  if (process.platform === "win32") {
    setTimeout(() => { void restartDaemon().catch(() => {}); }, 100);
    return { status: "restarting", supervisorPid: gateway.owner.supervisorPid };
  }
  const pid = gateway.owner.supervisorPid;
  if (alive(pid)) {
    try { process.kill(pid, "SIGUSR1"); } catch {}
  }
  return { status: "restarting", supervisorPid: pid };
}

export function installLaunchAgent() {
  if (!loadConfig()) throw new Error("QQ 未配置");
  return installService({
    node: process.execPath,
    supervisor: SUPERVISOR,
    qqctl: QQCTL,
    home: homedir(),
    path: runtimePath(),
    logDir: join(CONFIG_DIR, "logs"),
  });
}

export function uninstallLaunchAgent() { return uninstallService(); }

export async function setAutostart(enabled: boolean): Promise<ServiceInfo> {
  if (!enabled) return uninstallLaunchAgent();
  const service = installLaunchAgent();
  if (service.backend === "windows-startup" && !freshGateway()) await startDaemon();
  return serviceInfo();
}

export async function daemonStatus(): Promise<{
  state: string;
  launchAgent: boolean;
  service: ServiceInfo;
  gateway: Gateway | undefined;
}> {
  const current = freshGateway() || readGateway();
  const service = serviceInfo();
  return {
    state: current ? (current.owner.status === "connected" ? "connected" : "starting") : "stopped",
    launchAgent: service.installed,
    service,
    gateway: current,
  };
}

export function daemonModuleUrl() {
  const entry = existsSync(join(PROJECT_DIR, "dist", "daemon.js")) ? join(PROJECT_DIR, "dist", "daemon.js") : join(PROJECT_DIR, "src", "daemon.ts");
  return pathToFileURL(entry).href;
}
