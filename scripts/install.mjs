import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
const configDir = process.env.PI_QQ_CONFIG_DIR || join(homedir(), ".pi", "agent", "qq");
const configPath = join(configDir, "config.json");
const yes = process.argv.includes("--yes");

function log(message) { console.log(`[pi-qq-link] ${message}`); }
function warn(message) { console.warn(`[pi-qq-link] ${message}`); }
function fail(message) { throw new Error(message); }

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: options.capture ? "pipe" : "inherit",
    encoding: options.capture ? "utf8" : undefined,
    env: { ...process.env, ...(options.env || {}) },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = result.stderr || result.stdout || `exit ${result.status}`;
    throw new Error(`${command} ${args.join(" ")} failed: ${String(detail).trim().slice(-2000)}`);
  }
  return result;
}

function capture(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
}

function commandExists(command) {
  const result = spawnSync("sh", ["-c", `command -v ${command}`], { encoding: "utf8" });
  return result.status === 0;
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
  if (process.platform !== "darwin") fail("The one-command installer currently supports macOS only. Use the Pi package manually on other platforms.");
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 19)) fail(`Node.js 22.19+ is required; current ${process.versions.node}.`);
  for (const command of ["npm", "npx", "pi"]) if (!commandExists(command)) fail(`Required command not found: ${command}`);
}

function brewPrefix() {
  const brew = process.env.PI_QQ_BREW || (["/opt/homebrew/bin/brew", "/usr/local/bin/brew"].find(existsSync));
  if (!brew) fail("Homebrew is required. Install it from https://brew.sh then rerun this command.");
  return capture(brew, ["--prefix"]) || (existsSync("/opt/homebrew") ? "/opt/homebrew" : "/usr/local");
}

function ensureBrewPackages() {
  const brew = process.env.PI_QQ_BREW || (["/opt/homebrew/bin/brew", "/usr/local/bin/brew"].find(existsSync));
  if (!brew) fail("Homebrew is required. Install it from https://brew.sh then rerun this command.");
  for (const name of ["ffmpeg", "openai-whisper", "tesseract", "opencore-amr"]) {
    if (capture(brew, ["list", "--versions", name])) { log(`${name} already installed`); continue; }
    log(`Installing ${name} with Homebrew...`);
    run(brew, ["install", name]);
  }
  return brew;
}

function pythonForVenv(brew) {
  const prefix = brewPrefix();
  const candidates = [join(prefix, "opt", "python@3.15", "bin", "python3.15"), join(prefix, "bin", "python3")];
  return candidates.find(existsSync) || "python3";
}

function ensurePython(brew) {
  const venv = join(configDir, "venv");
  const python = join(venv, "bin", "python");
  if (!existsSync(python)) {
    log("Creating project Python environment...");
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    run(pythonForVenv(brew), ["-m", "venv", venv]);
  }
  if (!capture(python, ["-c", "import pilk, edge_tts"])) {
    log("Installing pilk and edge-tts...");
    run(python, ["-m", "pip", "install", "--upgrade", "pilk", "edge-tts"]);
  }
  return python;
}

