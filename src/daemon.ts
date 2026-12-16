import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import qqBridge from "./index.ts";
import { GatewayLease } from "./gateway.ts";
import { qqRuntime } from "./runtime.ts";

export default function daemon(pi: ExtensionAPI) {
  const lease = new GatewayLease(Number(process.env.PI_QQ_SUPERVISOR_PID || process.ppid));
  let released = false;
  const release = () => { if (!released) { released = true; lease.release(); } };
  try {
    lease.acquire();
  } catch (error) {
    console.error(`[qq] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(0);
  }
  qqBridge(pi);
  const timer = setInterval(() => {
    try {
      lease.update({
        ready: qqRuntime.state === "ready", lastError: qqRuntime.lastError || null,
        activeSessions: qqRuntime.activeSessions || 0, queuedMessages: qqRuntime.queuedMessages || 0,
      }, qqRuntime.state === "ready" ? "connected" : qqRuntime.state === "disconnected" ? "disconnected" : "starting");
    } catch (error) {
      console.error(`[qq] gateway heartbeat failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    }
  }, 2_000);
  timer.unref();
  pi.on("session_shutdown", () => { clearInterval(timer); release(); });
  process.on("exit", () => { clearInterval(timer); release(); });
}
