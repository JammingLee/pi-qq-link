import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
const configDir = process.env.PI_QQ_CONFIG_DIR || join(homedir(), ".pi", "agent", "qq");
const configPath = join(configDir, "config.json");
const yes = process.argv.includes("--yes");
const windows = process.platform === "win32";

function log(message) { console.log(`[pi-qq-link] ${message}`); }
function warn(message) { console.warn(`[pi-qq-link] ${message}`); }
function fail(message) { throw new Error(message); }

function windowsQuote(value) { return `"${String(value).replaceAll("%", "%%").replaceAll('"', '\\"')}"`; }

function invoke(command, args, options = {}) {
  const resolved = existsSync(command) ? command : resolveCommand(command) || command;
  const useShell = windows && /\.(cmd|bat)$/i.test(resolved);
  const result = spawnSync(useShell ? [resolved, ...args].map(windowsQuote).join(" ") : resolved, useShell ? [] : args, {
    stdio: options.capture ? "pipe" : "inherit",
    encoding: options.capture ? "utf8" : undefined,
    shell: useShell,
    windowsHide: true,
    env: { ...process.env, ...(options.env || {}) },
  });
  return result;
}

function run(command, args, options = {}) {
  const result = invoke(command, args, options);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = result.stderr || result.stdout || `exit ${result.status}`;
    throw new Error(`${command} ${args.join(" ")} failed: ${String(detail).trim().slice(-2000)}`);
  }
  return result;
}

function capture(command, args) {
  const result = invoke(command, args, { capture: true });
  return result.status === 0 ? result.stdout.trim() : "";
}

function resolveCommand(command) {
  if (existsSync(command)) return command;
  if (windows) {
    const result = spawnSync("where.exe", [command], { encoding: "utf8", windowsHide: true });
    return result.status === 0 ? result.stdout.split(/\r?\n/).find(Boolean) : "";
  }
  const result = spawnSync("/bin/sh", ["-c", `command -v ${command}`], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
}

function commandExists(command) { return Boolean(resolveCommand(command)); }

function commandWorks(command, args) {
  return invoke(command, args, { capture: true }).status === 0;
}

async function ask(question, defaultValue = "") {
  if (!process.stdin.isTTY) return defaultValue;
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  try { return (await rl.question(`${question}${defaultValue ? ` [${defaultValue}]` : ""}: `)).trim() || defaultValue; }
  finally { rl.close(); }
}

async function askSecret(question) {
  if (!process.stdin.isTTY) return process.env.QQ_BOT_APP_SECRET || "";
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const original = rl._writeToOutput?.bind(rl);
  let muted = false;
  if (original) rl._writeToOutput = (value) => { if (!muted) original(value); };
  try {
    const answerPromise = rl.question(`${question}: `);
    muted = true;
    const answer = await answerPromise;
    process.stdout.write("\n");
    return answer.trim();
  } finally { muted = false; rl.close(); }
}

function parseList(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map(String).map((item) => item.trim()).filter(Boolean);
  } catch {}
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function checkPlatform() {
  if (!["darwin", "linux", "win32"].includes(process.platform)) fail(`Unsupported platform: ${process.platform}. Supported: macOS, Linux, Windows.`);
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 19)) fail(`Node.js 22.19+ is required; current ${process.versions.node}.`);
  for (const command of ["npm", "npx", "pi"]) if (!commandExists(command)) fail(`Required command not found: ${command}`);
}

function brewPrefix() {
  const brew = process.env.PI_QQ_BREW || ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"].find(existsSync);
  if (!brew) fail("Homebrew is required. Install it from https://brew.sh then rerun this command.");
  return capture(brew, ["--prefix"]) || (existsSync("/opt/homebrew") ? "/opt/homebrew" : "/usr/local");
}

function ensureBrewPackages() {
  const brew = process.env.PI_QQ_BREW || ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"].find(existsSync);
  if (!brew) fail("Homebrew is required. Install it from https://brew.sh then rerun this command.");
  for (const name of ["ffmpeg", "openai-whisper", "tesseract", "opencore-amr"]) {
    if (capture(brew, ["list", "--versions", name])) { log(`${name} already installed`); continue; }
    log(`Installing ${name} with Homebrew...`);
    run(brew, ["install", name]);
  }
  return brew;
}