async function ensureTessdata() {
  const dir = join(configDir, "tessdata");
  const target = join(dir, "chi_sim.traineddata");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (existsSync(target) && statSize(target) > 1_000_000) return;
  log("Downloading Chinese OCR language data...");
  const response = await fetch("https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/main/chi_sim.traineddata");
  if (!response.ok) fail(`OCR language download failed: HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 1_000_000) fail("OCR language download was incomplete");
  writeFileSync(target, buffer, { mode: 0o600 });
  chmodSync(target, 0o600);
}

function statSize(path) {
  try { return Number(spawnSync("stat", ["-f", "%z", path], { encoding: "utf8" }).stdout.trim()); } catch { return 0; }
}

function ensureWhisperModel(brew) {
  const model = join(homedir(), ".cache", "whisper", "small.pt");
  if (existsSync(model)) return;
  log("Preparing Whisper small model (first run may take several minutes)...");
  const temp = mkdtempSync(join(homedir(), ".pi-qq-link-whisper-"));
  try {
    const silence = join(temp, "silence.wav");
    run(join(brewPrefix(), "bin", "ffmpeg"), ["-y", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "1", silence]);
    run(join(brewPrefix(), "bin", "whisper"), ["--model", "small", "--language", "zh", "--task", "transcribe", "--output_format", "txt", "--output_dir", temp, "--verbose", "False", silence]);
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

function writeQQctlWrapper(installedPackage) {
  const dir = join(configDir, "bin");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const wrapper = join(dir, "qqctl");
  const qqctl = join(installedPackage, "bin", "qqctl.mjs");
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
    appId,
    appSecret,
    sandbox: !/^(false|no|off|0)$/i.test(sandboxAnswer),
    autoStart: true,
    allowedUserOpenids: parseList(users),
    allowedGroupOpenids: parseList(groups),
    allowedTools: ["read", "grep", "find", "ls"],
    workspace: join(homedir(), "pi-qq-workspace"),
    promptTimeoutSec: 300,
    progressNotifySec: 30,
    maxQueuedMessages: 5,
    maxReplyChunks: 4,
    replyFormat: "markdown",
    streamReplies: true,
    quickActions: false,
    userTools: {},
    groupTools: {},
    denyTools: [],
    dangerousConfirm: true,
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
  const brew = ensureBrewPackages();
  ensurePython(brew);
  ensureWhisperModel(brew);
  return brew;
}

async function installCommand() {
  const version = process.env.PI_QQ_PACKAGE_VERSION || packageVersion();
  const brew = ensureDependencies();
  await ensureTessdata();
  const installedPackage = installPiPackage(version);
  const qqctl = writeQQctlWrapper(installedPackage);
  await configure();
  if (process.env.PI_QQ_SKIP_START === "1") { log("Skipping LaunchAgent start (PI_QQ_SKIP_START=1)"); return; }
  log("Installing LaunchAgent and starting QQ daemon...");
  run(qqctl, ["install"]);
  run(qqctl, ["start"]);
  log("Installation complete. Use /qq status inside Pi to inspect the connection.");
}

async function setupCommand() {
  const brew = ensureDependencies();
  await ensureTessdata();
  log("Dependencies ready. Run npx --yes --package=pi-qq-link@latest pi-qq-link to configure QQ.");
  return brew;
}

async function updateCommand() {
  const version = process.env.PI_QQ_PACKAGE_VERSION || packageVersion();
  ensureDependencies();
  await ensureTessdata();
  const installedPackage = installPiPackage(version);
  const qqctl = writeQQctlWrapper(installedPackage);
  if (existsSync(configPath)) {
    log("Keeping existing configuration");
    if (process.env.PI_QQ_SKIP_START === "1") log("Skipping daemon restart (PI_QQ_SKIP_START=1)");
    else run(qqctl, ["restart"]);
  }
  else { await configure(); run(qqctl, ["install"]); run(qqctl, ["start"]); }
  log(`Updated to ${version}`);
}

function doctorCommand() {
  checkPlatform();
  const report = {
    package: pkg.version,
    configDir,
    configExists: existsSync(configPath),
    homebrew: commandExists("brew"),
    pi: commandExists("pi"),
    ffmpeg: commandExists("ffmpeg"),
    whisper: commandExists("whisper"),
    tesseract: commandExists("tesseract"),
    pythonVenv: existsSync(join(configDir, "venv", "bin", "python")),
    tessdata: existsSync(join(configDir, "tessdata", "chi_sim.traineddata")),
    whisperModel: existsSync(join(homedir(), ".cache", "whisper", "small.pt")),
  };
  console.log(JSON.stringify(report, null, 2));
  if (Object.values(report).some((value) => value === false)) process.exitCode = 1;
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
