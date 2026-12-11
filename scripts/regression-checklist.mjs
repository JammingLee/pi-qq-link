import { readFileSync } from "node:fs";

const plan = readFileSync(new URL("../docs/real-device-test-plan.md", import.meta.url), "utf8");
const required = ["iOS QQ", "Android QQ", "桌面 QQ", "基础消息", "Markdown", "互动", "媒体", "长任务", "工具清理", "控制优先级", "断网", "重启", "安全", "故障注入", "降级", "数据"];
const missing = required.filter((item) => !plan.includes(item));
if (missing.length) {
  console.error(`Regression matrix missing: ${missing.join(", ")}`);
  process.exit(1);
}
if (process.argv.includes("--json")) console.log(JSON.stringify({ version: "1.4.7+", clients: 3, scenarios: 13, status: "ready-for-manual-run" }, null, 2));
else console.log("QQ real-device regression matrix is complete. Run the checklist on iOS, Android and desktop QQ.");
