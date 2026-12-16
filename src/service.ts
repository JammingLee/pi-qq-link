import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type ServicePlatform = "darwin" | "linux" | "win32";
export type ServiceBackend = "launchagent" | "systemd" | "windows-startup";
export type ServiceInfo = {
  platform: ServicePlatform;
  backend: ServiceBackend;
  installed: boolean;
  active: boolean;
  unitPath: string;
};

export const SERVICE_LABEL = "ai.pi.qq";
export const SYSTEMD_UNIT = "pi-qq-link.service";
export const WINDOWS_STARTUP_NAME = "pi-qq-link.cmd";

export function servicePlatform(platform = process.platform): ServicePlatform {
  if (platform === "darwin" || platform === "linux" || platform === "win32") return platform;
  throw new Error(`Unsupported platform: ${platform}. Supported: macOS, Linux, Windows.`);
}

export function serviceBackend(platform = process.platform): ServiceBackend {
  const value = servicePlatform(platform);
  return value === "darwin" ? "launchagent" : value === "linux" ? "systemd" : "windows-startup";
}

export function systemdUnitPath(): string {
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd", "user", SYSTEMD_UNIT);
}

export function windowsStartupPath(): string {
  const appData = process.env.APPDATA || join(homedir(), "AppData", "Roaming");
  return join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", WINDOWS_STARTUP_NAME);
}

