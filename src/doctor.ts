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
    serviceInstalled: service.installed,
    serviceActive: service.active || Boolean(gateway),
    gatewayFresh: Boolean(freshGateway()),
    qqReady: Boolean(gateway?.qq.ready),
    persistence: persistence.every((item) => item.ok),
    disk: freeBytes > 1024 ** 3,
    recentErrors,
  };
  const failed = !checks.config || !checks.serviceInstalled || !checks.gatewayFresh || !checks.persistence || !checks.disk;
  const warning = !checks.qqReady || recentErrors > 5 || (secretAgeDays !== null && secretAgeDays > 90);
  return {
    status: failed ? "error" : warning ? "warning" : "ok",
    platform: process.platform,
    service,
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
