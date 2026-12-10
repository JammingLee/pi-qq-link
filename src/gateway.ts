import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync, unlinkSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_DIR } from "./config.ts";

export const GATEWAY_PATH = join(CONFIG_DIR, "gateway.json");
const STALE_MS = 30_000;

export type Gateway = {
  version: 1;
  owner: {
    pid: number;
    supervisorPid: number;
    token: string;
    startedAt: string;
    heartbeatAt: string;
    status: "starting" | "connected" | "disconnected";
  };
  qq: { ready: boolean; activeSessions: number; queuedMessages: number; lastError: string | null };
};

export function readGateway(): Gateway | undefined {
  try {
    if (!existsSync(GATEWAY_PATH)) return undefined;
    const value = JSON.parse(readFileSync(GATEWAY_PATH, "utf8")) as Gateway;
    if (value.version !== 1 || !value.owner || !value.qq) return undefined;
    return value;
  } catch { return undefined; }
}

export function alive(pid: number) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export function freshGateway(value = readGateway()) {
  if (!value) return undefined;
  const heartbeat = Date.parse(value.owner.heartbeatAt);
  if (!alive(value.owner.pid) || !Number.isFinite(heartbeat) || Date.now() - heartbeat > STALE_MS) return undefined;
  return value;
}

export function writeGateway(value: Gateway) {
  mkdirSync(dirname(GATEWAY_PATH), { recursive: true, mode: 0o700 });
  const temp = `${GATEWAY_PATH}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, GATEWAY_PATH);
  chmodSync(GATEWAY_PATH, 0o600);
}

export class GatewayLease {
  readonly value: Gateway;
  private timer?: ReturnType<typeof setInterval>;
  constructor(supervisorPid: number) {
    this.value = {
      version: 1,
      owner: {
        pid: process.pid, supervisorPid, token: randomUUID(),
        startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString(), status: "starting",
      },
      qq: { ready: false, activeSessions: 0, queuedMessages: 0, lastError: null },
    };
  }
  acquire() {
    if (freshGateway()) throw new Error("QQ daemon is already running");
    const lock = `${GATEWAY_PATH}.lock`;
    mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
    for (let attempt = 0; attempt < 40; attempt++) {
      try { mkdirSync(lock); break; }
      catch {
        // A SIGKILL leaves the lock behind. If no live heartbeat owns the
        // gateway, the lock is orphaned and can be reclaimed immediately.
        if (!freshGateway()) { try { rmSync(lock, { recursive: true, force: true }); } catch {} }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
        if (attempt === 39) throw new Error("QQ daemon lock is busy");
      }
    }
    writeGateway(this.value);
    this.timer = setInterval(() => this.update(), 5_000);
    this.timer.unref?.();
  }
  update(patch: Partial<Gateway["qq"]> = {}, status?: Gateway["owner"]["status"]) {
    const current = readGateway();
    if (!current || current.owner.token !== this.value.owner.token) throw new Error("QQ gateway ownership lost");
    this.value.qq = { ...this.value.qq, ...patch };
    this.value.owner = { ...this.value.owner, heartbeatAt: new Date().toISOString(), status: status ?? this.value.owner.status };
    writeGateway(this.value);
  }
  release() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    const current = readGateway();
    if (current?.owner.token === this.value.owner.token) {
      try { unlinkSync(GATEWAY_PATH); } catch {}
    }
    try { rmSync(`${GATEWAY_PATH}.lock`, { recursive: true, force: true }); } catch {}
  }
}
