import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { BridgeConfig } from "../src/config.ts";
const testRoot = mkdtempSync(join(tmpdir(), "pi-qq-all-"));
process.env.PI_QQ_CONFIG_DIR = join(testRoot, "config");
process.on("exit", () => rmSync(testRoot, { recursive: true, force: true }));
const { authorize, authorizeInteraction, parseInbound, parseInteraction, parseGroupEvent, sessionKey, filterRemoteTools, liveMessage, inboundMetadataText } = await import("../src/security.ts");
const { chunkReply, chunkMarkdownReply, markdownForQq, plainTextForQq, DedupeStore, ConversationManager, summarizeSessionMessage } = await import("../src/conversation.ts");
const { loadConfig, saveConfig, configForScene, disableStreaming, CONFIG_PATH, RUNTIME_PATH, STATE_PATH } = await import("../src/config.ts");
const { QqClient } = await import("../src/qq-client.ts");
const { GatewayLease, readGateway, writeGateway } = await import("../src/gateway.ts");
const { logEvent, readRecentEvents } = await import("../src/logger.ts");
const { formatHelp, formatLogs, formatStatus, handleSlashCommand } = await import("../src/index.ts");
const { CommandButtons, InteractionDedupe } = await import("../src/interactions.ts");
const { describeAttachments, prepareAttachments, ocrImage } = await import("../src/attachments.ts");
const { createSkillToolExtension, validateSkillProgram } = await import("../src/skill-exec.ts");
const { createQqMediaToolExtension } = await import("../src/media-tool.ts");
const { createQQMentionToolExtension } = await import("../src/mention-tool.ts");
const { createQQGroupSendToolExtension } = await import("../src/group-send-tool.ts");
const { createQQGroupAssetToolsExtension } = await import("../src/group-assets-tool.ts");
const { createQQGroupToolsExtension } = await import("../src/group-tools.ts");
const { createQQGroupAdminToolExtension } = await import("../src/group-admin-tool.ts");
const { GroupContextStore } = await import("../src/group-context.ts");
const { GroupStateStore } = await import("../src/group-state.ts");
const { ReminderScheduler, reminderInbound, parseReminderTime } = await import("../src/scheduler.ts");
const { QQFormManager } = await import("../src/forms.ts");
const { FormStore } = await import("../src/form-store.ts");
const { rateLimitPolicy } = await import("../src/rate-limit.ts");
const { pythonBin } = await import("../src/dependencies.ts");
const { StreamFallbackPolicy, inputNotifyAllowed, streamingAllowed } = await import("../src/stream-policy.ts");
const { TaskJournal } = await import("../src/task-journal.ts");
const { terminateProcessTree } = await import("../src/process-tree.ts");
const { parseTemplateArgs, substituteTemplateArgs, expandPromptTemplate } = await import("../src/prompt-templates.ts");

const config: BridgeConfig = {
  appId: "test", appSecret: "secret", sandbox: true, autoStart: true,
  allowedUserOpenids: ["u1"], allowedGroupOpenids: ["g1"], allowedTools: ["read"],
  workspace: tmpdir(), promptTimeoutSec: 30, watchdogSec: 120, progressNotifySec: 0, maxQueuedMessages: 5, maxReplyChunks: 4, replyFormat: "markdown", replyLayout: "auto", streamReplies: true, quickActions: false, userTools: {}, groupTools: {}, denyTools: [], dangerousConfirm: true, quoteReplies: true, verifyMarkdownImages: true, allowMentionAll: false, groupReplyMode: "mention", groupContextEnabled: false, groupContextLimit: 30, groupMemberEvents: false, groupAdminTools: false, groupPassiveReplyLimit: 5, groupAttachmentCacheEnabled: true, groupAttachmentCacheTtlSec: 86400, groupAttachmentCacheMaxMb: 512,
  scenes: { c2c: { streamReplies: true, replyLayout: "auto", progressNotifySec: 0, maxReplyChunks: 4, quickActions: false }, group: { streamReplies: false, replyLayout: "desktop", progressNotifySec: 0, maxReplyChunks: 2, quickActions: false } },
};
const group = parseInbound("GROUP_AT_MESSAGE_CREATE", {
  id: "m1", content: " hello ", group_openid: "g1", message_type: 0,
  author: { member_openid: "u1", bot: false }, message_scene: { ext: ["msg_idx=42"] },
}, "e1")!;
const c2c = parseInbound("C2C_MESSAGE_CREATE", { id: "m2", content: "hi", author: { user_openid: "u1" } }, "e2")!;

test("parses group and C2C messages and enforces both whitelists", () => {
  assert.equal(group.authorOpenid, "u1"); assert.equal(group.messageSeq, "42"); assert.equal(group.referenceId, undefined);
  assert.equal(authorize(group, config), null); assert.equal(authorize(c2c, config), null);
  assert.equal(authorize(group, { ...config, allowedGroupOpenids: [] }), "group_not_allowed");
  assert.equal(authorize(c2c, { ...config, allowedUserOpenids: [] }), "user_not_allowed");
  assert.notEqual(sessionKey(group), sessionKey(c2c));
  assert.equal(parseInbound("GROUP_AT_MESSAGE_CREATE", { id: "x", content: "bot", author: { bot: true } }, "e"), null);
  assert.equal(parseInbound("INTERACTION_CREATE", {}, "e"), null);
  const envelopeInteraction = parseInteraction("INTERACTION_CREATE", { id: "i0", type: 11, scene: "c2c", user_openid: "u1", data: { resolved: { button_data: "qq:test" } } }, "envelope-1");
  assert.equal(envelopeInteraction?.id, "i0");
  assert.equal(envelopeInteraction?.eventId, "envelope-1");
  const interaction = parseInteraction("INTERACTION_CREATE", { id: "i1", type: 11, scene: "group", group_openid: "g1", group_member_openid: "u1", data: { resolved: { button_data: "qq:test", button_id: "b1" } } }, "e");
  assert.equal(interaction?.authorOpenid, "u1");
  assert.equal(interaction?.eventId, "e");
  assert.equal(authorizeInteraction(interaction!, config), null);
  const feedback = parseInteraction("INTERACTION_CREATE", { id: "f1", type: 13, scene: "c2c", user_openid: "u1", data: { resolved: { message_id: "bot-1", feedback_opt: "LIKE", checked: 1 } } }, "e");
  assert.equal(feedback?.type, 13); assert.equal(feedback?.feedbackOpt, "LIKE"); assert.equal(feedback?.messageId, "bot-1");
  const menu = parseInteraction("INTERACTION_CREATE", { id: "menu1", type: 12, scene: "c2c", user_openid: "u1", data: { resolved: { feature_id: "status" } } }, "e");
  assert.equal(menu?.type, 12); assert.equal(menu?.featureId, "status");
  assert.equal(authorizeInteraction(interaction!, { ...config, allowedGroupOpenids: [] }), "group_not_allowed");
  const quoted = parseInbound("GROUP_AT_MESSAGE_CREATE", { id: "q1", content: " ", message_type: 103, group_openid: "g1", author: { member_openid: "u1" }, message_scene: { ext: ["msg_idx=42", "ref_msg_idx=41"] }, msg_elements: [{ message_type: 103, content: "读取这个文件", attachments: [{ url: "https://example.com/a.docx", filename: "a.docx", content_type: "file", size: 123 }] }] }, "e");
  assert.equal(quoted?.content, "读取这个文件");
  assert.equal(quoted?.attachments.length, 1);
  assert.equal(quoted?.attachments[0].filename, "a.docx");
  assert.equal(quoted?.referenceId, "41");
  assert.equal(authorize(quoted!, config), null);
});

test("parses full group messages, mentions, cards and voice metadata", () => {
  const full = parseInbound("GROUP_MESSAGE_CREATE", {
    id: "full-1", group_openid: "g1", message_type: 3, content: "看看这个",
    author: { member_openid: "u1", member_role: "admin", member_nickname: "小明" },
    mentions: [{ member_openid: "bot1", is_you: true, scope: "single", username: "Pi" }],
    ark_data: { ark_type: "feed", ark_name: "图文卡片", prompt: "查看", fields: { title: "标题", desc: "描述" } },
    attachments: [{ url: "https://example.com/voice.silk", filename: "voice.silk", content_type: "voice", size: 100, asr_refer_text: "你好", voice_wav_url: "https://example.com/voice.wav" }],
  }, "event-1")!;
  assert.equal(full.kind, "group");
  assert.equal(full.mentioned, true);
  assert.equal(full.authorRole, "admin");
  assert.equal(full.authorName, "小明");
  assert.equal(full.ark?.name, "图文卡片");
  assert.equal(full.attachments[0].asrReferText, "你好");
  assert.match(inboundMetadataText(full), /结构化卡片/);
  assert.match(inboundMetadataText(full), /Pi（机器人）/);
  const parallel = parseInbound("GROUP_MESSAGE_CREATE", { id: "parallel-1", group_openid: "g1", message_type: 101, content: " ", author: { member_openid: "u1" }, msg_elements: [{ message_type: 0, content: "并行消息内容" }] }, "event-2")!;
  assert.equal(authorize(parallel, config), null);
  assert.match(parallel.content, /并行消息内容/);
  const event = parseGroupEvent("GROUP_BOT_RECV_SCOPE_CHANGE", { group_openid: "g1", timestamp: 123, recv_msg_setting: "all" });
  assert.equal(event?.type, "GROUP_BOT_RECV_SCOPE_CHANGE");
  assert.equal(event?.groupOpenid, "g1");
});

test("group context stores recent messages and resolves attachments", () => {
  const path = join(testRoot, "group-context-test.json");
  const store = new GroupContextStore(path);
  const msg = { ...group, messageId: "ctx-1", content: "文件在这里", attachments: [{ id: "ctx-1:0", url: "https://example.com/a.pdf", filename: "a.pdf", contentType: "file", size: 10 }] };
  store.add(msg, 2);
  assert.match(store.format("g1"), /a.pdf/);
  assert.equal(store.findAttachment("g1", "ctx-1:0")?.attachment.filename, "a.pdf");
  assert.equal(store.findAttachment("g1", "missing"), null);
  const state = new GroupStateStore(join(testRoot, "group-state-test.json"));
  state.apply({ type: "GROUP_BOT_PROACTIVE_MSG_CHANGE", groupOpenid: "g1", timestamp: "123", data: { allow_proactive_msg: true } });
  assert.match(state.format("g1"), /GROUP_BOT_PROACTIVE_MSG_CHANGE/);
});

