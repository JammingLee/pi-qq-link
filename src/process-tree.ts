import { spawnSync } from "node:child_process";

function descendantPids(rootPid: number): number[] {
  if (process.platform === "win32" || !Number.isFinite(rootPid) || rootPid <= 0) return [];
  const result = spawnSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" });
  if (result.status !== 0) return [];
  const children = new Map<number, number[]>();
  for (const line of String(result.stdout || "").split("\n")) {
    const match = line.trim().match(/^(\\d+)\\s+(\\d+)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const parent = Number(match[2]);
    const list = children.get(parent) || [];
    list.push(pid);
    children.set(parent, list);
  }
  const output: number[] = [];
  const queue = [rootPid];
  const seen = new Set<number>();
  while (queue.length) {
    const parent = queue.shift()!;
    for (const child of children.get(parent) || []) {
      if (seen.has(child)) continue;
      seen.add(child);
      output.push(child);
      queue.push(child);
    }
  }
  return output;
}

function signalPid(pid: number, signal: NodeJS.Signals): void {
  if (!Number.isFinite(pid) || pid <= 0) return;
  try { process.kill(pid, signal); } catch {}
}

/** Terminate a process and all of its descendants. Safe to call repeatedly. */
export function terminateProcessTree(pid: number, signal: NodeJS.Signals = "SIGTERM"): void {
  if (process.platform === "win32") {
    const result = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    if (result.status !== 0) signalPid(pid, signal);
    return;
  }
  for (const child of descendantPids(pid).reverse()) signalPid(child, signal);
  signalPid(pid, signal);
}

/** Emergency cleanup for tool subprocesses without killing the bridge itself. */
export function terminateDescendants(rootPid: number, signal: NodeJS.Signals = "SIGKILL"): void {
  if (process.platform === "win32") return;
  for (const child of descendantPids(rootPid).reverse()) signalPid(child, signal);
}