function ensureLinuxPackages() {
  const managers = [
    { command: "apt-get", install: ["install", "-y"], packages: { ffmpeg: "ffmpeg", pdftotext: "poppler-utils", tesseract: "tesseract-ocr", python3: "python3-venv" } },
    { command: "dnf", install: ["install", "-y"], packages: { ffmpeg: "ffmpeg", pdftotext: "poppler-utils", tesseract: "tesseract", python3: "python3" } },
    { command: "pacman", install: ["-S", "--needed", "--noconfirm"], packages: { ffmpeg: "ffmpeg", pdftotext: "poppler", tesseract: "tesseract", python3: "python" } },
    { command: "zypper", install: ["install", "-y"], packages: { ffmpeg: "ffmpeg", pdftotext: "poppler-tools", tesseract: "tesseract", python3: "python3" } },
  ];
  const manager = managers.find((item) => commandExists(item.command));
  if (!manager) fail("No supported Linux package manager found. Install FFmpeg, Poppler, Tesseract and Python venv manually, then rerun with PI_QQ_SKIP_SYSTEM_DEPS=1.");
  const missing = Object.entries(manager.packages).filter(([command, packageName]) => {
    if (!commandExists(command)) return true;
    if (command === "python3" && packageName !== "python" && !commandWorks("python3", ["-c", "import ensurepip"])) return true;
    return false;
  }).map(([, packageName]) => packageName);
  if (!missing.length) { log("Linux media dependencies already installed"); return; }
  log(`Installing Linux dependencies: ${missing.join(", ")}`);
  const prefix = process.getuid?.() === 0 ? [] : ["sudo"];
  run(prefix[0] || manager.command, prefix.length ? [manager.command, ...manager.install, ...missing] : [...manager.install, ...missing]);
  for (const command of ["ffmpeg", "pdftotext", "tesseract", "python3"]) {
    if (!commandExists(command)) warn(`Missing optional media command after installation: ${command}`);
  }
}

function ensureWindowsPackages() {
  if (!commandExists("winget")) {
    warn("winget not found. Install FFmpeg and Tesseract manually for media attachments; text chat can still run.");
    return;
  }
  for (const id of ["FFmpeg.FFmpeg", "UB-Mannheim.TesseractOCR"]) {
    log(`Installing Windows dependency with winget: ${id}`);
    const result = invoke("winget", ["install", "--exact", "--id", id, "--accept-source-agreements", "--accept-package-agreements"], { capture: true });
    if (result.status !== 0) warn(`winget could not install ${id}; install it manually if you need OCR/media support.`);
  }
  warn("If FFmpeg or Tesseract were just installed, open a new terminal before using media features so PATH is refreshed.");
}

function venvPython() { return join(configDir, "venv", windows ? "Scripts" : "bin", windows ? "python.exe" : "python"); }

function ensurePython() {
  const venv = join(configDir, "venv");
  const python = venvPython();
  if (!existsSync(python)) {
    log("Creating project Python environment...");
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    const candidates = process.env.PI_QQ_PYTHON ? [process.env.PI_QQ_PYTHON] : windows ? ["py", "python"] : ["python3"];
    let created = false;
    for (const candidate of candidates) {
      try {
        const args = candidate === "py" ? ["-3", "-m", "venv", venv] : ["-m", "venv", venv];
        run(candidate, args);
        created = true;
        break;
      } catch (error) { if (candidate === candidates.at(-1)) throw error; }
    }
    if (!created) fail(`Unable to create Python venv with: ${candidates.join(", ")}`);
  }
  const packages = windows || process.platform === "linux" ? ["pilk", "edge-tts", "openai-whisper"] : ["pilk", "edge-tts"];
  if (!commandWorks(python, ["-c", "import pilk, edge_tts"])) {
    log(`Installing Python packages: ${packages.join(", ")} (Whisper may download a large PyTorch build)...`);
    run(python, ["-m", "pip", "install", "--upgrade", ...packages]);
  } else if ((windows || process.platform === "linux") && !commandWorks(python, ["-c", "import whisper"])) {
    log("Installing Whisper into the project Python environment...");
    run(python, ["-m", "pip", "install", "--upgrade", "openai-whisper"]);
  }
  return python;
}