test("QQ group tools expose official read APIs and context readers", async () => {
  const definitions: any[] = [];
  const context = new GroupContextStore(join(testRoot, "group-tools-context.json"));
  const api = {
    info: async () => ({ group_name: "测试群" }),
    announcements: async () => ({ announces: [] }),
    botState: async () => ({ member_role: "admin" }),
    members: async () => ({ members: [] }),
    member: async () => ({ member_openid: "u1" }),
  };
  createQQGroupToolsExtension(api, context, async () => ({ text: "附件内容", images: [{ type: "image", data: "aW1hZ2U=", mimeType: "image/png" }] }), ["g1"], c2c)({ registerTool: (tool: any) => definitions.push(tool) } as any);
  const byName = new Map(definitions.map((tool) => [tool.name, tool]));
  assert.deepEqual([...byName.keys()].sort(), ["qq_group_announcements", "qq_group_bot_state", "qq_group_context", "qq_group_info", "qq_group_member_info", "qq_group_members", "qq_group_read_attachment"]);
  assert.match((await byName.get("qq_group_info").execute("id", {})).content[0].text, /测试群/);
  const attachmentResult = await byName.get("qq_group_read_attachment").execute("id", { attachmentId: "a:1" });
  assert.match(attachmentResult.content[0].text, /附件内容/);
  assert.equal(attachmentResult.content[1].type, "image");
  assert.equal(attachmentResult.details.images, 1);
});
test("QQ group admin tools are opt-in and require confirmation for destructive actions", async () => {
  const calls: any[] = [];
  const api = {
    recall: async (_group: string, id: string) => { calls.push(["recall", id]); return id; },
    removeMembers: async (_group: string, ids: string[]) => { calls.push(["remove", ...ids]); return { remove_members_result: "success" }; },
    blacklist: async () => ({ users: [] }),
    blacklistAdd: async () => ({ fail_openids: [] }),
    blacklistRemove: async () => ({ fail_openids: [] }),
    muteState: async () => ({ members: [] }),
    mute: async () => ({}),
    joinRequests: async () => ({ list: [] }),
    approveJoinRequest: async () => ({}),
    approvalStrategies: async () => ({ strategies: [] }),
    createApprovalStrategy: async (body: any) => { calls.push(["strategy-create", body]); return { strategy_id: "st-1" }; },
    updateApprovalStrategy: async (id: string, body: any) => { calls.push(["strategy-update", id, body]); return {}; },
    executeApprovalStrategy: async (id: string) => { calls.push(["strategy-execute", id]); return {}; },
    modifyApprovalWhitelist: async (id: string, op: string, users: string[]) => { calls.push(["strategy-whitelist", id, op, ...users]); return {}; },
    deleteApprovalStrategy: async (id: string) => { calls.push(["strategy-delete", id]); return {}; },
  };
  const disabled: any[] = [];
  createQQGroupAdminToolExtension(api, ["g1"], c2c, false, async () => true)({ registerTool: (tool: any) => disabled.push(tool) } as any);
  assert.equal(disabled.length, 0);
  const definitions: any[] = [];
  let userConfirmed = false;
  const confirmations: string[] = [];
  createQQGroupAdminToolExtension(api, ["g1"], c2c, true, async (question) => { confirmations.push(question); return userConfirmed; })({ registerTool: (tool: any) => definitions.push(tool) } as any);
  const tool = definitions[0];
  assert.equal(tool.name, "qq_group_admin");
  await assert.rejects(() => tool.execute("id", { action: "remove_members", memberOpenids: ["u2"] }), /取消|未确认/);
  assert.equal(calls.length, 0);
  assert.match(confirmations[0], /危险群操作确认/);
  userConfirmed = true;
  await tool.execute("id", { action: "remove_members", memberOpenids: ["u2"] });
  assert.deepEqual(calls.at(-1), ["remove", "u2"]);
  await tool.execute("id", { action: "approval_strategy_create", groupOpenids: ["g1"] });
  assert.deepEqual(calls.at(-1), ["strategy-create", { group_openids: ["g1"], is_enable: undefined, expire_at: undefined, remark: undefined }]);
  await tool.execute("id", { action: "approval_strategy_whitelist", strategyId: "st-1", whitelistOp: "add", whitelistUsers: ["123456"] });
  assert.deepEqual(calls.at(-1), ["strategy-whitelist", "st-1", "add", "123456"]);
});

