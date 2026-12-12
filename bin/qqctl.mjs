#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { daemonStatus, disableDaemonStreaming, restartDaemon, setAutostart, startDaemon, stopDaemon } from "../dist/control.js";
import { CONFIG_DIR } from "../dist/config.js";
import { buildDoctorReport } from "../dist/doctor.js";

const [command = "status"] = process.argv.slice(2);
try {
  switch (command) {
    case "start": console.log(await startDaemon()); break;
    case "stop": console.log(await stopDaemon()); break;
    case "restart": console.log(await restartDaemon()); break;
    case "status": console.log(JSON.stringify(await daemonStatus(), null, 2)); break;
    case "version": console.log(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version); break;
    case "setup": {
      const child = spawn(process.execPath, [new URL("../scripts/install.mjs", import.meta.url).pathname, "setup"], { stdio: "inherit", env: process.env });
      child.on("exit", (code) => { process.exitCode = code || 0; });
      break;
    }
    case "install": { const service = await setAutostart(true); console.log(`${service?.backend || "service"} installed`); break; }
    case "uninstall": { await setAutostart(false); await stopDaemon(); console.log("service uninstalled"); break; }
    case "doctor": { const report = buildDoctorReport(); console.log(JSON.stringify(report, null, 2)); if (report.status === "error") process.exitCode = 1; break; }
    case "nonstream": console.log(await disableDaemonStreaming()); break; }
    case "logs": console.log(`${CONFIG_DIR}/logs`); break;
    default: console.log("Usage: qqctl start|stop|restart|status|install|uninstall|setup|version|logs|doctor|nonstream");
  }
} catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); }
