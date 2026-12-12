import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../dist/config.js";
import { QqClient } from "../dist/qq-client.js";
import { ReminderScheduler, reminderInbound } from "../dist/scheduler.js";
import { SerialOutputQueue, TaskActivityGate } from "../dist/task-state.js";

const args = process.argv.slice(2);
const live = args.includes("--live");
const yes = args.includes("--yes");
const reconnect = args.includes("--reconnect");
const userArg = args.indexOf("--user");
const groupArg = args.indexOf("--group");
const config = loadConfig();
if (!config) throw new Error("QQ 未配置");
const user = userArg >= 0 ? args[userArg + 1] : config.allowedUserOpenids[0];
if (!user) throw new Error("没有可测试的用户 OpenID");
const group = groupArg >= 0 ? args[groupArg + 1] : config.allowedGroupOpenids[0];
const baseMsg = { kind: "c2c", eventId: "", messageId: "", authorOpenid: user, conversationOpenid: user, content: "", timestamp: new Date().toISOString(), messageType: 0, messageSeq: "", attachments: [], activeOnly: true };

function pass(name) { console.log(`PASS ${name}`); }
function fail(name, error) { console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }

if (!live) {
  console.log(JSON.stringify({ mode: "dry-run", streamReplies: config.streamReplies, c2cStream: config.scenes.c2c.streamReplies, groupStream: config.scenes.group.streamReplies, user: Boolean(user), group: Boolean(group), reconnect }, null, 2));
  console.log("Add --live --yes to send real QQ messages.");
  process.exit(0);
}
if (!yes) throw new Error("Live tests send real QQ messages; re-run with --live --yes");

const client = new QqClient(config);
const dir = mkdtempSync(join(tmpdir(), "pi-qq-live-"));
try {
  if (config.streamReplies || config.scenes.c2c.streamReplies || config.scenes.group.streamReplies) throw new Error("流式尚未关闭");
  pass("nonstream configuration");

  const gate = new TaskActivityGate(() => true);
  let progressSent = false;
  const queue = new SerialOutputQueue();
  await queue.run("live-regression", async () => { if (gate.canSend) progressSent = true; });
  if (!progressSent) throw new Error("进度发送检查失败");
  progressSent = false;
  gate.cancel();
  await queue.run("live-regression", async () => { if (gate.canSend) progressSent = true; });
  if (progressSent) throw new Error("进度取消检查失败");
  pass("progress cancellation");

  await client.reply(baseMsg, "【自动回归】连接与文本发送测试", 1);
  pass("active text message");

  const file = join(dir, "pi-qq-live-test.txt");
  writeFileSync(file, "pi-qq-link live regression\n");
  await client.sendFile(baseMsg, file, 1);
  pass("file send");

  await client.reply({ ...baseMsg, activeOnly: false, messageId: "invalid-live-regression-id" }, "【自动回归】被动 ID 失效兜底测试", 1);
  pass("invalid passive context fallback");

  let reminderSent = false;
  const scheduler = new ReminderScheduler(async (reminder) => {
    await client.reply(reminderInbound(reminder), "【自动回归】定时任务测试", 1);
    reminderSent = true;
  });
  const reminder = scheduler.add({ kind: "c2c", conversationOpenid: user, authorOpenid: user, text: "live regression", at: Date.now() + 1_000, mode: "message", repeat: "none" });
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  await scheduler.runDue();
  scheduler.stop();
  if (!reminderSent) scheduler.cancel(reminder.id, baseMsg);
  if (!reminderSent) throw new Error("定时任务未发送");
  pass("scheduled reminder");

  if (group) {
    const groupMsg = { ...baseMsg, kind: "group", conversationOpenid: group };
    await client.reply(groupMsg, "【自动回归】群聊文本发送测试", 1);
    pass("group active message");
  }

  if (reconnect) {
    console.log("Reconnect test requires the regular QQ daemon to be stopped to avoid duplicate WebSocket sessions.");
    client.start();
    await waitFor(() => client.connected, 20_000);
    client.stop();
    client.start();
    await waitFor(() => client.connected, 20_000);
    client.stop();
    pass("websocket reconnect");
  }
} catch (error) {
  fail("live regression", error);
} finally {
  client.stop();
  rmSync(dir, { recursive: true, force: true });
}

async function waitFor(predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("等待超时");
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
