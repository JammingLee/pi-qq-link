import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskStateMachine } from "../src/task-state.ts";
import { FormStore } from "../src/form-store.ts";
import { QqClient } from "../src/qq-client.ts";
import type { BridgeConfig } from "../src/config.ts";

const config: BridgeConfig = {
  appId: "test", appSecret: "secret", sandbox: true, autoStart: true,
  allowedUserOpenids: ["u1"], allowedGroupOpenids: ["g1"], allowedTools: ["read"],
  workspace: tmpdir(), promptTimeoutSec: 30, watchdogSec: 120, progressNotifySec: 0, maxQueuedMessages: 5, maxReplyChunks: 3, replyFormat: "markdown", replyLayout: "auto", streamReplies: false, quickActions: false, userTools: {}, groupTools: {}, denyTools: [], dangerousConfirm: true, quoteReplies: false, verifyMarkdownImages: true, allowMentionAll: false, groupReplyMode: "mention", groupContextEnabled: false, groupContextLimit: 30, groupMemberEvents: false, groupAdminTools: false, groupPassiveReplyLimit: 5, groupAttachmentCacheEnabled: true, groupAttachmentCacheTtlSec: 86400, groupAttachmentCacheMaxMb: 512,
  scenes: { c2c: { streamReplies: false, replyLayout: "auto", progressNotifySec: 0, maxReplyChunks: 3, quickActions: false }, group: { streamReplies: false, replyLayout: "desktop", progressNotifySec: 0, maxReplyChunks: 2, quickActions: false } },
};

test("corrupt task and form caches do not block startup", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-qq-corrupt-"));
  try {
    const tasks = join(dir, "tasks.json"); writeFileSync(tasks, "{broken");
    assert.equal(new TaskStateMachine(tasks).get("s1"), undefined);
    const forms = join(dir, "forms.json"); writeFileSync(forms, "{broken");
    assert.deepEqual(new FormStore(forms).list(), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("QQ client retries a 429 response", async () => {
  let calls = 0;
  const fetcher = (async (url: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    calls++;
    return calls === 1 ? new Response("limited", { status: 429, headers: { "retry-after": "0" } }) : new Response(JSON.stringify({ id: "ok" }));
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  await client.reply({ kind: "c2c", eventId: "e", messageId: "m", authorOpenid: "u1", conversationOpenid: "u1", content: "x", timestamp: "", messageType: 0, messageSeq: "", attachments: [] }, "ok", 1);
  assert.equal(calls, 2);
});

test("QQ client opens API circuit after repeated server failures", async () => {
  let calls = 0;
  const fetcher = (async (url: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    calls++; return new Response("fail", { status: 500 });
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  const msg = { kind: "c2c" as const, eventId: "e", messageId: "m", authorOpenid: "u1", conversationOpenid: "u1", content: "x", timestamp: "", messageType: 0, messageSeq: "", attachments: [] };
  for (let index = 0; index < 5; index++) await assert.rejects(() => client.reply(msg, "x", 1));
  await assert.rejects(() => client.reply(msg, "x", 1), /circuit open/);
  assert.equal(calls, 5);
});