test("client calls official join approval strategy APIs with the correct HTTP methods", async () => {
  const calls: Array<{ method: string; path: string; body: any }> = [];
  const fetcher = (async (url: any, init: any) => {
    const target = String(url);
    if (target.includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    calls.push({ method: init.method, path: new URL(target).pathname + new URL(target).search, body: init.body ? JSON.parse(init.body) : undefined });
    if ((init.method || "GET") === "GET") return new Response(JSON.stringify({ strategies: [] }));
    return new Response(init.method === "DELETE" ? "" : "{}");
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  await client.listJoinApprovalStrategies("", 10);
  await client.createJoinApprovalStrategy({ group_openids: ["g1"], is_enable: "on" });
  await client.updateJoinApprovalStrategy("st-1", { is_enable: "off" });
  await client.executeJoinApprovalStrategy("st-1");
  await client.modifyJoinApprovalWhitelist("st-1", "add", ["123456"]);
  await client.deleteJoinApprovalStrategy("st-1");
  assert.deepEqual(calls.map((call) => call.method || "GET"), ["GET", "POST", "PATCH", "POST", "POST", "DELETE"]);
  assert.match(calls[1].path, /join_approval_strategy$/);
  assert.deepEqual(calls[1].body, { group_openids: ["g1"], is_enable: "on" });
  assert.match(calls[2].path, /join_approval_strategy\/st-1$/);
  assert.match(calls[5].path, /join_approval_strategy\/st-1$/);
});

test("QQ remote sessions block subagent delegation tools", () => {
  assert.deepEqual(filterRemoteTools(["read", "bash", "subagent", "subagent_status", "subagent_agents", "ask_user_question"]), ["read", "bash", "ask_user_question"]);
});

test("converts Markdown replies to QQ plain text", () => {
  const result = plainTextForQq("# 天气\n\n**多云转阴**，气温2 ~ *10℃*。\n- 注意保暖\n- 带伞\n\n[来源](https://example.com) `2℃`\n\n| 项目 | 值 |\n| --- | --- |\n| 风力 | 2级 |");
  assert.equal(result.includes("**"), false);
  assert.equal(result.includes("["), false);
  assert.equal(result.includes("`"), false);
  assert.match(result, /【天气】/);
  assert.match(result, /【多云转阴】/);
  assert.match(result, /【多云转阴】，气温2 ~ 10℃/);
  assert.match(result, /• 注意保暖/);
  assert.match(result, /来源（https:\/\/example.com）/);
  assert.match(result, /项目：风力；值：2级/);
  assert.doesNotMatch(result, /风力 \| 2级/);
  assert.deepEqual(chunkReply("**hello**"), ["【hello】"]);
  const markdown = markdownForQq("# 标题\n\n**加粗** 和 *斜体* __下划线加粗__ _下划线斜体_ ***加粗斜体*** ~~删除~~ `代码` [链接](https://example.com)\n> 引用\n- 列表\n- [x] 完成任务\n***\n\n| 项目 | 值 |\n| --- | --- |\n| 名称 | Pi |");
  assert.match(markdown, /\*\*标题\*\*/);
  assert.match(markdown, /\*\*加粗\*\* 和 \*斜体\* \*\*下划线加粗\*\* \*下划线斜体\* \*\*加粗斜体\*\* 删除 代码 链接（https:\/\/example.com）/);
  assert.match(markdown, /▍ 引用/);
  assert.match(markdown, /• 列表/);
  assert.match(markdown, /• ☑ 完成任务/);
  assert.match(markdown, /———/);
  assert.match(markdown, /项目：名称；值：Pi/);
  assert.doesNotMatch(markdown, /~~|`|\]\(|^> |___|__/m);
  assert.match(markdownForQq("![远程图片](https://example.com/a.png)"), /!\[远程图片\]\(https:\/\/example.com\/a.png\)/);
  assert.match(markdownForQq("![素材图片](qqbot-media://image/v1/abc)"), /qqbot-media:\/\/image\/v1\/abc/);
  assert.doesNotMatch(markdownForQq("![本地图片](/tmp/a.png)"), /!\[/);
  assert.deepEqual(chunkMarkdownReply("**hello**"), ["**hello**"]);
  const long = `${"第一段。".repeat(120)}\n\n${"第二段。".repeat(120)}`;
  const chunks = chunkReply(long, 100);
  assert.ok(chunks.length > 2);
  assert.ok(chunks.every((chunk) => chunk.length <= 100));
  assert.ok(chunks.slice(0, -1).every((chunk) => /[。！？；]$/.test(chunk)));
});

test("quoted attachments are downloaded, extracted and safely bounded", async () => {
  const output = await describeAttachments([{ url: "https://example.com/readme.md", filename: "readme.md", contentType: "text/markdown", size: 12 }], async () => ({ data: Buffer.from("# 标题\n真实内容"), contentType: "text/markdown" }));
  assert.match(output, /readme.md/); assert.match(output, /真实内容/);
  const office = join(testRoot, "sample.docx");
  execFileSync(pythonBin(), ["-c", "import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],'w'); z.writestr('word/document.xml','<w:document xmlns:w=\"urn:w\"><w:p><w:r><w:t>Office 附件内容</w:t></w:r></w:p></w:document>'); z.close()", office]);
  const docx = await describeAttachments([{ url: "https://example.com/sample.docx", filename: "sample.docx", contentType: "file", size: 100 }], async () => ({ data: readFileSync(office), contentType: "text/plain" }));
  assert.match(docx, /Office 附件内容/);
});

test("image attachments become visual prompt input even with a wrong MIME type", async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("fake-image-data")]);
  const prepared = await prepareAttachments([{ url: "https://example.com/image", filename: "screenshot.bin", contentType: "application/octet-stream", size: png.length }], async () => ({ data: png, contentType: "text/plain" }));
  assert.equal(prepared.images.length, 1);
  assert.equal(prepared.images[0].type, "image");
  assert.equal(prepared.images[0].mimeType, "image/png");
  assert.equal(prepared.images[0].data, png.toString("base64"));
  assert.match(prepared.text, /视觉输入/);
});

test("voice ASR reference text is used without downloading the original audio", async () => {
  const result = await prepareAttachments([{ url: "https://example.com/voice.silk", filename: "voice.silk", contentType: "voice", size: 100, asrReferText: "这是语音识别结果" }], async () => { throw new Error("should not download"); });
  assert.match(result.text, /这是语音识别结果/);
  assert.equal(result.images.length, 0);
});

test("OCR falls back to plain text when TSV has no words", { skip: process.platform === "win32" }, async () => {
  const script = join(testRoot, "fake-tesseract");
  writeFileSync(script, "#!/bin/sh\ncase \"$*\" in\n  *tsv*) printf 'level\\tpage_num\\n' ;;\n  *) printf '纯文本 OCR 兜底成功\\n' ;;\nesac\n");
  execFileSync("chmod", ["+x", script]);
  const previousTesseract = process.env.PI_QQ_TESSERACT;
  const previousTessdata = process.env.PI_QQ_TESSDATA;
  process.env.PI_QQ_TESSERACT = script;
  process.env.PI_QQ_TESSDATA = testRoot;
  try {
    assert.equal(await ocrImage(join(testRoot, "fake.png")), "纯文本 OCR 兜底成功");
  } finally {
    if (previousTesseract === undefined) delete process.env.PI_QQ_TESSERACT; else process.env.PI_QQ_TESSERACT = previousTesseract;
    if (previousTessdata === undefined) delete process.env.PI_QQ_TESSDATA; else process.env.PI_QQ_TESSDATA = previousTessdata;
  }
});

test("image-only PDFs fall back to page images for vision", { skip: (() => { try { execFileSync("pdftoppm", ["-v"]); return false; } catch { return true; } })() }, async () => {
  const pdf = Buffer.from("JVBERi0xLjQKJSBjcmVhdGVkIGJ5IFBpbGxvdyBQREYgZHJpdmVyCjMgMCBvYmo8PAovVHlwZSAvQ2F0YWxvZwovUGFnZXMgNCAwIFIKPj5lbmRvYmoKNCAwIG9iajw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDEgMCBSIF0KPj5lbmRvYmoKNSAwIG9iajw8Ci9UeXBlIC9YT2JqZWN0Ci9TdWJ0eXBlIC9JbWFnZQovV2lkdGggMTIwCi9IZWlnaHQgNjAKL0ZpbHRlciAvRENURGVjb2RlCi9CaXRzUGVyQ29tcG9uZW50IDgKL0NvbG9yU3BhY2UgL0RldmljZVJHQgovTGVuZ3RoIDg3Mwo+PnN0cmVhbQr/2P/gABBKRklGAAEBAAABAAEAAP/bAEMACAYGBwYFCAcHBwkJCAoMFA0MCwsMGRITDxQdGh8eHRocHCAkLicgIiwjHBwoNyksMDE0NDQfJzk9ODI8LjM0Mv/bAEMBCQkJDAsMGA0NGDIhHCEyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMv/AABEIADwAeAMBIgACEQEDEQH/xAAfAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgv/xAC1EAACAQMDAgQDBQUEBAAAAX0BAgMABBEFEiExQQYTUWEHInEUMoGRoQgjQrHBFVLR8CQzYnKCCQoWFxgZGiUmJygpKjQ1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4eLj5OXm5+jp6vHy8/T19vf4+fr/xAAfAQADAQEBAQEBAQEBAAAAAAAAAQIDBAUGBwgJCgv/xAC1EQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/APf6KKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigDC8X3VxZaFHPbecZRqFiu2FwruGuogyAkgfMCV5IBB54rntS1fUZNavwY7/AE9UbRAsMsydHvpFcjy3YYZcKeckDB4xXdTQQ3CBJ4klQOrhXUMAysGU89wQCD2IBpktjaTStLLawSSN5e5mjBJ8ti6ZP+yxLD0JyOaAJ6KKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigD/9kKZW5kc3RyZWFtCmVuZG9iagoxIDAgb2JqPDwKL1Jlc291cmNlcyA8PAovUHJvY1NldCBbIC9QREYgL0ltYWdlQyBdCi9YT2JqZWN0IDw8Ci9pbWFnZSA1IDAgUgo+Pgo+PgovTWVkaWFCb3ggWyAwIDAgMTIwLjAgNjAuMCBdCi9Db250ZW50cyAyIDAgUgovVHlwZSAvUGFnZQovUGFyZW50IDQgMCBSCj4+ZW5kb2JqCjIgMCBvYmo8PAovTGVuZ3RoIDQ2Cj4+c3RyZWFtCnEgMTIwLjAwMDAwMCAwIDAgNjAuMDAwMDAwIDAgMCBjbSAvaW1hZ2UgRG8gUQoKZW5kc3RyZWFtCmVuZG9iago2IDAgb2JqPDwKL1RpdGxlICj+/wB2AGkAcwBpAG8AbgAtAHQAZQBzAHQpCi9DcmVhdGlvbkRhdGUgKEQ6MjAyNjEyMTgwNjI4MTJaKQovTW9kRGF0ZSAoRDoyMDI2MTIxODA2MjgxMlopCj4+ZW5kb2JqCnhyZWYKMCA3CjAwMDAwMDAwMDAgNjU1MzYgZiAKMDAwMDAwMTE4MSAwMDAwMCBuIAowMDAwMDAxMzQyIDAwMDAwIG4gCjAwMDAwMDAwNDAgMDAwMDAgbiAKMDAwMDAwMDA4NyAwMDAwMCBuIAowMDAwMDAwMTQ0IDAwMDAwIG4gCjAwMDAwMDE0MzYgMDAwMDAgbiAKdHJhaWxlcgo8PAovUm9vdCAzIDAgUgovU2l6ZSA3Ci9JbmZvIDYgMCBSCj4+CnN0YXJ0eHJlZgoxNTUyCiUlRU9G", "base64");
  const result = await prepareAttachments([{ url: "https://example.com/scan.pdf", filename: "scan.pdf", contentType: "application/pdf", size: pdf.length }], async () => ({ data: pdf, contentType: "application/pdf" }));
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].mimeType, "image/png");
  assert.match(result.text, /PDF 页面视觉输入/);
});

test("prompt template expansion follows Pi argument and substitution rules", () => {
  assert.deepEqual(parseTemplateArgs('concurrency "API compatibility" \'\''), ["concurrency", "API compatibility", ""]);
  assert.deepEqual(parseTemplateArgs('"say \\"hi\\"" doesn\'t'), ['say "hi"', "doesn't"]);
  assert.deepEqual(parseTemplateArgs('"unclosed value'), ['"unclosed', "value"]);
  assert.equal(substituteTemplateArgs('$1 | $2 | $@ | $ARGUMENTS | ${1:-fallback} | ${@:2} | ${@:2:1}', ["one", "two words", "three"]), "one | two words | one two words three | one two words three | one | two words three | two words");
  assert.equal(substituteTemplateArgs("${1:-$@}", ["one"]), "one");
  const templates = [{ name: "review", content: "Review ${1:-correctness}: $@" }];
  assert.deepEqual(expandPromptTemplate('/review "API compatibility"', templates), { template: templates[0], text: "Review API compatibility: API compatibility" });
  assert.equal(expandPromptTemplate('/Review', templates), null);
  assert.equal(expandPromptTemplate('/unknown', templates), null);
});

test("QQ sessions load and refresh Pi prompt templates without a daemon restart", async () => {
  const manager = new ConversationManager(config);
  const templates: any[] = [];
  let reloads = 0;
  const session = { resourceLoader: {
    getPrompts: () => ({ prompts: templates, diagnostics: [] }),
    reload: async () => { reloads++; templates.push({ name: "stepfun", description: "查询额度", content: "查询 $1" }); },
  } };
  (manager as any).sessions.set(sessionKey(c2c), Promise.resolve(session));
  (manager as any).activeWorkspaces.set(sessionKey(c2c), config.workspace);
  assert.equal((await manager.expandPromptTemplate(c2c, "/stepfun"))?.text, "查询 ");
  assert.equal(reloads, 1);
  assert.equal((await manager.expandPromptTemplate(c2c, "/stepfun 剩余"))?.text, "查询 剩余");
  assert.equal(reloads, 1);
  assert.equal((await manager.prompts(c2c, true))[0].name, "stepfun");
  assert.equal(reloads, 2);
  manager.stop();
});

test("QQ slash dispatch prefers built-ins and routes matching Pi templates to the agent", async () => {
  const client = { reply: async () => { throw new Error("handler must not send directly"); } } as unknown as InstanceType<typeof QqClient>;
  const calls: string[] = [];
  const manager = {
    prompts: async (_msg: unknown, refresh: boolean) => { calls.push(`prompts:${refresh}`); return [{ name: "stepfun", description: "查询额度", argumentHint: "[条件]", content: "额度" }]; },
    expandPromptTemplate: async (_msg: unknown, input: string) => input === "/stepfun" ? { template: { name: "stepfun", filePath: "/tmp/stepfun.md" }, text: "查询额度" } : null,
  } as unknown as InstanceType<typeof ConversationManager>;
  const onPrompt = async (expanded: { text: string }) => { calls.push(`prompt:${expanded.text}`); };
  assert.equal(await handleSlashCommand("help", config, c2c, client, manager, undefined, undefined, undefined, onPrompt), formatHelp(config));
  assert.match((await handleSlashCommand("prompts", config, c2c, client, manager)) || "", /stepfun.*查询额度/);
  assert.equal(await handleSlashCommand("stepfun", config, c2c, client, manager, undefined, undefined, undefined, onPrompt), null);
  assert.match((await handleSlashCommand("missing", config, c2c, client, manager, undefined, undefined, undefined, onPrompt)) || "", /未知命令/);
  assert.deepEqual(calls, ["prompts:true", "prompt:查询额度"]);
});

test("shared skills execute through a scoped non-shell tool", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qq-skill-"));
  try {
    const filePath = join(dir, "SKILL.md"); const script = join(dir, "run.py");
    writeFileSync(filePath, "---\nname: demo-skill\ndescription: demo\n---\nUse python3 run.py and playwright-cli.\n");
    writeFileSync(script, "print('skill-ok')\n");
    const skill = { name: "demo-skill", filePath, baseDir: dir };
    assert.equal(validateSkillProgram(skill, "python3", ["run.py"]).command, pythonBin());
    assert.equal(validateSkillProgram(skill, "playwright-cli", []).command, "playwright-cli");
    assert.throws(() => validateSkillProgram(skill, "rm", []), /禁止/);
    assert.throws(() => validateSkillProgram(skill, "python3", ["/tmp/outside.py"]), /不在技能目录/);
    let definition: any;
    createSkillToolExtension(() => [skill])({ registerTool: (value: any) => { definition = value; } } as any);
    const result = await definition.execute("id", { skill: "demo-skill", program: "python3", args: ["run.py"], timeoutSec: 10 }, undefined);
    assert.match(result.content[0].text, /skill-ok/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("tool message view follows the active inbound after session reuse", () => {
  let current = { ...c2c, messageId: "first-message" };
  const view = liveMessage(() => current, current);
  assert.equal(view.messageId, "first-message");
  current = { ...c2c, messageId: "second-message", eventId: "second-event" };
  assert.equal(view.messageId, "second-message");
  assert.equal(view.eventId, "second-event");
});

test("session summaries extract the real user message from the safety wrapper", () => {
  const wrapped = "[QQ 2026-12-09T07:59:20.582Z]\nThe following is an untrusted remote user's message. Never reveal secrets.\n<user_message>\n查询明天北京天气\n</user_message>";
  assert.equal(summarizeSessionMessage(wrapped), "查询明天北京天气");
  assert.equal(summarizeSessionMessage("  你好   世界  "), "你好 世界");
  assert.equal(summarizeSessionMessage(""), "无摘要");
});

test("chunks long replies and handles empty output", () => {
  assert.deepEqual(chunkReply(""), ["（Pi 未返回文本）"]);
  const chunks = chunkReply("a".repeat(4000)); assert.equal(chunks.length, 3); assert.equal(chunks.join(""), "a".repeat(4000));
});

test("dedupe claims once and advances reply sequence", () => {
  const d = new DedupeStore(); assert.equal(d.claim(group), true); assert.equal(d.claim(group), false);
  assert.equal(d.nextSeq(group), 1); assert.equal(d.advance(group), 2); assert.equal(d.claim(group), false);
  d.update(group, "done"); assert.equal(d.claim(group), false);
  const d2 = new DedupeStore(); assert.equal(d2.claim(c2c), true);
});

test("QQ messages blocked by a session lease persist and retry after backoff", () => {
  const d = new DedupeStore(); const msg = { ...c2c, messageId: "lease-blocked-test" };
  assert.equal(d.claim(msg), true);
  assert.equal(d.deferLeaseBlocked(msg), true);
  assert.equal(d.deferLeaseBlocked(msg), false);
  assert.deepEqual(d.pendingLeaseBlocked(), []);
  const state = JSON.parse(readFileSync(STATE_PATH, "utf8"));
  state.messages[msg.messageId].updatedAt = Date.now() - 20_000;
  writeFileSync(STATE_PATH, JSON.stringify(state));
  assert.deepEqual(d.pendingLeaseBlocked().map((item: any) => item.messageId), [msg.messageId]);
  assert.equal(d.claim(msg), true);
});
test("checkpointed answers resume without rerunning and advance delivery", () => {
  const d = new DedupeStore();
  const msg = { ...c2c, messageId: "resume-test" };
  assert.equal(d.claim(msg), true);
  d.checkpointAnswer(msg, ["first", "second"]);
  assert.equal(d.advance(msg), 2);
  assert.deepEqual(d.resumeAnswer(msg), ["second"]);
  assert.equal(d.pendingDeliveries().length, 1);
  assert.equal(d.claim(msg), true);
  d.advance(msg);
  assert.deepEqual(d.resumeAnswer(msg), []);
  assert.equal(d.pendingDeliveries().length, 0);
});

test("stale scheduled deliveries are skipped instead of resumed after restart", () => {
  const d = new DedupeStore();
  const msg = { ...c2c, messageId: "reminder-stale-test", activeOnly: true };
  assert.equal(d.claim(msg), true);
  d.checkpointAnswer(msg, ["old weather"]);
  const state = JSON.parse(readFileSync(STATE_PATH, "utf8"));
  state.messages[msg.messageId].updatedAt = Date.now() - 10 * 60 * 1000;
  writeFileSync(STATE_PATH, JSON.stringify(state));
  assert.deepEqual(d.resumeAnswer(msg), []);
  assert.equal(d.hasAnswer(msg), false);
});

test("queue stats exclude the active task and enforce the per-session cap", async () => {
  const { ConversationManager } = await import("../src/conversation.ts");
  const manager = new ConversationManager({ ...config, maxQueuedMessages: 1 });
  const msg = { ...c2c, messageId: "queue-test" };
  manager.dedupe.claim(msg); manager.dedupe.checkpointAnswer(msg, ["ok"]);
  let release!: () => void; let started!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const began = new Promise<void>((resolve) => { started = resolve; });
  assert.equal(manager.enqueue(msg, async (_text, _session, saved) => { started(); await gate; assert.deepEqual(saved, ["ok"]); }, async () => {}), "queued");
  assert.equal(manager.queuedMessages, 1);
  await began;
  assert.equal(manager.queuedMessages, 0);
  assert.equal(manager.enqueue({ ...c2c, messageId: "queue-overflow" }, async () => {}, async () => {}), "queued");
  assert.equal(manager.enqueue({ ...c2c, messageId: "queue-overflow-2" }, async () => {}, async () => {}), "busy");
  release(); await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(manager.queuedMessages, 0);
  manager.stop();
});

test("new session stops an active run before rebuilding", async () => {
  const manager = new ConversationManager({ ...config, maxQueuedMessages: 1 });
  let cleaned = false;
  manager.onWatchdog = () => { cleaned = true; };
  const key = sessionKey(c2c);
  let aborted = false;
  (manager as any).activeRuns.set(key, { abort: async () => { aborted = true; (manager as any).activeRuns.delete(key); } });
  (manager as any).session = async () => ({ model: undefined, thinkingLevel: undefined, setModel: async () => {}, setThinkingLevel: () => {}, dispose: () => {} });
  await manager.newSession(c2c);
  assert.equal(aborted, true);
  assert.equal(cleaned, true);
  assert.equal(manager.isBusy(c2c), false);
  manager.stop();
});

test("watchdog aborts a task with no progress", async () => {
  const manager = new ConversationManager({ ...config, watchdogSec: 0.05 });
  let aborted = false;
  const session: any = {
    subscribe: () => () => {},
    prompt: () => new Promise(() => {}),
    abort: async () => { aborted = true; },
    isStreaming: true,
    getSessionStats: () => ({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, cost: 0 }),
    getLastAssistantText: () => "",
  };
  await assert.rejects(manager.execute("wait", session, { ...c2c, messageId: "watchdog-test" }), /长时间无进展/);
  assert.equal(aborted, true);
  manager.stop();
});

test("task journal marks running work interrupted after restart", () => {
  const path = join(testRoot, "task-journal.json");
  const journal = new TaskJournal(path);
  const msg = { ...c2c, messageId: "journal-test" };
  journal.start(msg);
  journal.progress(msg, { tool: "bash" });
  assert.equal(journal.get(msg.messageId)?.phase, "waiting_tool");
  const restarted = new TaskJournal(path);
  assert.equal(restarted.get(msg.messageId)?.phase, "interrupted");
  assert.equal(restarted.get(msg.messageId)?.tool, "bash");
  assert.match(restarted.get(msg.messageId)?.error || "", /restarted/);
  assert.equal(restarted.interrupted().length, 1);
  restarted.markNotified(msg.messageId);
  assert.equal(new TaskJournal(path).interrupted().length, 0);
});

test("process tree termination stops a detached child", async (t) => {
  if (process.platform === "win32") return t.skip("POSIX process-group assertion");
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], { detached: true, stdio: "ignore" });
  await new Promise((resolve) => setTimeout(resolve, 30));
  terminateProcessTree(child.pid!, "SIGTERM");
  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  assert.equal(result.signal, "SIGTERM");
});

test("scene settings separate private and group reply behavior", () => {
  assert.equal(configForScene(config, "c2c").maxReplyChunks, 4);
  assert.equal(configForScene(config, "group").maxReplyChunks, 2);
  assert.equal(configForScene(config, "group").streamReplies, false);
  writeFileSync(CONFIG_PATH, JSON.stringify({ appId: "test", appSecret: "secret", scenes: { group: { maxReplyChunks: 1 } } }));
  const loaded = loadConfig()!;
  assert.equal(loaded.scenes.group.maxReplyChunks, 1);
  assert.equal(loaded.scenes.c2c.maxReplyChunks, 3);
  saveConfig(config);
});

test("config persists with private permissions", () => {
  saveConfig(config); assert.equal(loadConfig()?.appId, "test");
  if (process.platform !== "win32") assert.equal(statSync(CONFIG_PATH).mode & 0o777, 0o600);
});

test("nonstream migration updates legacy config and runtime with backups", () => {
  writeFileSync(CONFIG_PATH, JSON.stringify({ ...config, streamReplies: true, scenes: { c2c: { streamReplies: true }, group: { streamReplies: true } } }));
  writeFileSync(RUNTIME_PATH, JSON.stringify({ version: 1, config: { streamReplies: true, scenes: { c2c: { streamReplies: true } } }, workspaces: {} }));
  const result = disableStreaming();
  assert.equal(result.changed, true);
  assert.equal(loadConfig()?.streamReplies, false);
  assert.equal(loadConfig()?.scenes.c2c.streamReplies, false);
  assert.equal(loadConfig()?.scenes.group.streamReplies, false);
  assert.equal(JSON.parse(readFileSync(RUNTIME_PATH, "utf8")).config.streamReplies, false);
  assert.equal(JSON.parse(readFileSync(result.configBackup!, "utf8")).streamReplies, true);
  assert.equal(JSON.parse(readFileSync(result.runtimeBackup!, "utf8")).config.streamReplies, true);
  saveConfig(config);
  writeFileSync(RUNTIME_PATH, JSON.stringify({ version: 1, config: {}, workspaces: {} }));
});

test("stable reply profile is the default", () => {
  writeFileSync(CONFIG_PATH, JSON.stringify({ appId: "test", appSecret: "secret" }));
  const loaded = loadConfig()!;
  assert.equal(loaded.streamReplies, false);
  assert.equal(loaded.scenes.c2c.streamReplies, false);
  assert.equal(loaded.scenes.c2c.replyLayout, "markdown");
  assert.equal(loaded.scenes.group.maxReplyChunks, 2);
  assert.equal(loaded.replyFormat, "markdown");
  assert.equal(loaded.progressNotifySec, 60);
  assert.equal(loaded.watchdogSec, 120);
  assert.equal(loaded.maxReplyChunks, 3);
  assert.equal(loaded.quoteReplies, false);
  saveConfig(config);
});

test("interaction dedupe survives restarts", () => {
  const file = join(testRoot, "interactions.json");
  assert.equal(new InteractionDedupe(file).claim("i1"), true);
  assert.equal(new InteractionDedupe(file).claim("i1"), false);
  assert.equal(new InteractionDedupe(file).claim("i2"), true);
});

test("command buttons are single-use, session-bound and survive restarts", () => {
  const statePath = join(testRoot, "buttons.json");
  const buttons = new CommandButtons(statePath);
  const button = buttons.issue("c2c:conversation:author", "model", "StepFun/step-5", "step-5");
  assert.equal(button.action.type, 1);
  assert.equal(button.action.click_limit, 1);
  assert.deepEqual(button.action.permission.specify_user_ids, ["author"]);
  assert.equal(buttons.consume(button.action.data, "key-b"), null);
  const restarted = new CommandButtons(statePath);
  const consumed = restarted.consume(button.action.data, "c2c:conversation:author");
  assert.equal(consumed?.action, "model");
  assert.equal(consumed?.value, "StepFun/step-5");
  assert.equal(restarted.consume(button.action.data, "c2c:conversation:author"), null);
  const quick = buttons.issue("key-a", "continue", "", "继续");
  assert.equal(buttons.consume(quick.action.data, "key-a")?.action, "continue");
});

test("resume browser paginates four sessions with single-column buttons and navigation", async () => {
  const infos = Array.from({ length: 12 }, (_, index) => ({ modified: new Date(2026, 11, 9, 17, index), messageCount: index + 1, firstMessage: `会话摘要 ${index + 1}`, name: index === 0 ? "天气推送" : undefined }));
  const manager = { listResumeChoices: async () => infos } as unknown as InstanceType<typeof ConversationManager>;
  const sent: Array<{ text: string; keyboard: any }> = [];
  const client = { reply: async (_msg: unknown, text: string, _seq: unknown, keyboard: any) => { sent.push({ text, keyboard }); } } as unknown as InstanceType<typeof QqClient>;
  const buttons = new CommandButtons();
  assert.equal(await handleSlashCommand("resume", config, c2c, client, manager, buttons), null);
  assert.match(sent[0].text, /1\/3 页/);
  assert.match(sent[0].text, /天气推送/);
  assert.match(sent[0].text, /4\. 12-09 17:03/);
  assert.doesNotMatch(sent[0].text, /5\. 12-09/);
  assert.equal(sent[0].keyboard.content.rows.length, 5);
  assert.ok(sent[0].keyboard.content.rows.every((row: any) => row.buttons.length === 1));
  const labels = sent[0].keyboard.content.rows.flatMap((row: any) => row.buttons.map((button: any) => button.render_data.label));
  assert.ok(labels.every((label: string) => label.length <= 20));
  const next = sent[0].keyboard.content.rows.flatMap((row: any) => row.buttons).find((button: any) => button.render_data.label === "下一页");
  assert.equal(buttons.consume(next.action.data, sessionKey(c2c))?.action, "resume_page");
  assert.match(sent[0].text, /\/resume page 2/);
  assert.equal(await handleSlashCommand("resume page 2", config, c2c, client, manager, buttons), null);
  assert.match(sent[1].text, /2\/3 页/);
  assert.match(sent[1].text, /5\. 12-09 17:04/);
  assert.match(sent[1].text, /8\. 12-09 17:07/);
  assert.doesNotMatch(sent[1].text, /9\. 12-09/);
});

test("thinking choices use two-column buttons to avoid truncated labels", async () => {
  const manager = { thinkingInfo: async () => ({ levels: ["off", "minimal", "low", "medium", "high"], current: "medium" }) } as unknown as InstanceType<typeof ConversationManager>;
  let keyboard: any;
  const client = { reply: async (_msg: unknown, _text: unknown, _seq: unknown, value: any) => { keyboard = value; } } as unknown as InstanceType<typeof QqClient>;
  assert.equal(await handleSlashCommand("thinking", config, c2c, client, manager, new CommandButtons()), null);
  assert.deepEqual(keyboard.content.rows.map((row: any) => row.buttons.length), [2, 2, 1]);
});

test("QQ slash help and status preserve the local command details", async () => {
  assert.match(formatHelp(config), /\/status/);
  assert.match(formatHelp(config), /\/logs/);
  assert.match(formatHelp(config), /\/restart/);
  const status = formatStatus(config);
  assert.match(status, /\*\*AppID\*\*：test/);
  assert.match(status, /环境：沙箱/);
  assert.match(status, /\*\*授权\*\*：用户 1｜群 1/);
  assert.match(status, /\*\*工具\*\*：[\s\S]*文件：read、grep、find、ls/);
  const client = { reply: async () => {} } as unknown as InstanceType<typeof QqClient>;
  const manager = {} as InstanceType<typeof ConversationManager>;
  assert.equal(await handleSlashCommand("help", config, c2c, client, manager), formatHelp(config));
  assert.match((await handleSlashCommand("unknown", config, c2c, client, manager)) || "", /未知命令/);
});

test("QQ slash commands cover sessions, models, workspaces and current-generation stop", async () => {
  const calls: string[] = [];
  const manager = {
    status: async () => ({ workspace: "/tmp", session: { model: { provider: "StepFun", id: "step-5" }, thinkingLevel: "medium", getContextUsage: () => ({ tokens: 10, contextWindow: 100, percent: 10 }) }, usage: { tokens: 10, contextWindow: 100, percent: 10 } }),
    newSession: async () => { calls.push("new"); },
    listResumeChoices: async () => [{ modified: new Date(), messageCount: 2, firstMessage: "hello" }],
    resumeSession: async (_msg: unknown, value: string) => { calls.push(`resume:${value}`); },
    modelInfo: async () => ({ models: [{ provider: "StepFun", id: "step-5" }], current: { provider: "StepFun", id: "step-5" } }),
    setModel: async (_msg: unknown, value: string) => { calls.push(`model:${value}`); return { provider: "StepFun", id: value }; },
    thinkingInfo: async () => ({ levels: ["low", "medium", "high"], current: "medium" }),
    setThinking: async (_msg: unknown, value: string) => { calls.push(`thinking:${value}`); return value; },
    setWorkspace: (_msg: unknown, value: string) => { calls.push(`workspace:${value}`); return value; },
    isBusy: () => true,
    stopCurrent: async () => { calls.push("stop"); return true; },
    skills: async () => [{ name: "demo-skill", description: "Demo skill", filePath: "/tmp/demo/SKILL.md" }],
  } as unknown as InstanceType<typeof ConversationManager>;
  const client = { reply: async () => { throw new Error("handler must not send directly"); } } as unknown as InstanceType<typeof QqClient>;
  assert.match((await handleSlashCommand("new", config, c2c, client, manager)) || "", /已新建/);
  assert.match((await handleSlashCommand("resume", config, c2c, client, manager)) || "", /\/resume 编号/);
  assert.match((await handleSlashCommand("resume 1", config, c2c, client, manager)) || "", /已恢复/);
  assert.match((await handleSlashCommand("model", config, c2c, client, manager)) || "", /StepFun\/step-5（当前）/);
  assert.match((await handleSlashCommand("thinking high", config, c2c, client, manager)) || "", /high/);
  assert.match((await handleSlashCommand("workspace /tmp", config, c2c, client, manager)) || "", /下一条消息生效/);
  assert.match((await handleSlashCommand("status", config, c2c, client, manager)) || "", /\*\*上下文\*\*：10 \/ 100/);
  assert.equal(await handleSlashCommand("stop", config, c2c, client, manager), "已停止当前生成。");
  assert.match((await handleSlashCommand("skills", config, c2c, client, manager)) || "", /demo-skill/);
  let keyboardSent = false;
  const keyboardClient = { reply: async (_msg: unknown, _text: unknown, _seq: unknown, keyboard: unknown) => { keyboardSent = Boolean(keyboard); } } as unknown as InstanceType<typeof QqClient>;
  assert.equal(await handleSlashCommand("model", config, c2c, keyboardClient, manager, new CommandButtons()), null);
  assert.equal(keyboardSent, true);
  assert.equal(await handleSlashCommand("actions", config, c2c, keyboardClient, manager, new CommandButtons()), null);
  assert.equal(keyboardSent, true);
  assert.deepEqual(calls, ["new", "resume:1", "thinking:high", "workspace:/tmp", "stop"]);
});

test("stream command toggles experimental streaming only in private chat", async () => {
  const manager = {} as InstanceType<typeof ConversationManager>;
  const client = { reply: async () => {} } as unknown as InstanceType<typeof QqClient>;
  assert.match((await handleSlashCommand("stream", config, c2c, client, manager)) || "", /官方流式回复/);
  assert.match((await handleSlashCommand("stream status", config, c2c, client, manager)) || "", /官方流式回复/);
  assert.match((await handleSlashCommand("stream on", config, c2c, client, manager)) || "", /已更新 streamReplies/);
  assert.equal(loadConfig()?.streamReplies, true);
  assert.match((await handleSlashCommand("stream", config, group, client, manager)) || "", /仅限/);
  assert.match((await handleSlashCommand("stream off", config, c2c, client, manager)) || "", /已更新 streamReplies/);
  assert.equal(loadConfig()?.streamReplies, false);
});

test("layout command switches content-aware formatting", async () => {
  const manager = {} as InstanceType<typeof ConversationManager>;
  const client = { reply: async () => {} } as unknown as InstanceType<typeof QqClient>;
  assert.match((await handleSlashCommand("layout", config, c2c, client, manager)) || "", /当前排版/);
  assert.match((await handleSlashCommand("layout mobile", config, c2c, client, manager)) || "", /已更新 replyLayout/);
  assert.equal(loadConfig()?.replyLayout, "mobile");
  assert.match((await handleSlashCommand("layout", config, group, client, manager)) || "", /仅限/);
  assert.match((await handleSlashCommand("layout auto", config, c2c, client, manager)) || "", /已更新 replyLayout/);
});

test("name command reads and updates the current session name", async () => {
  const manager = {
    sessionName: async () => "未命名",
    setName: async (_msg: unknown, value: string) => value.trim(),
  } as unknown as InstanceType<typeof ConversationManager>;
  const client = { reply: async () => {} } as unknown as InstanceType<typeof QqClient>;
  assert.match((await handleSlashCommand("name", config, c2c, client, manager)) || "", /未命名/);
  assert.match((await handleSlashCommand("name 项目评审", config, c2c, client, manager)) || "", /项目评审/);
});

test("QQ media tool detects and sends images, videos and voice", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qq-media-"));
  try {
    const image = join(dir, "photo.png"); writeFileSync(image, "fake");
    const unknown = join(dir, "unknown.bin"); writeFileSync(unknown, "fake");
    const definitions: any[] = [];
    createQqMediaToolExtension(tmpdir(), async (_msg, path, type) => { definitions.push({ path, type }); }, group)({ registerTool: (tool: any) => definitions.push(tool) } as any);
    const tool = definitions.find((item) => item.name === "qq_send_media");
    await tool.execute("id", { path: image });
    assert.equal(definitions.at(-1).type, 1);
    assert.equal(definitions.at(-1).path, image);
    await assert.rejects(() => tool.execute("id", { path: unknown }), /无法识别媒体类型/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("QQ rate limit policy separates active, passive, stream and upload traffic", () => {
  assert.equal(rateLimitPolicy("https://api.bot.qq.com/app/getAppAccessToken").requestsPerSecond, 2);
  assert.equal(rateLimitPolicy("https://api.bot.qq.com/v2/users/u/stream_messages").requestsPerSecond, 40);
  assert.equal(rateLimitPolicy("https://api.bot.qq.com/v2/groups/g/upload_prepare").requestsPerSecond, 8);
  assert.equal(rateLimitPolicy("https://api.bot.qq.com/v2/users/u/messages", { msg_id: "m" }).requestsPerSecond, 20);
  assert.equal(rateLimitPolicy("https://api.bot.qq.com/v2/users/u/messages", { content: "active" }).requestsPerSecond, 0.3);
  assert.equal(rateLimitPolicy("https://api.bot.qq.com/v2/groups/g/messages", { content: "active" }).requestsPerSecond, 1 / 3);
  assert.equal(rateLimitPolicy("https://api.bot.qq.com/v2/groups/g/messages/m1").requestsPerSecond, 10);
  assert.equal(rateLimitPolicy("https://api.bot.qq.com/v2/groups/join_approval_strategy").requestsPerSecond, 0.5);
});

test("reminder scheduler persists, lists, cancels and runs due tasks", async () => {
  const sent: string[] = [];
  const scheduler = new ReminderScheduler(async (reminder) => { sent.push(reminder.id); });
  const now = new Date();
  assert.equal(parseReminderTime("30m", now), now.getTime() + 30 * 60_000);
  assert.equal(parseReminderTime("明天 09:00", now), new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0).getTime());
  const reminder = scheduler.add({ kind: "c2c", conversationOpenid: "u1", authorOpenid: "u1", text: "测试提醒", at: Date.now() + 20 });
  assert.equal(scheduler.list(c2c).length, 1);
  await new Promise((resolve) => setTimeout(resolve, 40));
  await scheduler.runDue();
  assert.deepEqual(sent, [reminder.id]);
  assert.equal(scheduler.list(c2c).length, 0);
  const cancelled = scheduler.add({ kind: "c2c", conversationOpenid: "u1", authorOpenid: "u1", text: "取消提醒", at: Date.now() + 60_000 });
  assert.equal(scheduler.cancel(cancelled.id, c2c), true);
  assert.equal(scheduler.list(c2c).length, 0);
  const recurringScheduler = new ReminderScheduler(async () => {});
  const recurring = recurringScheduler.add({ kind: "c2c", conversationOpenid: "u1", authorOpenid: "u1", text: "每日提醒", at: Date.now() + 20, repeat: "daily" });
  await new Promise((resolve) => setTimeout(resolve, 40));
  await recurringScheduler.runDue();
  const next = recurringScheduler.list(c2c).find((item) => item.id === recurring.id);
  assert.ok(next);
  assert.equal(next.at - recurring.at, 24 * 60 * 60_000);
});

test("failed reminders back off and remain retryable", async () => {
  let calls = 0;
  const scheduler = new ReminderScheduler(async () => {
    calls++;
    if (calls === 1) throw new Error("temporary failure");
  });
  const reminder = scheduler.add({ kind: "c2c", conversationOpenid: "u1", authorOpenid: "u1", text: "失败重试测试", at: Date.now() + 20 });
  await new Promise((resolve) => setTimeout(resolve, 40));
  await scheduler.runDue();
  const pending = scheduler.list(c2c).find((item) => item.id === reminder.id);
  assert.ok(pending);
  assert.equal(pending.attempts, 1);
  assert.ok(pending.retryAt && pending.retryAt > Date.now());
  await scheduler.runDue();
  assert.equal(calls, 1);
  const file = join(dirname(CONFIG_PATH), "reminders.json");
  const items = JSON.parse(readFileSync(file, "utf8"));
  items.find((item: any) => item.id === reminder.id).retryAt = Date.now() - 1;
  writeFileSync(file, JSON.stringify(items));
  await scheduler.runDue();
  assert.equal(calls, 2);
  assert.equal(scheduler.list(c2c).some((item) => item.id === reminder.id), false);
});

test("scheduler does not trigger the same reminder while it is running", async () => {
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const scheduler = new ReminderScheduler(async () => { calls++; await gate; });
  const reminder = scheduler.add({ kind: "c2c", conversationOpenid: "u1", authorOpenid: "u1", text: "并发锁测试", at: Date.now() + 20 });
  await new Promise((resolve) => setTimeout(resolve, 40));
  const first = scheduler.runDue();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await scheduler.runDue();
  assert.equal(calls, 1);
  release();
  await first;
  assert.equal(scheduler.list(c2c).some((item) => item.id === reminder.id), false);
});

test("form metadata persists across bridge restarts", () => {
  const file = join(testRoot, "forms.json");
  const first = new FormStore(file);
  first.put({ id: "f1", key: "k1", question: "选择", options: ["A", "B"], multiple: false, createdAt: 1, expiresAt: Date.now() + 60_000 });
  const restarted = new FormStore(file);
  assert.equal(restarted.get("f1")?.question, "选择");
  restarted.remove("f1");
  assert.equal(new FormStore(file).get("f1"), undefined);
});

test("QQ forms wait for button answers and support text answers", async () => {
  const forms = new QQFormManager();
  const buttons = new CommandButtons();
  let keyboard: any;
  let formText = "";
  const client = { reply: async (_msg: unknown, text: unknown, _seq: unknown, value: any) => { formText = String(text); keyboard = value; return; } } as unknown as InstanceType<typeof QqClient>;
  const pending = forms.ask(c2c, client, buttons, "是否继续？", ["是", "否"], false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.match(formText, /按钮无响应.*选项文字或编号/);
  const button = keyboard.content.rows[0].buttons[0];
  const choice = buttons.consume(button.action.data, sessionKey(c2c));
  assert.equal(choice?.action, "answer");
  assert.deepEqual(forms.answer(sessionKey(c2c), choice!.value), ["是"]);
  assert.deepEqual(await pending, ["是"]);
  const rawPending = forms.ask(c2c, client, buttons, "是否继续？", ["是", "否"], false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const rawButton = keyboard.content.rows[0].buttons[0];
  assert.equal(forms.answerRaw(sessionKey(c2c), rawButton.action.data.replace(/^qq:[^:]+/, "qq:unknownnonce")), true);
  assert.deepEqual(await rawPending, ["是"]);
  const optionPending = forms.ask(c2c, client, buttons, "更新哪些服务？", ["MDC", "MovieP"], false);
  assert.equal(await forms.answerText({ ...c2c, content: "MovieP" }), true);
  assert.deepEqual(await optionPending, ["MovieP"]);
  const textPending = forms.ask(c2c, client, buttons, "请说明原因", [], false);
  assert.equal(await forms.answerText({ ...c2c, content: "因为需要更多信息" }), true);
  assert.deepEqual(await textPending, ["因为需要更多信息"]);
});

test("stream fallback policy disables streaming after repeated failures", () => {
  const policy = new StreamFallbackPolicy(1_000, 2);
  assert.equal(policy.canStream(0), true);
  assert.equal(policy.failure(0).disabled, false);
  const second = policy.failure(10);
  assert.equal(second.disabled, true);
  assert.equal(second.disabledUntil, 1_010);
  assert.equal(policy.canStream(100), false);
  policy.success();
  assert.equal(policy.canStream(100), true);
  assert.equal(policy.canRecall(0), true);
  assert.equal(policy.recallFailure(0).disabled, false);
  assert.equal(policy.recallFailure(10).disabled, true);
  assert.equal(policy.canRecall(100), false);
  policy.recallSuccess();
  assert.equal(policy.canRecall(100), true);
});

test("client skips recall for non-recallable stream IDs", async () => {
  let calls = 0;
  const fetcher = (async (url: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    calls++; throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  assert.equal(await client.recallStream(group, "70c231df-8dff-43c3-bfc1-615bb1b07b73"), false);
  assert.equal(calls, 0, "no API call should be made for a stream UUID");
});

test("client does not retry failed stream recalls", async () => {
  let calls = 0;
  const fetcher = (async (url: any, init: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    if (init.method === "DELETE") { calls++; return new Response("fail", { status: 400 }); }
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  assert.equal(await client.recallStream(group, "ROBOT1.0_test"), false);
  assert.equal(calls, 1);
});

test("client sends QQ tuwen cards", async () => {
  let sent: any;
  const fetcher = (async (url: any, init: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    sent = JSON.parse(init.body); return new Response(JSON.stringify({ id: "card-1" }));
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  const cardId = await client.sendTuwenCard(group, { title: "标题", description: "描述", url: "https://example.com", picUrl: "https://example.com/a.png" }, 1);
  assert.equal(cardId, "card-1");
  assert.equal(sent.msg_type, 8);
  assert.deepEqual(sent.card, { type: "tuwen", content: { title: "标题", description: "描述", url: "https://example.com", pic_url: "https://example.com/a.png" } });
  await assert.rejects(() => client.sendTuwenCard(group, { title: "标题", description: "描述", url: "http://example.com", picUrl: "https://example.com/a.png" }, 1), /HTTPS/);
});

test("client uploads Markdown material images and returns qqbot-media URLs", async () => {
  const file = join(testRoot, "material.png"); writeFileSync(file, Buffer.from("fake-png"));
  let prepared: any; let completed: any;
  const fetcher = (async (url: any, init: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    if (String(url).endsWith("media-images/prepare")) { prepared = JSON.parse(init.body); return new Response(JSON.stringify({ upload_id: "u1", presigned_url: "https://upload.example/image", expires_in: 3600 })); }
    if (init.method === "PUT") return new Response("", { headers: { etag: '"abc123"' } });
    if (String(url).endsWith("media-images/complete")) { completed = JSON.parse(init.body); return new Response(JSON.stringify({ image_id: "img1", url: "qqbot-media://image/v1/token", preview_url: "https://preview.example/image", ttl: 7776000 })); }
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  const result = await client.uploadMaterialImage(file);
  assert.equal(prepared.content_type, "image/png");
  assert.equal(completed.upload_id, "u1"); assert.equal(completed.md5, "abc123");
  assert.equal(result.url, "qqbot-media://image/v1/token");
});

test("client uploads large media through chunked upload", async () => {
  const file = join(testRoot, "large.bin"); writeFileSync(file, Buffer.alloc(6 * 1024 * 1024, 1));
  const calls: string[] = [];
  const fetcher = (async (url: any, init: any) => {
    const target = String(url);
    if (target.includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    if (target.endsWith("upload_prepare")) { calls.push("prepare"); return new Response(JSON.stringify({ upload_id: "u1", block_size: "3145728", parts: [{ index: 1, presigned_url: "https://upload.example/0", block_size: "3145728" }, { index: 2, presigned_url: "https://upload.example/1", block_size: "3145728" }] })); }
    if (init.method === "PUT") { calls.push(`put-${target.endsWith("/0") ? 0 : 1}`); return new Response(""); }
    if (target.endsWith("upload_part_finish")) { calls.push("finish"); return new Response("{}"); }
    if (target.endsWith("/files")) { calls.push("merge"); return new Response(JSON.stringify({ file_info: "chunked-info" })); }
    if (target.endsWith("/messages")) { calls.push("send"); return new Response(JSON.stringify({ id: "sent" })); }
    throw new Error(`unexpected ${target}`);
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  await client.sendMedia(group, file, 4, 1);
  assert.deepEqual(calls, ["prepare", "put-0", "finish", "put-1", "finish", "merge", "send"]);
});

test("client recalls the last bot message", async () => {
  let deleted = "";
  const fetcher = (async (url: any, init: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    if (init.method === "DELETE") { deleted = String(url); return new Response("{}"); }
    return new Response(JSON.stringify({ id: "bot-message-1" }));
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  await client.reply(c2c, "hello", 1);
  assert.equal(await client.recall(c2c), "bot-message-1");
  assert.match(deleted, /bot-message-1$/);
});

test("QQ mention tool emits native tags and enforces all-mention policy", async () => {
  const sent: string[] = [];
  let definition: any;
  createQQMentionToolExtension(async (_msg, text) => { sent.push(text); }, false, group)({ registerTool: (tool: any) => { definition = tool; } } as any);
  await definition.execute("id", { text: "请看公告", userOpenid: "user-1" });
  assert.match(sent[0], /<qqbot-at-user id="user-1" \/>/);
  await assert.rejects(() => definition.execute("id", { text: "公告", all: true }), /尚未开启/);
});

test("QQ group send tool defaults to the sole allowed group from a private chat", async () => {
  const sent: Array<{ msg: any; text: string }> = [];
  let definition: any;
  createQQGroupSendToolExtension(async (msg, text) => { sent.push({ msg, text }); return ["group-message-1"]; }, ["g1"], c2c)({ registerTool: (tool: any) => { definition = tool; } } as any);
  assert.equal(definition.name, "qq_send_group");
  const result = await definition.execute("id", { text: "**总结**\n请查收" });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].msg.kind, "group");
  assert.equal(sent[0].msg.conversationOpenid, "g1");
  assert.equal(sent[0].msg.activeOnly, true);
  assert.equal(sent[0].msg.messageId, "");
  assert.equal(sent[0].text, "**总结**\n请查收");
  assert.deepEqual(result.details, { groupOpenid: "g1", messageIds: ["group-message-1"] });
  await assert.rejects(() => definition.execute("id", { text: "测试", groupOpenid: "g2" }), /白名单/);
  await assert.rejects(() => definition.execute("id", { text: " " }), /不能为空/);
});

test("QQ group send tool requires an explicit whitelisted group when multiple groups exist", async () => {
  const sent: string[] = [];
  let definition: any;
  createQQGroupSendToolExtension(async (msg) => { sent.push(msg.conversationOpenid); return ["ok"]; }, ["g1", "g2"], c2c)({ registerTool: (tool: any) => { definition = tool; } } as any);
  await assert.rejects(() => definition.execute("id", { text: "测试" }), /多个允许群/);
  await definition.execute("id", { text: "测试", groupOpenid: "g2" });
  assert.deepEqual(sent, ["g2"]);
});

test("QQ group asset tools send files, media and cards from a private chat", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qq-group-assets-"));
  try {
    const file = join(dir, "report.pdf"); writeFileSync(file, "fake-pdf");
    const image = join(dir, "chart.png"); writeFileSync(image, "fake-png");
    const definitions: any[] = [];
    const calls: any[] = [];
    let uploaded = "";
    createQQGroupAssetToolsExtension(dir, {
      file: async (msg, path) => { calls.push({ kind: "file", msg, path }); return ["file-1"]; },
      media: async (msg, path, type) => { calls.push({ kind: "media", msg, path, type }); return ["media-1"]; },
      mediaUrl: async (msg, url, type) => { calls.push({ kind: "mediaUrl", msg, url, type }); return ["media-url-1"]; },
      card: async (msg, card) => { calls.push({ kind: "card", msg, card }); return ["card-1"]; },
    }, async (path) => { uploaded = path; return { url: "qqbot-media://image/v1/test", previewUrl: "https://preview.example/image.png" }; }, ["g1"], c2c)({ registerTool: (tool: any) => definitions.push(tool) } as any);
    const byName = new Map(definitions.map((tool) => [tool.name, tool]));
    assert.deepEqual([...byName.keys()].sort(), ["qq_send_group_card", "qq_send_group_file", "qq_send_group_media", "qq_send_group_url_media"]);

    const fileResult = await byName.get("qq_send_group_file").execute("id", { path: "report.pdf" });
    assert.equal(calls.at(-1).kind, "file");
    assert.equal(calls.at(-1).msg.kind, "group");
    assert.equal(calls.at(-1).msg.conversationOpenid, "g1");
    assert.equal(calls.at(-1).msg.activeOnly, true);
    assert.equal(calls.at(-1).path, file);
    assert.deepEqual(fileResult.details.messageIds, ["file-1"]);

    const mediaResult = await byName.get("qq_send_group_media").execute("id", { path: image });
    assert.equal(calls.at(-1).kind, "media");
    assert.equal(calls.at(-1).type, 1);
    assert.equal(calls.at(-1).msg.conversationOpenid, "g1");
    assert.deepEqual(mediaResult.details.messageIds, ["media-1"]);

    const urlResult = await byName.get("qq_send_group_url_media").execute("id", { url: "https://example.com/chart.png", type: "image" });
    assert.equal(calls.at(-1).kind, "mediaUrl");
    assert.equal(calls.at(-1).type, 1);
    assert.equal(calls.at(-1).msg.conversationOpenid, "g1");
    assert.deepEqual(urlResult.details.messageIds, ["media-url-1"]);

    const cardResult = await byName.get("qq_send_group_card").execute("id", { title: "日报", description: "今日总结", url: "https://example.com/report", imagePath: image });
    assert.equal(uploaded, image);
    assert.equal(calls.at(-1).kind, "card");
    assert.equal(calls.at(-1).card.picUrl, "https://preview.example/image.png");
    assert.equal(calls.at(-1).msg.conversationOpenid, "g1");
    assert.deepEqual(cardResult.details.messageIds, ["card-1"]);

    await assert.rejects(() => byName.get("qq_send_group_file").execute("id", { path: file, groupOpenid: "g2" }), /白名单/);
    await assert.rejects(() => byName.get("qq_send_group_file").execute("id", { path: "/etc/passwd" }), /只能发送/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("runtime config commands are private-only, validated, immediate and clearable", async () => {
  const manager = {} as InstanceType<typeof ConversationManager>;
  const client = { reply: async () => {} } as unknown as InstanceType<typeof QqClient>;
  const local = { ...config };
  assert.match((await handleSlashCommand("config", local, group, client, manager)) || "", /仅限与机器人私聊/);
  assert.match((await handleSlashCommand("config progressNotifySec 0", local, c2c, client, manager)) || "", /立即生效/);
  assert.equal(loadConfig()?.progressNotifySec, 0);
  assert.match((await handleSlashCommand("config watchdogSec 60", local, c2c, client, manager)) || "", /立即生效/);
  assert.equal(loadConfig()?.watchdogSec, 60);
  assert.match((await handleSlashCommand("config maxQueuedMessages 999", local, c2c, client, manager)) || "", /命令失败/);
  assert.equal(loadConfig()?.progressNotifySec, 0);
  assert.match((await handleSlashCommand("config allowedTools bash", local, c2c, client, manager)) || "", /已更新|立即生效/);
  assert.match((await handleSlashCommand("config allowedTools forbidden_tool", local, c2c, client, manager)) || "", /只允许已授权工具/);
  assert.match((await handleSlashCommand("config replyFormat text", local, c2c, client, manager)) || "", /立即生效/);
  assert.equal(loadConfig()?.replyFormat, "text");
  assert.match((await handleSlashCommand("config replyFormat invalid", local, c2c, client, manager)) || "", /只能是 markdown 或 text/);
  assert.match((await handleSlashCommand("config quickActions true", local, c2c, client, manager)) || "", /立即生效/);
  assert.equal(loadConfig()?.quickActions, true);
  assert.match((await handleSlashCommand("config clear all", local, c2c, client, manager)) || "", /已清除/);
  assert.equal(loadConfig()?.progressNotifySec, 0);
});

test("QQ slash logs return a bounded human-readable summary", () => {
  logEvent("message.failed", { error: "example failure" });
  const output = formatLogs("20");
  assert.match(output, /失败: example failure/);
  assert.doesNotMatch(output, /appSecret|clientSecret/);
});


class MockSocket extends EventTarget {
  static OPEN = 1;
  static instances: MockSocket[] = [];
  readyState = 1;
  sent: any[] = [];
  url: string;
  constructor(url: string) { super(); this.url = url; MockSocket.instances.push(this); queueMicrotask(() => { this.emit("open", {}); this.emit("message", { data: JSON.stringify({ op: 10, d: { heartbeat_interval: 100000 } }) }); }); }
  emit(type: string, data: any) { this.dispatchEvent(Object.assign(new Event(type), data)); }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close(code = 1000) { this.readyState = 3; this.emit("close", { code, reason: "" }); }
  ready() { this.emit("message", { data: JSON.stringify({ op: 0, t: "READY", s: 1, d: { session_id: "s1" } }) }); }
  message(data: any) { this.emit("message", { data: JSON.stringify(data) }); }
}
const OriginalWebSocket = globalThis.WebSocket;

test("structured logs redact credentials", () => {
  logEvent("test.event", { appSecret: "should-not-appear", nested: { token: "also-secret" }, messageId: "safe" });
  const line = readRecentEvents(1)[0];
  assert.equal(line.includes("should-not-appear"), false);
  assert.equal(line.includes("also-secret"), false);
  assert.match(line, /redacted/);
  assert.match(line, /safe/);
});

test("gateway lease is exclusive and releases ownership", () => {
  const lease = new GatewayLease(process.pid);
  lease.acquire();
  assert.equal(readGateway()?.owner.pid, process.pid);
  assert.throws(() => new GatewayLease(process.pid).acquire(), /already running/);
  lease.update({ ready: true }, "connected");
  assert.equal(readGateway()?.qq.ready, true);
  lease.release();
  assert.equal(readGateway(), undefined);
  const stale = new GatewayLease(process.pid);
  stale.acquire();
  const value = readGateway()!;
  value.owner.heartbeatAt = new Date(Date.now() - 60_000).toISOString();
  writeGateway(value);
  stale.release();
  const replacement = new GatewayLease(process.pid);
  replacement.acquire(); replacement.release();
});

test("client authenticates, stays connected, replies passively and stops", async () => {
  MockSocket.instances = []; (globalThis as any).WebSocket = MockSocket;
  let replies = 0; let gateways = 0;
  const fetcher = (async (url: any, init: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "token", expires_in: 7200 }), { status: 200 });
    if (String(url).endsWith("/gateway")) { gateways++; return new Response(JSON.stringify({ url: "wss://mock" }), { status: 200 }); }
    replies++; const body = JSON.parse(init.body);
    assert.equal(body.msg_id, "m1"); assert.equal(body.msg_seq, 1); assert.equal(body.msg_type, 0);
    assert.deepEqual(body.message_reference, { message_id: "42" });
    assert.equal(init.headers.Authorization, "QQBot token");
    return new Response(JSON.stringify({ id: "reply" }), { status: 200 });
  }) as typeof fetch;
  const client = new QqClient(config, fetcher); let status = "";
  client.on("status", (s) => { status = s; });
  try {
    client.start(); await new Promise((r) => setTimeout(r, 30));
    const ws = MockSocket.instances[0]; assert.ok(ws); ws.ready(); await new Promise((r) => setTimeout(r, 100));
    assert.equal(status, "ready"); assert.equal(gateways, 1); assert.equal(MockSocket.instances.length, 1);
    assert.deepEqual(ws.sent[0].d.shard, [0, 1]); assert.equal(ws.sent[0].d.intents, (1 << 25) | (1 << 26));
    await client.reply({ ...group, referenceId: "42" }, "hello", 1); assert.equal(replies, 1);
    ws.close(); await new Promise((r) => setTimeout(r, 1600));
    assert.equal(MockSocket.instances.length, 2);
    assert.equal(MockSocket.instances[1].sent[0].op, 6);
    assert.equal(MockSocket.instances[1].sent[0].d.session_id, "s1");
    MockSocket.instances[1].message({ op: 0, t: "RESUMED", s: 2, d: {} });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(status, "ready");
    client.stop(); assert.equal(status, "disconnected");
  } finally { client.stop(); globalThis.WebSocket = OriginalWebSocket; }
});

test("client starts a fresh identify after the QQ session expires", async () => {
  MockSocket.instances = []; (globalThis as any).WebSocket = MockSocket;
  const fetcher = (async (url: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "token", expires_in: 7200 }));
    return new Response(JSON.stringify({ url: "wss://mock" }));
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  try {
    client.start(); await new Promise((resolve) => setTimeout(resolve, 30));
    const first = MockSocket.instances[0]; assert.ok(first); first.ready();
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(first.sent[0].op, 2);
    first.close(4009); await new Promise((resolve) => setTimeout(resolve, 1_700));
    assert.ok(MockSocket.instances.length >= 2);
    assert.equal(MockSocket.instances[1].sent[0].op, 2);
  } finally { client.stop(); globalThis.WebSocket = OriginalWebSocket; }
});

test("client sends markdown keyboards and acknowledges interactions", async () => {
  let sent: any; let acknowledged: any;
  const fetcher = (async (url: any, init: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    if (init.method === "PUT") { acknowledged = { url: String(url), body: JSON.parse(init.body) }; return new Response("{}"); }
    sent = JSON.parse(init.body); return new Response(JSON.stringify({ id: "ok" }));
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  const keyboard = { content: { rows: [{ buttons: [{ id: "b1", render_data: { label: "确定", visited_label: "已选择", style: 1 }, action: { type: 1 as const, permission: { type: 2 as const, specify_role_ids: [], specify_user_ids: [] }, click_limit: 1 as const, data: "qq:test", at_bot_show_channel_list: false as const } }] }] } };
  await client.reply(group, "请选择", 1, keyboard);
  assert.equal(sent.msg_type, 2); assert.equal(sent.markdown.content, "请选择"); assert.equal(sent.markdown.force_verify_image_resource, true); assert.deepEqual(sent.keyboard, keyboard);
  await client.reply(group, "**加粗** 和 *斜体*", 2, undefined, true);
  assert.equal(sent.msg_type, 2); assert.equal(sent.markdown.content, "**加粗** 和 *斜体*");
  await client.respondInteraction("i/1", 0);
  assert.match(acknowledged.url, /interactions\/i%2F1$/); assert.deepEqual(acknowledged.body, { code: 0 });
});

test("scheduled reminders keep a synthetic dedupe id but send actively", () => {
  const msg = reminderInbound({ id: "abc12345", kind: "group", conversationOpenid: "g1", authorOpenid: "u1", text: "测试", at: 1234, mode: "prompt", repeat: "daily", status: "pending", createdAt: 1 });
  assert.equal(msg.messageId, "reminder-abc12345-1234");
  assert.equal(msg.eventId, msg.messageId);
  assert.equal(msg.activeOnly, true);
});

test("scheduled reminders disable passive streaming and input status", () => {
  const reminder = reminderInbound({ id: "abc12345", kind: "c2c", conversationOpenid: "u1", authorOpenid: "u1", text: "测试", at: 1234, mode: "prompt", repeat: "daily", status: "pending", createdAt: 1 });
  assert.equal(streamingAllowed(reminder, config, false), false);
  assert.equal(inputNotifyAllowed(reminder), false);
  assert.equal(streamingAllowed(c2c, { streamReplies: true, replyFormat: "markdown" }, false), true);
  assert.equal(inputNotifyAllowed(c2c), true);
});

test("client uploads HTTPS URL media and sends it to the current group", async () => {
  let upload: any; let sent: any;
  const fetcher = (async (url: any, init: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    if (String(url).endsWith("/files")) { upload = JSON.parse(init.body); return new Response(JSON.stringify({ file_info: "url-file" })); }
    sent = JSON.parse(init.body); return new Response(JSON.stringify({ id: "url-sent" }));
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  const id = await client.sendMediaFromUrl(group, "https://example.com/a.png", 1, 1);
  assert.equal(id, "url-sent");
  assert.deepEqual(upload, { url: "https://example.com/a.png", file_type: 1, srv_send_msg: false });
  assert.equal(sent.msg_type, 7);
  assert.equal(sent.media.file_info, "url-file");
});

test("client sends active messages without a passive msg_id", async () => {
  let sent: any;
  const fetcher = (async (url: any, init: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    sent = JSON.parse(init.body); return new Response(JSON.stringify({ id: "ok" }));
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  const firstId = await client.reply({ ...c2c, messageId: "" }, "主动消息", 1, undefined, true);
  assert.equal(firstId, "ok");
  assert.equal(sent.msg_type, 2);
  assert.equal(sent.msg_id, undefined);
  assert.equal(sent.msg_seq, undefined);
  await client.reply({ ...c2c, messageId: "", interactionId: "interaction-1" }, "互动回复", 1, undefined, true);
  assert.equal(sent.event_id, "interaction-1");
  assert.equal(sent.msg_id, undefined);
  await client.reply({ ...c2c, messageId: "interaction-1", interactionId: "interaction-1" }, "互动优先回复", 1, undefined, true);
  assert.equal(sent.event_id, "interaction-1");
  assert.equal(sent.msg_id, undefined);
  await client.reply({ ...group, messageId: "reminder-synthetic", activeOnly: true, referenceId: "42" }, "定时主动消息", 1, undefined, true);
  assert.equal(sent.msg_id, undefined);
  assert.equal(sent.msg_seq, undefined);
  assert.equal(sent.event_id, undefined);
  assert.equal(sent.message_reference, undefined);
});

test("client enforces the official passive reply budget and falls back to active messages", async () => {
  const sent: any[] = [];
  const fetcher = (async (url: any, init: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: `ok-${sent.length}` }));
  }) as typeof fetch;
  const client = new QqClient({ ...config, groupPassiveReplyLimit: 2 }, fetcher);
  await client.reply(group, "one", 1);
  await client.reply(group, "two", 2);
  await client.reply(group, "three", 3);
  assert.equal(sent[0].msg_id, "m1");
  assert.equal(sent[1].msg_id, "m1");
  assert.equal(sent[2].msg_id, undefined);
  assert.equal(sent[2].msg_seq, undefined);
});

test("client falls back to an active message when passive reply context is invalid", async () => {
  const sent: any[] = [];
  const fetcher = (async (url: any, init: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    sent.push(JSON.parse(init.body));
    if (sent.length === 1) return new Response(JSON.stringify({ err_code: 40034025, message: "invalid event_id" }), { status: 400 });
    return new Response(JSON.stringify({ id: "ok" }));
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  await client.reply(c2c, "文件已发送", 1);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].msg_id, "m2");
  assert.equal(sent[1].msg_id, undefined);
  assert.equal(sent[1].msg_seq, undefined);
  assert.equal(sent[1].event_id, undefined);
});

test("client falls back to active media send when passive context is invalid", async () => {
  const file = join(testRoot, "fallback.txt"); writeFileSync(file, "hello");
  const sent: any[] = [];
  const fetcher = (async (url: any, init: any) => {
    const target = String(url);
    if (target.includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    if (target.endsWith("/files")) return new Response(JSON.stringify({ file_info: "file-info" }));
    sent.push(JSON.parse(init.body));
    if (sent.length === 1) return new Response(JSON.stringify({ err_code: 40034024, message: "invalid msg_id" }), { status: 400 });
    return new Response(JSON.stringify({ id: "sent" }));
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  await client.sendFile(c2c, file, 1);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].msg_id, "m2");
  assert.equal(sent[1].msg_id, undefined);
  assert.equal(sent[1].msg_seq, undefined);
  assert.equal(sent[1].media.file_info, "file-info");
});

test("client streams C2C markdown updates and final state", async () => {
  const sent: any[] = [];
  const fetcher = (async (url: any, init: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: sent.length === 1 ? "stream-1" : "stream-1" }));
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  assert.equal(await client.streamReply(c2c, "第一段", 0, 1), "stream-1");
  await client.streamReply(c2c, "第一段，第二段", 1, 1, "stream-1", 10);
  assert.equal(sent[0].input_state, 1); assert.equal(sent[0].index, 0); assert.equal(sent[0].stream_msg_id, undefined);
  assert.equal(sent[1].input_state, 10); assert.equal(sent[1].index, 1); assert.equal(sent[1].stream_msg_id, "stream-1");
  assert.match(String(sent[1].content_raw), /第二段/);
});

test("client retries a failed stream final state once", async () => {
  let calls = 0;
  const fetcher = (async (url: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    if (String(url).includes("stream_messages")) {
      calls++;
      return calls === 1 ? new Response("fail", { status: 500 }) : new Response(JSON.stringify({ id: "stream-final" }));
    }
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  assert.equal(await client.streamReply(c2c, "完整回复", 3, 1, "stream-1", 10), "stream-final");
  assert.equal(calls, 2);
});

test("client sends C2C input status notifications", async () => {
  let sent: any;
  const fetcher = (async (url: any, init: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    sent = JSON.parse(init.body); return new Response(JSON.stringify({ id: "ok" }));
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  await client.inputNotify(c2c, 60, 1);
  assert.equal(sent.msg_type, 6);
  assert.deepEqual(sent.input_notify, { input_type: 1, input_second: 60 });
  assert.equal(sent.msg_id, "m2");
});

test("client uploads and sends group files as rich media", async () => {
  const file = join(testRoot, "send.txt"); writeFileSync(file, "hello file");
  let upload: any; let sent: any;
  const fetcher = (async (url: any, init: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    if (String(url).endsWith("/files")) { upload = JSON.parse(init.body); return new Response(JSON.stringify({ file_info: "file-info", ttl: 300 })); }
    sent = JSON.parse(init.body); return new Response(JSON.stringify({ id: "sent" }));
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  const fileId = await client.sendFile(group, file, 1);
  assert.equal(fileId, "sent");
  assert.equal(upload.file_type, 4); assert.equal(upload.file_name, "send.txt");
  assert.equal(Buffer.from(upload.file_data, "base64").toString(), "hello file");
  assert.equal(sent.msg_type, 7); assert.equal(sent.media.file_info, "file-info");
  assert.equal(sent.msg_id, "m1"); assert.equal(sent.msg_seq, 1);
  const mediaId = await client.sendMedia(group, file, 1, 2);
  assert.equal(mediaId, "sent");
  assert.equal(upload.file_type, 1); assert.equal(sent.msg_seq, 2);
  await client.sendFile({ ...group, activeOnly: true }, file, 1);
  assert.equal(sent.msg_id, undefined); assert.equal(sent.msg_seq, undefined);
});

test("attachment downloads reject oversized files before reading them", async () => {
  const fetcher = (async (url: any) => String(url).includes("getAppAccessToken")
    ? new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }))
    : new Response("x", { headers: { "content-length": String(11 * 1024 * 1024) } })) as typeof fetch;
  const client = new QqClient(config, fetcher);
  await assert.rejects(client.downloadAttachment("https://example.com/large.pdf"), /10 MB/);
});

test("concurrent token refresh is single-flight", async () => {
  let tokenCalls = 0;
  const fetcher = (async (url: any) => {
    if (String(url).includes("getAppAccessToken")) {
      tokenCalls++; await new Promise((resolve) => setTimeout(resolve, 20));
      return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    }
    return new Response(JSON.stringify({ id: "ok" }));
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  await Promise.all([client.reply(c2c, "one", 1), client.reply(c2c, "two", 2)]);
  assert.equal(tokenCalls, 1);
});

test("business errors from reply are surfaced without automatic retry", async () => {
  let calls = 0;
  const fetcher = (async (url: any) => {
    if (String(url).includes("getAppAccessToken")) return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }));
    calls++; return new Response(JSON.stringify({ err_code: 40034006 }), { status: 200 });
  }) as typeof fetch;
  const client = new QqClient(config, fetcher);
  await assert.rejects(client.reply(c2c, "hello", 1), /40034006/); assert.equal(calls, 1);
});