export function launchAgentPath(): string {
  return join(homedir(), "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`);
}

function command(command: string, args: string[]) {
  return spawnSync(command, args, { encoding: "utf8", windowsHide: true });
}

export function launchAgentLoaded(): boolean {
  if (process.platform !== "darwin") return false;
  const result = command("launchctl", ["print", `gui/${process.getuid?.() ?? 501}/${SERVICE_LABEL}`]);
  return result.status === 0;
}

export function systemdActive(): boolean {
  if (process.platform !== "linux") return false;
  return command("systemctl", ["--user", "is-active", "--quiet", SYSTEMD_UNIT]).status === 0;
}

export function serviceInfo(): ServiceInfo {
  const platform = servicePlatform();
  const backend = serviceBackend(platform);
  const unitPath = platform === "darwin" ? launchAgentPath() : platform === "linux" ? systemdUnitPath() : windowsStartupPath();
  const installed = existsSync(unitPath);
  const active = platform === "darwin" ? launchAgentLoaded() : platform === "linux" ? systemdActive() : false;
  return { platform, backend, installed, active, unitPath };
}

function systemdEscape(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%");
}

function systemdArgument(value: string): string {
  return `"${systemdEscape(value)}"`;
}

function systemdPath(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll(" ", "\\x20").replaceAll("%", "%%");
}

export function renderSystemdUnit(options: { node: string; supervisor: string; home: string; path: string; logDir: string }): string {
  return `[Unit]
Description=Pi QQ Link bridge
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${systemdPath(options.home)}
ExecStart=${systemdArgument(options.node)} ${systemdArgument(options.supervisor)}
Environment=${systemdArgument(`PATH=${options.path}`)}
Environment=${systemdArgument("PI_QQ_SUPERVISOR=1")}
Restart=always
RestartSec=3
TimeoutStopSec=30
StandardOutput=${systemdArgument(`append:${join(options.logDir, "systemd.log")}`)}
StandardError=${systemdArgument(`append:${join(options.logDir, "systemd.error.log")}`)}

[Install]
WantedBy=default.target
`;
}

function windowsQuote(value: string): string {
  return `"${value.replaceAll("%", "%%").replaceAll('"', '\\"')}"`;
}

export function renderWindowsStartup(options: { node: string; qqctl: string }): string {
  return `@echo off\r\nrem Start the Pi QQ Link supervisor at user login.\r\n${windowsQuote(options.node)} ${windowsQuote(options.qqctl)} start\r\n`;
}

function xmlEscape(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

function runOrThrow(commandName: string, args: string[], fallback: string): void {
  const result = command(commandName, args);
  if (result.status !== 0) throw new Error(`${fallback}: ${String(result.stderr || result.stdout || result.error || `exit ${result.status}`).trim()}`);
}

export function installService(options: { node: string; supervisor: string; qqctl: string; home: string; path: string; logDir: string }): ServiceInfo {
  const platform = servicePlatform();
  if (platform === "darwin") {
    const template = join(dirname(options.supervisor), "ai.pi.qq.plist");
    if (!existsSync(template)) throw new Error(`Missing LaunchAgent template: ${template}`);
    const xml = readFileSync(template, "utf8")
      .replaceAll("__NODE__", xmlEscape(options.node))
      .replaceAll("__SUPERVISOR__", xmlEscape(options.supervisor))
      .replaceAll("__HOME__", xmlEscape(options.home))
      .replaceAll("__PATH__", xmlEscape(options.path))
      .replaceAll("__LOG_DIR__", xmlEscape(options.logDir));
    mkdirSync(dirname(launchAgentPath()), { recursive: true, mode: 0o700 });
    writeFileSync(launchAgentPath(), xml, { mode: 0o600 });
    if (launchAgentLoaded()) runOrThrow("launchctl", ["kickstart", "-k", `gui/${process.getuid?.() ?? 501}/${SERVICE_LABEL}`], "LaunchAgent reload failed");
    else runOrThrow("launchctl", ["bootstrap", `gui/${process.getuid?.() ?? 501}`, launchAgentPath()], "LaunchAgent bootstrap failed");
  } else if (platform === "linux") {
    if (command("systemctl", ["--user", "show-environment"]).status !== 0) {
      throw new Error("systemd user manager is unavailable. Run from a login session with systemd --user, or set PI_QQ_SKIP_AUTOSTART=1 and use qqctl start.");
    }
    mkdirSync(dirname(systemdUnitPath()), { recursive: true, mode: 0o700 });
    writeFileSync(systemdUnitPath(), renderSystemdUnit(options), { mode: 0o600 });
    runOrThrow("systemctl", ["--user", "daemon-reload"], "systemd daemon-reload failed");
    runOrThrow("systemctl", ["--user", "enable", "--now", SYSTEMD_UNIT], "systemd service start failed");
  } else {
    mkdirSync(dirname(windowsStartupPath()), { recursive: true, mode: 0o700 });
    writeFileSync(windowsStartupPath(), renderWindowsStartup({ node: options.node, qqctl: options.qqctl }), { mode: 0o600 });
  }
  return serviceInfo();
}

export function uninstallService(): ServiceInfo {
  const platform = servicePlatform();
  if (platform === "darwin") {
    if (launchAgentLoaded()) runOrThrow("launchctl", ["bootout", `gui/${process.getuid?.() ?? 501}/${SERVICE_LABEL}`], "LaunchAgent unload failed");
    try { unlinkSync(launchAgentPath()); } catch {}
  } else if (platform === "linux") {
    if (existsSync(systemdUnitPath())) {
      runOrThrow("systemctl", ["--user", "disable", "--now", SYSTEMD_UNIT], "systemd service stop failed");
      try { unlinkSync(systemdUnitPath()); } catch {}
      runOrThrow("systemctl", ["--user", "daemon-reload"], "systemd daemon-reload failed");
      command("systemctl", ["--user", "reset-failed", SYSTEMD_UNIT]);
    }
  } else {
    try { unlinkSync(windowsStartupPath()); } catch {}
  }
  return serviceInfo();
}

export function startSystemdService(): void {
  runOrThrow("systemctl", ["--user", "start", SYSTEMD_UNIT], "systemd service start failed");
}

export function stopSystemdService(): void {
  runOrThrow("systemctl", ["--user", "stop", SYSTEMD_UNIT], "systemd service stop failed");
}

export function restartSystemdService(): void {
  runOrThrow("systemctl", ["--user", "restart", SYSTEMD_UNIT], "systemd service restart failed");
}
