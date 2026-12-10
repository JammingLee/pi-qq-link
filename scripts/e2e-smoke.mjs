import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const configDir = process.env.PI_QQ_CONFIG_DIR || join(homedir(), ".pi", "agent", "qq");
const ci = process.argv.includes("--ci") || process.env.CI === "1";
const checks = [];
const check = (name, ok, detail = "") => checks.push({ name, ok, detail });

if (!ci) {
  for (const command of ["ffmpeg", "ffprobe", "whisper", "tesseract", "pdftoppm"]) {
    const result = spawnSync("sh", ["-c", `command -v ${command}`], { encoding: "utf8" });
    check(`binary:${command}`, result.status === 0, result.stdout.trim());
  }
  const python = join(configDir, "venv", "bin", "python");
  const modules = spawnSync(python, ["-c", "import pilk, edge_tts; print('ok')"], { encoding: "utf8" });
  check("python:pilk+edge_tts", modules.status === 0, modules.stderr.trim());
  check("tessdata:chi_sim", existsSync(join(configDir, "tessdata", "chi_sim.traineddata")) || existsSync(join(homedir(), ".local/share/tessdata/chi_sim.traineddata")));
  check("whisper:small", existsSync(join(homedir(), ".cache", "whisper", "small.pt")));

  const status = spawnSync(join(configDir, "bin", "qqctl"), ["status"], { encoding: "utf8" });
  let gateway = null;
  try { gateway = JSON.parse(status.stdout); } catch {}
  check("qq:daemon", status.status === 0 && Boolean(gateway), status.stderr.trim());
  check("qq:ready", gateway?.state === "connected" && gateway?.gateway?.qq?.ready === true, JSON.stringify(gateway || {}));
}

const test = spawnSync("npm", ["test", "--silent"], { cwd: root, encoding: "utf8" });
check("unit:tests", test.status === 0, test.status === 0 ? "all tests passed" : `${test.stdout}\n${test.stderr}`.slice(-2000));

for (const item of checks) console.log(`${item.ok ? "PASS" : "FAIL"} ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
if (checks.some((item) => !item.ok)) process.exitCode = 1;
