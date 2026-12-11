import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const project = join(fileURLToPath(new URL("..", import.meta.url)));
const configDir = process.env.PI_QQ_CONFIG_DIR || join(process.env.HOME || "", ".pi", "agent", "qq");
const logs = join(configDir, "logs");
mkdirSync(logs, { recursive: true, mode: 0o700 });
const daemonFd = openSync(join(logs, "daemon.log"), "a", 0o600);
const piBin = process.env.PI_BIN || "pi";
const entry = existsSync(join(project, "dist", "daemon.js")) ? join(project, "dist", "daemon.js") : join(project, "src", "daemon.ts");
let child;
let stopping = false;
let attempts = 0;
let childStartedAt = 0;

function log(message) {
  appendFileSync(join(logs, "supervisor.log"), `[${new Date().toISOString()}] ${message}\n`, { mode: 0o600 });
}

function rotate(path) {
  try { if (statSync(path).size > 5 * 1024 * 1024) renameSync(path, `${path}.1`); } catch {}
}

function startChild() {
  rotate(join(logs, "daemon.log"));
  rotate(join(logs, "supervisor.log"));
  attempts++;
  childStartedAt = Date.now();
  log(`starting Pi QQ daemon (attempt ${attempts})`);
  const args = [
    "--mode", "rpc", "--no-extensions", "--no-prompt-templates", "--no-themes",
    "--no-context-files", "--no-builtin-tools", "-e", entry,
  ];
  const env = { ...process.env, PI_QQ_DAEMON: "1", PI_QQ_SUPERVISOR_PID: String(process.pid), PATH: process.env.PATH || "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" };
  // Do not pass another bridge's singleton marker into the Pi RPC process.
  delete env.PI_FEISHU_DAEMON;
  const windowsShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(piBin);
  const command = windowsShell ? [piBin, ...args].map((value) => `"${value.replaceAll('"', '\\"')}"`).join(" ") : piBin;
  child = spawn(command, windowsShell ? [] : args, {
    cwd: process.env.HOME || project,
    env,
    shell: windowsShell,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["pipe", daemonFd, daemonFd],
  });
  child.stdin.resume();
  child.on("error", (error) => log(`spawn error: ${error.message}`));
  child.on("exit", (code, signal) => {
    log(`Pi exited code=${code} signal=${signal || "none"}`);
    if (stopping) return;
    if (Date.now() - childStartedAt > 60_000) attempts = 0;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(attempts, 5));
    log(`restarting in ${delay}ms`);
    setTimeout(startChild, delay);
  });
}

function terminateChild(signal = "SIGTERM") {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try { process.kill(-child.pid, signal); }
  catch { child.kill(signal); }
}

function stop(signal = "SIGTERM") {
  if (stopping) return;
  stopping = true;
  log(`received ${signal}`);
  if (child && child.exitCode === null) {
    terminateChild("SIGTERM");
    const timer = setTimeout(() => terminateChild("SIGKILL"), 15_000);
    timer.unref();
    child.once("exit", () => { clearTimeout(timer); closeSync(daemonFd); process.exit(0); });
  } else { closeSync(daemonFd); process.exit(0); }
}

process.on("SIGUSR1", () => {
  log("received SIGUSR1, restarting child");
  if (child && child.exitCode === null) {
    terminateChild("SIGTERM");
  }
});
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
process.on("uncaughtException", (error) => { log(`supervisor crashed: ${error.stack || error}`); process.exit(1); });
startChild();
