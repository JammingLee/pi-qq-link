import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const configDir = process.env.PI_QQ_CONFIG_DIR || join(homedir(), ".pi", "agent", "qq");
const ci = process.argv.includes("--ci") || process.env.CI === "1";
const windows = process.platform === "win32";
const checks = [];
const check = (name, ok, detail = "") => checks.push({ name, ok, detail });

function commandExists(command) {
  if (windows) return spawnSync("where.exe", [command], { encoding: "utf8", windowsHide: true }).status === 0;
  return spawnSync("/bin/sh", ["-c", `command -v ${command}`], { encoding: "utf8" }).status === 0;
}

if (!ci) {
  for (const command of ["ffmpeg", "ffprobe", "whisper", "tesseract", "pdftoppm"]) {
    check(`binary:${command}`, commandExists(command));
  }
  const python = join(configDir, "venv", windows ? "Scripts" : "bin", windows ? "python.exe" : "python");
  const modules = spawnSync(python, ["-c", "import pilk, edge_tts; print('ok')"], { encoding: "utf8", windowsHide: true });
  check("python:pilk+edge_tts", modules.status === 0, modules.stderr.trim());
  check("tessdata:chi_sim", existsSync(join(configDir, "tessdata", "chi_sim.traineddata")) || existsSync(join(homedir(), ".local/share/tessdata/chi_sim.traineddata")));
  check("whisper:small", existsSync(join(homedir(), ".cache", "whisper", "small.pt")));

  const qqctl = join(configDir, "bin", windows ? "qqctl.cmd" : "qqctl");
  const status = spawnSync(qqctl, ["status"], { encoding: "utf8", windowsHide: true, shell: windows });
  let gateway = null;
  try { gateway = JSON.parse(status.stdout); } catch {}
  check("qq:daemon", status.status === 0 && Boolean(gateway), status.stderr.trim());
  check("qq:ready", gateway?.state === "connected" && gateway?.gateway?.qq?.ready === true, JSON.stringify(gateway || {}));
}

const testFiles = readdirSync(join(root, "test")).filter((name) => name.endsWith(".test.ts")).sort().map((name) => join(root, "test", name));
const test = spawnSync(process.execPath, ["--experimental-strip-types", "--test", ...testFiles], { cwd: root, encoding: "utf8", windowsHide: true });
check("unit:tests", test.status === 0, test.status === 0 ? "all tests passed" : `${test.stdout}\n${test.stderr}`.slice(-2000));

for (const item of checks) console.log(`${item.ok ? "PASS" : "FAIL"} ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
if (checks.some((item) => !item.ok)) process.exitCode = 1;