async function ensureTessdata() {
  const dir = join(configDir, "tessdata");
  const target = join(dir, "chi_sim.traineddata");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { if (statSync(target).size > 1_000_000) return; } catch {}
  log("Downloading Chinese OCR language data...");
  const response = await fetch("https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/main/chi_sim.traineddata");
  if (!response.ok) fail(`OCR language download failed: HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 1_000_000) fail("OCR language download was incomplete");
  writeFileSync(target, buffer, { mode: 0o600 });
  chmodSync(target, 0o600);
}

function ensureWhisperModel() {
  const model = join(homedir(), ".cache", "whisper", "small.pt");
  if (existsSync(model)) return;
  const venvWhisper = join(configDir, "venv", windows ? "Scripts" : "bin", windows ? "whisper.exe" : "whisper");
  const whisper = existsSync(venvWhisper) ? venvWhisper : resolveCommand("whisper");
  if (!whisper) {
    warn("Whisper is unavailable; skipping model predownload. Speech recognition will be ready after Whisper is installed.");
    return;
  }
  const ffmpeg = resolveCommand("ffmpeg");
  if (!ffmpeg) { warn("FFmpeg is unavailable; skipping Whisper model predownload."); return; }
  log("Preparing Whisper small model (first run may take several minutes)...");
  const temp = mkdtempSync(join(homedir(), ".pi-qq-link-whisper-"));
  try {
    const silence = join(temp, "silence.wav");
    run(ffmpeg, ["-y", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "1", silence]);
    run(whisper, ["--model", "small", "--language", "zh", "--task", "transcribe", "--output_format", "txt", "--output_dir", temp, "--verbose", "False", silence]);
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

function packageVersion() {
  return capture("npm", ["view", "pi-qq-link", "version"]) || pkg.version;
}

function installPiPackage(version) {
  const source = process.env.PI_QQ_PACKAGE_SOURCE || `npm:pi-qq-link@${version}`;
  log(`Installing Pi package: ${source}`);
  run("pi", ["install", source]);
  const installed = join(homedir(), ".pi", "agent", "npm", "node_modules", "pi-qq-link");
  return existsSync(installed) ? installed : packageRoot;
}

function qqctlCommand(installedPackage, action) {
  run(process.execPath, [join(installedPackage, "bin", "qqctl.mjs"), action]);
}

function writeQQctlWrapper(installedPackage) {
  const dir = join(configDir, "bin");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const qqctl = join(installedPackage, "bin", "qqctl.mjs");
  if (windows) {
    const wrapper = join(dir, "qqctl.cmd");
    writeFileSync(wrapper, `@echo off\r\n${windowsQuote(process.execPath)} ${windowsQuote(qqctl)} %*\r\n`);
    return wrapper;
  }
  const wrapper = join(dir, "qqctl");
  writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" --experimental-strip-types "${qqctl}" "$@"\n`, { mode: 0o755 });
  chmodSync(wrapper, 0o755);
  return wrapper;
}

