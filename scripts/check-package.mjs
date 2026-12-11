import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const packArgs = ["pack", "--dry-run", "--json"];
const npmExecPath = process.platform !== "win32" && process.env.npm_execpath && existsSync(process.env.npm_execpath) ? process.env.npm_execpath : "";
const result = process.platform === "win32"
  ? spawnSync("npm.cmd", packArgs, { cwd: root, encoding: "utf8", shell: true, windowsHide: true })
  : npmExecPath
    ? spawnSync(process.execPath, [npmExecPath, ...packArgs], { cwd: root, encoding: "utf8" })
    : spawnSync("npm", packArgs, { cwd: root, encoding: "utf8" });
if (result.status !== 0) {
  console.error(result.stderr || result.stdout);
  process.exit(result.status || 1);
}
let data;
try { data = JSON.parse(result.stdout); } catch { console.error("Unable to parse npm pack output"); process.exit(1); }
const files = Array.isArray(data) ? data[0]?.files || [] : data.files || [];
const paths = files.map((file) => file.path);
const forbidden = /(^|\/)(node_modules|test|tests|\.github|plans|docs|venv|tessdata|models|files|logs|backup)(\/|$)|(^|\/)(config|state|runtime|gateway|reminders|buttons|tasks|forms|form-answers|interactions|uploads)\.json$|\.tgz$|\.log$/;
const failures = paths.filter((path) => forbidden.test(path));
if (!paths.includes("config.example.json")) failures.push("missing config.example.json");
for (const required of ["package.json", "src/index.ts", "dist/index.js", "bin/pi-qq-link", "bin/qqctl.mjs", "daemon/supervisor.mjs", "README.md", "LICENSE", "CHANGELOG.md"]) {
  if (!paths.includes(required)) failures.push(`missing ${required}`);
}
if (failures.length) {
  console.error("Package content check failed:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exitCode = 1;
} else {
  console.log(`Package content check passed (${paths.length} files).`);
}
