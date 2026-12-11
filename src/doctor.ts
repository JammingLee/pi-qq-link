import { existsSync, readFileSync, statfsSync, statSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR, CONFIG_PATH, loadConfig } from "./config.ts";
import { freshGateway, readGateway } from "./gateway.ts";
import { readRecentEvents } from "./logger.ts";
import { dependencyReport } from "./dependencies.ts";
import { serviceInfo } from "./service.ts";

function validJson(path: string): boolean {
  if (!existsSync(path)) return true;
  try { JSON.parse(readFileSync(path, "utf8")); return true; } catch { return false; }
}

export type DoctorHealthInput = {
  config: boolean;
  gatewayFresh: boolean;
  qqReady: boolean;
  persistence: boolean;
  disk: boolean;
  recentErrors: number;
  secretAgeDays: number | null;
};

export function classifyDoctorHealth(input: DoctorHealthInput): "ok" | "warning" | "error" {
  const failed = !input.config || !input.gatewayFresh || !input.persistence || !input.disk;
  const warning = !input.qqReady || input.recentErrors > 5 || (input.secretAgeDays !== null && input.secretAgeDays > 90);
  return failed ? "error" : warning ? "warning" : "ok";
}

export function buildDoctorReport() {
  const config = loadConfig();
  const service = serviceInfo();
  const gateway = freshGateway() || readGateway();
  const persistence = ["tasks.json", "forms.json", "interactions.json", "buttons.json"].map((name) => ({ name, ok: validJson(join(CONFIG_DIR, name)) }));
  let freeBytes = 0;
  try { freeBytes = Number(statfsSync(CONFIG_DIR).bavail) * Number(statfsSync(CONFIG_DIR).bsize); } catch {}
  const recent = readRecentEvents(200).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  const recentErrors = recent.filter((item) => Date.now() - Date.parse(item.at) < 5 * 60_000 && /failed|error|timeout|rate_limited/i.test(String(item.event))).length;
  const secretAgeDays = existsSync(CONFIG_PATH) ? Math.floor((Date.now() - statSync(CONFIG_PATH).mtimeMs) / 86_400_000) : null;
  const checks = {
    config: Boolean(config),
    autostartInstalled: service.installed,
    serviceActive: service.active || Boolean(gateway),
    gatewayFresh: Boolean(freshGateway()),
    qqReady: Boolean(gateway?.qq.ready),
    persistence: persistence.every((item) => item.ok),
    disk: freeBytes > 1024 ** 3,
    recentErrors,
  };
  const status = classifyDoctorHealth({ ...checks, secretAgeDays });
  const deploymentMode = service.installed ? service.backend : checks.gatewayFresh ? "manual-supervisor" : "stopped";
  return {
    status,
    platform: process.platform,
    deploymentMode,
    service,
    checks,
    notes: service.installed ? [] : ["Autostart is not installed; runtime health is evaluated from the Supervisor and gateway heartbeat."],
    gateway: gateway ? { ready: gateway.qq.ready, state: gateway.owner.status, lastError: gateway.qq.lastError, heartbeatAt: gateway.owner.heartbeatAt } : null,
    whitelist: config ? { users: config.allowedUserOpenids.length, groups: config.allowedGroupOpenids.length } : null,
    permissions: config ? { allowedTools: config.allowedTools, denyTools: config.denyTools, dangerousConfirm: config.dangerousConfirm } : null,
    secretAgeDays,
    persistence,
    disk: { freeBytes, ok: checks.disk },
    recentErrors,
    dependencies: dependencyReport(),
  };
}