async function configure() {
  if (existsSync(configPath)) {
    if (yes) { log("Keeping existing configuration (--yes)"); return; }
    const overwrite = (await ask("Configuration already exists. Overwrite it?", "no")).toLowerCase();
    if (overwrite !== "yes" && overwrite !== "y") { log("Keeping existing configuration"); return; }
  }
  const appId = process.env.QQ_BOT_APP_ID || await ask("QQ AppID");
  const appSecret = process.env.QQ_BOT_APP_SECRET || await askSecret("QQ AppSecret");
  if (!appId || !appSecret) fail("AppID and AppSecret are required");
  const users = process.env.QQ_ALLOWED_USER_OPENIDS ?? await ask("Allowed user OpenIDs (comma separated)", "");
  const groups = process.env.QQ_ALLOWED_GROUP_OPENIDS ?? await ask("Allowed group OpenIDs (optional)", "");
  const sandboxAnswer = process.env.QQ_SANDBOX ?? await ask("Use QQ sandbox?", "yes");
  const config = {
    appId, appSecret,
    sandbox: !/^(false|no|off|0)$/i.test(sandboxAnswer),
    autoStart: true,
    allowedUserOpenids: parseList(users),
    allowedGroupOpenids: parseList(groups),
    allowedTools: ["read", "grep", "find", "ls"],
    workspace: join(homedir(), "pi-qq-workspace"),
    promptTimeoutSec: 300,
    watchdogSec: 120,
    progressNotifySec: 60,
    maxQueuedMessages: 5,
    maxReplyChunks: 3,
    replyFormat: "markdown",
    replyLayout: "auto",
    streamReplies: false,
    quickActions: false,
    userTools: {},
    groupTools: {},
    denyTools: [],
    dangerousConfirm: true,
    quoteReplies: false,
    verifyMarkdownImages: true,
    allowMentionAll: false,
    scenes: {
      c2c: { streamReplies: false, replyLayout: "markdown", progressNotifySec: 60, maxReplyChunks: 3, quickActions: false },
      group: { streamReplies: false, replyLayout: "desktop", progressNotifySec: 60, maxReplyChunks: 2, quickActions: false },
    },
  };
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const temp = `${configPath}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, configPath);
  log(`Configuration written to ${configPath}`);
}

function ensureDependencies() {
  checkPlatform();
  if (process.env.PI_QQ_SKIP_SYSTEM_DEPS === "1") { warn("Skipping system package installation (PI_QQ_SKIP_SYSTEM_DEPS=1)"); return; }
  if (process.platform === "darwin") ensureBrewPackages();
  else if (process.platform === "linux") ensureLinuxPackages();
  else ensureWindowsPackages();
  ensurePython();
  ensureWhisperModel();
}

async function installCommand() {
  const version = process.env.PI_QQ_PACKAGE_VERSION || packageVersion();
  ensureDependencies();
  await ensureTessdata();
  const installedPackage = installPiPackage(version);
  const qqctl = writeQQctlWrapper(installedPackage);
  await configure();
  if (process.env.PI_QQ_SKIP_START === "1") { log("Skipping daemon start (PI_QQ_SKIP_START=1)"); return; }
  if (process.env.PI_QQ_SKIP_AUTOSTART === "1") {
    log("Starting QQ daemon without autostart (PI_QQ_SKIP_AUTOSTART=1)...");
    qqctlCommand(installedPackage, "start");
  } else {
    const backend = windows ? "Windows login startup" : process.platform === "linux" ? "systemd user service" : "LaunchAgent";
    log(`Installing ${backend} and starting QQ daemon...`);
    qqctlCommand(installedPackage, "install");
    qqctlCommand(installedPackage, "start");
  }
  log(`Installation complete. Management command: ${qqctl}`);
}

async function setupCommand() {
  ensureDependencies();
  await ensureTessdata();
  log("Dependencies ready. Run npx --yes --package=pi-qq-link@latest pi-qq-link to configure QQ.");
}

async function updateCommand() {
  const version = process.env.PI_QQ_PACKAGE_VERSION || packageVersion();
  ensureDependencies();
  await ensureTessdata();
  const installedPackage = installPiPackage(version);
  writeQQctlWrapper(installedPackage);
  const { disableStreaming } = await import("../dist/config.js");
  const migration = disableStreaming();
  if (migration.changed) log("Migrated legacy streaming settings to non-streaming (backups kept)");
  if (existsSync(configPath)) {
    log("Keeping existing configuration");
    if (process.env.PI_QQ_SKIP_START === "1") log("Skipping daemon restart (PI_QQ_SKIP_START=1)");
    else qqctlCommand(installedPackage, "restart");
  } else {
    await configure();
    if (process.env.PI_QQ_SKIP_AUTOSTART === "1") qqctlCommand(installedPackage, "start");
    else { qqctlCommand(installedPackage, "install"); qqctlCommand(installedPackage, "start"); }
  }
  log(`Updated to ${version}`);
}

function doctorCommand() {
  checkPlatform();
  const backend = windows ? "windows-startup" : process.platform === "linux" ? "systemd" : "launchagent";
  const servicePath = windows
    ? join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "pi-qq-link.cmd")
    : process.platform === "linux"
      ? join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd", "user", "pi-qq-link.service")
      : join(homedir(), "Library", "LaunchAgents", "ai.pi.qq.plist");
  const report = {
    platform: process.platform,
    serviceBackend: backend,
    serviceInstalled: existsSync(servicePath),
    servicePath,
    package: pkg.version,
    configDir,
    configExists: existsSync(configPath),
    pi: commandExists("pi"),
    ffmpeg: commandExists("ffmpeg"),
    whisper: commandExists("whisper") || existsSync(join(configDir, "venv", windows ? "Scripts" : "bin", windows ? "whisper.exe" : "whisper")),
    tesseract: commandExists("tesseract"),
    pdftotext: commandExists("pdftotext"),
    pythonVenv: existsSync(venvPython()),
    tessdata: existsSync(join(configDir, "tessdata", "chi_sim.traineddata")),
    whisperModel: existsSync(join(homedir(), ".cache", "whisper", "small.pt")),
  };
  console.log(JSON.stringify(report, null, 2));
  const required = [report.configExists, report.pi, report.pythonVenv];
  if (required.some((value) => !value)) process.exitCode = 1;
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const command = process.env.PI_QQ_COMMAND || (argv.includes("--update") ? "update" : argv.includes("--setup") ? "setup" : argv.includes("--doctor") ? "doctor" : argv.includes("--install") ? "install" : argv.includes("--version") ? "version" : argv.find((item) => !item.startsWith("-")) || "install");
    switch (command) {
      case "install": await installCommand(); break;
      case "update": await updateCommand(); break;
      case "setup": await setupCommand(); break;
      case "doctor": doctorCommand(); break;
      case "version": console.log(pkg.version); break;
      default: fail("Usage: pi-qq-link install|update|setup|doctor|version [--yes]");
    }
  } catch (error) {
    console.error(`[pi-qq-link] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
