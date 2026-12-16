import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderSystemdUnit, renderWindowsStartup } from "../src/service.ts";

if (process.platform === "linux") {
  const dir = mkdtempSync(join(tmpdir(), "pi-qq-systemd-"));
  try {
    const unit = join(dir, "pi-qq-link.service");
    writeFileSync(unit, renderSystemdUnit({
      node: process.execPath,
      supervisor: join(process.cwd(), "daemon", "supervisor.mjs"),
      home: process.env.HOME || tmpdir(),
      path: process.env.PATH || "",
      logDir: join(dir, "logs"),
    }));
    const result = spawnSync("systemd-analyze", ["verify", unit], { encoding: "utf8" });
    if (result.status !== 0) {
      console.error(result.stderr || result.stdout);
      process.exit(result.status || 1);
    }
    console.log("systemd unit verification passed.");
  } finally { rmSync(dir, { recursive: true, force: true }); }
} else if (process.platform === "win32") {
  const script = renderWindowsStartup({ node: process.execPath, qqctl: join(process.cwd(), "bin", "qqctl.mjs") });
  if (!script.startsWith("@echo off\r\n") || !script.includes(" start\r\n")) throw new Error("Windows startup script is invalid");
  console.log("Windows startup script verification passed.");
} else {
  console.log("Service integration verification is only required on Linux/Windows.");
}
