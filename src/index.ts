import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { existsSync, statSync } from "node:fs";
import { loadConfig, saveConfig, readRuntimeState, writeRuntimeState, READ_ONLY_TOOLS, CONFIG_DIR, configForScene, type BridgeConfig } from "./config.ts";
import { QqClient } from "./qq-client.ts";
import { ConversationManager, chunkReply, chunkMarkdownReply, markdownForQq, summarizeSessionMessage } from "./conversation.ts";
import type { QqInbound } from "./security.ts";
import { sessionKey } from "./security.ts";
import { CommandButtons, InteractionDedupe } from "./interactions.ts";
import { isAbsolute, join } from "node:path";
import { daemonStatus, requestRestart, restartDaemon, setAutostart, startDaemon, stopDaemon } from "./control.ts";
import { serviceInfo } from "./service.ts";
import { freshGateway, readGateway } from "./gateway.ts";
import { qqRuntime } from "./runtime.ts";
import { logEvent, readRecentEvents } from "./logger.ts";
import { ReminderScheduler, reminderInbound, parseReminderTime, type Reminder } from "./scheduler.ts";
import { QQFormManager } from "./forms.ts";
import { FormStore, FormAnswerMailbox } from "./form-store.ts";
import { STREAM_FALLBACK_NOTICE, StreamFallbackPolicy, inputNotifyAllowed, streamingAllowed } from "./stream-policy.ts";
import { SerialOutputQueue, TaskActivityGate, TaskStateMachine } from "./task-state.ts";
import { renderLayout, type LayoutMode } from "./layout.ts";
import { terminateDescendants } from "./process-tree.ts";
import { TaskJournal } from "./task-journal.ts";
import { GroupContextStore } from "./group-context.ts";
import { GroupStateStore } from "./group-state.ts";
import { prepareAttachments } from "./attachments.ts";
import { AttachmentCache, attachmentCacheKey } from "./attachment-cache.ts";
import { resolveGroupOpenid, groupTargetFrom } from "./group-target.ts";

const RESUME_PAGE_SIZE = 4;

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes ? `${minutes} 分 ${seconds} 秒` : `${seconds} 秒`;
}

function formatSessionTime(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function showResumePage(requestedPage: number, msg: QqInbound, client: QqClient, manager: ConversationManager, buttons?: CommandButtons): Promise<string | null> {
  const infos = await manager.listResumeChoices(msg);
  const titleFor = (info: typeof infos[number]) => info.name?.trim() || summarizeSessionMessage(info.firstMessage).slice(0, 100);
  if (!infos.length) return "当前工作区暂无历史会话。";
  if (!buttons) {
    return ["最近会话：", ...infos.map((info, index) => `会话 ${index + 1}｜${formatSessionTime(info.modified)}｜${info.messageCount} 条消息\n${info.name?.trim() || `摘要：${titleFor(info)}`}`), "发送 /resume 编号恢复（15 分钟内有效）。"].join("\n");
  }
  const totalPages = Math.ceil(infos.length / RESUME_PAGE_SIZE);
  const page = Math.min(totalPages, Math.max(1, Number.isFinite(requestedPage) ? Math.floor(requestedPage) : 1));
  const start = (page - 1) * RESUME_PAGE_SIZE;
  const entries = infos.slice(start, start + RESUME_PAGE_SIZE);
  const text = [`**最近会话（${page}/${totalPages} 页）**`, ...entries.map((info, index) => `${start + index + 1}. ${formatSessionTime(info.modified)}｜${info.messageCount} 条消息\n${info.name?.trim() || `摘要：${titleFor(info)}`}`), page < totalPages ? `发送 /resume page ${page + 1} 查看下一页。` : page > 1 ? "发送 /resume page 1 返回第一页。" : "点击按钮恢复，或发送 /resume 编号。"].join("\n");
  const rows = entries.map((info, index) => [buttons.issue(sessionKey(msg), "resume", String(start + index + 1), `${start + index + 1}·${titleFor(info).slice(0, 20)}`)]);
  const navigation: ReturnType<CommandButtons["issue"]>[] = [];
  if (page > 1) navigation.push(buttons.issue(sessionKey(msg), "resume_page", String(page - 1), "上一页"));
  if (page < totalPages) navigation.push(buttons.issue(sessionKey(msg), "resume_page", String(page + 1), "下一页"));
  if (navigation.length) rows.push(navigation);
  await replyCommand(client, msg, text, 1, buttons.keyboard(rows));
  return null;
}

export async function handleSlashCommand(input: string, config: BridgeConfig, msg: QqInbound, client: QqClient, manager: ConversationManager, buttons?: CommandButtons, scheduler?: ReminderScheduler, taskLine?: string, onPromptTemplate?: (expanded: { template: { name: string; filePath?: string }; text: string }) => Promise<void>): Promise<string | null> {
  const [action = "", ...rest] = input.split(/\s+/);
  const arg = rest.join(" ");
  const cmd = action.toLowerCase();
  try {
    switch (cmd) {
      case "help":
      case "commands": return formatHelp(config);
      case "skills": {
        const skills = await manager.skills(msg);
        return skills.length ? ["共享技能：", ...skills.map((skill) => `${skill.name} - ${skill.description}\n路径：${skill.filePath}`)].join("\n") : "未发现共享技能。";
      }
      case "prompts": {
        const templates = await manager.prompts(msg, true);
        return templates.length ? ["**Pi Prompt Templates（已刷新）**", ...templates.map((template) => `/${template.name}${template.argumentHint ? ` ${template.argumentHint}` : ""} - ${template.description || "无描述"}`)].join("\n") : "未发现 Pi Prompt Templates。";
      }
      case "name": {
        if (!arg) return `当前会话名称：${await manager.sessionName(msg) || "未命名"}`;
        return `会话已命名为：${await manager.setName(msg, arg)}`;
      }
      case "usage": {
        const stats = await manager.usage(msg) as any;
        return [`**会话用量**`, `输入 Token：${stats.tokens.input}`, `输出 Token：${stats.tokens.output}`, `缓存读取：${stats.tokens.cacheRead}`, `缓存写入：${stats.tokens.cacheWrite}`, `工具调用：${stats.toolCalls}`, `累计费用：${stats.cost ?? "未知"}`].join("\n");
      }
      case "status": {
        const detail = await manager.status(msg);
        const model = detail.session.model;
        const usage = detail.usage;
        return formatStatus(config) + (taskLine ? `\n\n${taskLine}` : "") + "\n\n" + [
          `**会话工作区**：${detail.workspace}`,
          `**模型**：${model ? `${model.provider}/${model.id}` : "未选择"}`,
          `**思考强度**：${detail.session.thinkingLevel}`,
          `**上下文**：${usage?.tokens == null ? "暂无统计" : `${usage.tokens} / ${usage.contextWindow} tokens（${usage.percent ?? 0}%）`}`,
          `**当前生成**：${manager.isBusy(msg) ? "进行中" : "空闲"}`,
        ].join("\n");
      }
      case "new":
        await manager.newSession(msg); return "已新建当前 QQ 会话对应的 Pi 会话。";
      case "resume": {
        if (!arg) return showResumePage(1, msg, client, manager, buttons);
        if (/^page\s+\d+$/i.test(arg)) return showResumePage(Number(arg.match(/\d+/)![0]), msg, client, manager, buttons);
        await manager.resumeSession(msg, arg); return `已恢复会话：${arg}`;
      }
      case "resume_page": return showResumePage(Number(arg) || 1, msg, client, manager, buttons);
      case "search": {
        if (!arg) {
          const infos = (await manager.listResumeChoices(msg)).slice(0, 5);
          if (!infos.length) return "暂无可搜索的历史会话。";
          const text = ["**最近会话**", ...infos.map((info, index) => `${index + 1}. ${formatSessionTime(info.modified)}｜${info.messageCount} 条消息\n${summarizeSessionMessage(info.firstMessage).slice(0, 100)}`), "发送 /search 关键词 搜索，或点击按钮恢复。"].join("\n");
          if (buttons) {
            const items = infos.map((info, index) => [buttons.issue(sessionKey(msg), "resume", info.path, `${index + 1}·${summarizeSessionMessage(info.firstMessage).slice(0, 20)}`)]);
            await replyCommand(client, msg, text, 1, buttons.keyboard(items));
            return null;
          }
          return text;
        }
        const results = (await manager.searchSessions(msg, arg)).slice(0, 5);
        logEvent("session.search", { query: arg, results: results.length });
        if (!results.length) return `未找到包含“${arg}”的历史会话。`;
        const text = ["**历史会话搜索**", ...results.map((item, index) => `${index + 1}. ${formatSessionTime(item.modified)}｜${item.messageCount} 条消息\n${item.snippet}`)].join("\n");
        if (buttons) {
          const items = results.map((item, index) => [buttons.issue(sessionKey(msg), "resume", item.path, `${index + 1}·${item.snippet.slice(0, 20)}`)]);
          await replyCommand(client, msg, text, 1, buttons.keyboard(items));
          return null;
        }
        return text;
      }
      case "model": {
        const info = await manager.modelInfo(msg);
        if (!arg) {
          const currentId = info.current ? `${info.current.provider}/${info.current.id}` : "";
          const text = ["**可用模型**", ...info.models.map((model, index) => `${index + 1}. ${model.provider}/${model.id}${`${model.provider}/${model.id}` === currentId ? "（当前）" : ""}`), "点击按钮切换，或发送 /model 编号。"].join("\n");
          if (buttons) {
            const items = info.models.map((model, index) => buttons.issue(sessionKey(msg), "model", `${model.provider}/${model.id}`, `${index + 1}·${model.id}${`${model.provider}/${model.id}` === currentId ? "（当前）" : ""}`));
            await replyCommand(client, msg, text, 1, buttons.keyboard(chunkButtons(items, 2)));
            return null;
          }
          return text;
        }
        const model = await manager.setModel(msg, arg); return `已切换模型：${model.provider}/${model.id}`;
      }
      case "thinking": {
        const info = await manager.thinkingInfo(msg);
        if (!arg) {
          const text = `**思考强度：${info.current}**\n可选：${info.levels.join("、")}\n点击按钮切换，或发送 /thinking 强度。`;
          if (buttons) {
            const items = info.levels.map((level) => buttons.issue(sessionKey(msg), "thinking", level, `${level}${level === info.current ? "（当前）" : ""}`));
            await replyCommand(client, msg, text, 1, buttons.keyboard(chunkButtons(items, 2)));
            return null;
          }
          return text;
        }
        return `已切换思考强度：${await manager.setThinking(msg, arg)}`;
      }
      case "remind": {
        if (!scheduler) return "定时任务未初始化。";
        if (!arg || arg === "list") {
          const items = scheduler.list(msg);
          return items.length ? ["**待执行任务**", ...items.map((item) => `${item.id}｜${new Date(item.at).toLocaleString("zh-CN")}｜${item.mode === "prompt" ? "任务" : "提醒"}｜${item.repeat}｜${item.text}`)].join("\n") : "暂无待执行任务。";
        }
        if (arg.startsWith("cancel ")) return scheduler.cancel(arg.slice(7).trim(), msg) ? "已取消定时任务。" : "未找到该任务。";
        if (arg.startsWith("pause ")) return scheduler.setPaused(arg.slice(6).trim(), msg, true) ? "已暂停定时任务。" : "未找到该任务。";
        if (arg.startsWith("resume ")) return scheduler.setPaused(arg.slice(7).trim(), msg, false) ? "已恢复定时任务。" : "未找到该任务。";
        let schedule = arg;
        let repeat: Reminder["repeat"] = "none";
        let intervalSec: number | undefined;
        const repeatMatch = schedule.match(/\s+repeat:(daily|weekly|monthly|interval)(?::(\d+))?\s*$/);
        if (repeatMatch) {
          repeat = repeatMatch[1] as Reminder["repeat"];
          if (repeat === "interval") { intervalSec = Number(repeatMatch[2]); if (!intervalSec || intervalSec < 60) return "interval 周期必须提供至少 60 秒，例如 repeat:interval:3600"; }
          schedule = schedule.slice(0, repeatMatch.index).trim();
        }
        const match = schedule.match(/^(\S+)\s+([\s\S]+)$/);
        const at = match ? parseReminderTime(match[1]) : undefined;
        if (!match || !at) return "格式：/remind 30m 提醒内容；/remind 明天 09:00 提醒内容；/remind 2026-12-10 09:00 提醒内容";
        const reminder = scheduler.add({ kind: msg.kind, conversationOpenid: msg.conversationOpenid, authorOpenid: msg.authorOpenid, text: match[2], at, repeat, intervalSec });
        return `已创建提醒 ${reminder.id}：${new Date(at).toLocaleString("zh-CN")}｜周期：${repeat}`;
      }
      case "actions": {
        if (!buttons) return "当前会话不支持按钮。";
        await replyCommand(client, msg, "**快捷操作**", 1, quickActionKeyboard(msg, buttons));
        return null;
      }
      case "workspace": {
        if (!arg) return `当前工作区：${(await manager.status(msg)).workspace}\n发送 /workspace /绝对路径 切换，下一条消息生效。`;
        return `工作区将在下一条消息生效：${await manager.setWorkspace(msg, arg)}`;
      }
      case "stop": return await manager.stopCurrent(msg) ? "已停止当前生成。" : "当前没有正在进行的生成。";
      case "recall": {
        const confirmed = /^confirm\s+/.test(arg);
        const requested = confirmed ? arg.replace(/^confirm\s+/, "").trim() : arg.trim();
        if (msg.kind === "group" && requested && !client.wasSent(msg, requested)) {
          if (!config.groupAdminTools) return "撤回其他成员消息需先在私聊开启 groupAdminTools，并确保机器人已获群管理员授权。";
          if (!confirmed) return "撤回成员消息可能影响群聊，请二次确认：/recall confirm <消息ID>";
        }
        const id = await client.recall(msg, requested || undefined);
        return `已撤回消息：${id}`;
      }
      case "group": {
        const [sub = "status", ...rest] = arg.split(/\s+/);
        const groupOpenid = resolveGroupOpenid(config.allowedGroupOpenids, rest[0], msg.kind === "group" ? msg.conversationOpenid : undefined);
        if (sub === "info") return JSON.stringify(await client.getGroupInfo(groupOpenid), null, 2);
        if (sub === "announces") return JSON.stringify(await client.getGroupAnnouncements(groupOpenid, rest[1] || "", Number(rest[2]) || 10), null, 2);
        if (sub === "members") return JSON.stringify(await client.getGroupMembers(groupOpenid, rest[1] || ""), null, 2);
        if (sub === "state" || sub === "status") {
          const state = await client.getGroupBotState(groupOpenid);
          const local = new GroupStateStore().get(groupOpenid);
          return [`群：${groupOpenid}`, `角色：${state.member_role || "未知"}`, `主动消息：${state.allow_proactive_msg ? "允许" : "禁止"}`, `接收范围：${state.recv_msg_setting || "未知"}`, `管理员权限：${JSON.stringify(state.admin_permissions || [])}`, local ? `最近事件：${local.type}（${local.timestamp || local.updatedAt}）` : "暂无本地状态事件"].join("\n");
        }
        return "用法：/group status | /group info | /group announces [cursor] [limit] | /group members [cursor]";
      }
      case "layout": {
        if (msg.kind !== "c2c") return "/layout 仅限与机器人私聊使用。";
        const mode = arg.toLowerCase();
        if (!mode) return `当前排版：${config.replyLayout}`;
        if (!["auto", "mobile", "desktop", "text", "markdown"].includes(mode)) return "用法：/layout auto|mobile|desktop|text|markdown";
        return updateRuntimeConfig(`replyLayout ${mode}`, config, msg);
      }
      case "stream": {
        if (msg.kind !== "c2c") return "/stream 仅限与机器人私聊使用。";
        const mode = arg.toLowerCase();
        if (!mode || mode === "status") return `官方流式回复：${config.streamReplies ? "开启" : "关闭"}（实验性，可能失败）。`;
        if (!["on", "off", "true", "false"].includes(mode)) return "用法：/stream on | /stream off | /stream status";
        return updateRuntimeConfig(`streamReplies ${mode === "on" || mode === "true"}`, config, msg);
      }
      case "config": return await updateRuntimeConfig(input.slice("config".length).trim(), config, msg);
      case "logs": return formatLogs(arg);
      case "start": return formatStart(await startDaemon());
      case "restart": {
        await client.reply(msg, "正在重启 QQ 后台...", 1).catch(() => {});
        setTimeout(() => requestRestart().catch(() => {}), 100);
        return null;
      }
      default: {
        if (onPromptTemplate) {
          const expanded = await manager.expandPromptTemplate(msg, `/${input}`);
          if (expanded) {
            logEvent("message.prompt_template", { messageId: msg.messageId, name: expanded.template.name, path: expanded.template.filePath });
            await onPromptTemplate(expanded);
            return null;
          }
        }
        return "未知命令。使用 /commands 查看桥接命令，或发送 /prompts 查看 Pi 模板。";
      }
    }
  } catch (error) {
    logEvent("message.command_failed", { input, error: error instanceof Error ? error.message : String(error) });
    return `命令失败：${error instanceof Error ? error.message : String(error)}`;
  }
}

function chunkButtons<T>(items: T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}

function quickActionKeyboard(msg: QqInbound, buttons: CommandButtons) {
  const key = sessionKey(msg);
  return buttons.keyboard([
    [buttons.issue(key, "continue", "", "继续"), buttons.issue(key, "stop", "", "停止")],
    [buttons.issue(key, "new", "", "新会话"), buttons.issue(key, "status", "", "状态")],
  ]);
}

function formRequest(text: string): { question: string; options: string[]; validation?: { type: string; pattern?: string } } {
  if (/邮箱|email/i.test(text)) return { question: "请输入邮箱地址", options: [], validation: { type: "email" } };
  if (/手机号|phone/i.test(text)) return { question: "请输入手机号", options: [], validation: { type: "regex", pattern: "^1\\d{10}$" } };
  if (/数字|number/i.test(text)) return { question: "请输入数字", options: [], validation: { type: "number" } };
  return { question: "你希望我接下来帮你做什么？", options: ["写或修改文章", "处理文档/表格/PPT", "查询资料或解答问题", "其他（请补充）"] };
}

async function replyCommand(client: QqClient, msg: QqInbound, text: string, seq = 1, keyboard?: ReturnType<CommandButtons["keyboard"]>, markdown = true) {
  try { await client.reply(msg, markdownForQq(text), seq, keyboard, markdown); }
  catch (error) {
    if (!msg.interactionId) throw error;
    logEvent("message.interaction_reply_fallback", { interactionId: msg.interactionId, error: error instanceof Error ? error.message : String(error) });
    await client.reply({ ...msg, messageId: "", interactionId: undefined }, markdownForQq(text), seq, keyboard, markdown);
  }
}

export function formatHelp(config: BridgeConfig) {
  return ["**会话与模型**",
    "/new - 新建当前 QQ 会话对应的 Pi 会话",
    "/name [名称] - 查看或设置当前会话名称",
    "/resume - 列出历史会话；/resume 编号 - 恢复会话；/resume page 2 - 翻页",
    "/search 关键词 - 搜索历史会话",
    "/model - 列出模型；/model 编号或provider/model - 切换模型",
    "/thinking - 查看思考强度；/thinking 强度 - 切换",
    "/workspace - 查看工作区；/workspace /绝对路径 - 下一条消息生效",
    "/status - 查看连接、工作区、模型、思考强度和上下文",
    "/usage - 查看会话 Token、工具调用和累计费用",
    "/stop - 停止当前生成，不停止后台",
    "/recall - 撤回上一条机器人消息；/recall 消息ID - 撤回指定消息",
    "/group - 查看群状态、基本信息、公告或成员列表",
    "/remind - 查看提醒；/remind 时间 内容 - 创建提醒；/remind cancel 编号 - 取消",
    "/actions - 显示继续、停止、新会话、状态快捷按钮",
    "/form [邮箱|手机号|数字] - 打开对应校验表单；无参数显示快捷选项",
    "",
    "**配置与帮助**",
    "/config - 查看运行时配置（仅私聊）",
    "/stream on|off|status - 开关官方实验性流式回复（仅私聊）",
    "/layout auto|mobile|desktop|text|markdown - 切换回复排版（仅私聊）",
    "/config <key> <value> - 修改配置（仅私聊）",
    "/config clear [key|all] - 清除运行时覆盖（仅私聊）",
    "/commands - 查看完整命令列表；/help 同义",
    "/skills - 列出当前 QQ 会话继承的全局共享技能",
    "/prompts - 刷新并列出 Pi Prompt Templates；/模板名 参数 - 执行对应模板",
    "",
    "**桥接管理**",
    "/logs [行数] - 查看最近日志",
    "/start - 启动 QQ 后台",
    "/restart - 重启 QQ 后台"].join("\n");
}

export function formatStatus(config: BridgeConfig) {
  const status = daemonStatusSync();
  const lines = [
    `**QQ 后台**：${status.state}｜${serviceLabel(status.service.backend)}：${status.service.installed ? "已安装" : "未安装"}`,
    `**AppID**：${config.appId}｜环境：${config.sandbox ? "沙箱" : "正式"}`,
    `**授权**：用户 ${config.allowedUserOpenids.length}｜群 ${config.allowedGroupOpenids.length}`,
    `**群聊**：${config.groupReplyMode === "all" ? "全量回复" : "仅 @ 回复"}｜上下文 ${config.groupContextEnabled ? "开启" : "关闭"}｜被动回复上限 ${config.groupPassiveReplyLimit}`,
    `**工具**：\n• 文件：read、grep、find、ls\n• 执行：bash、edit、write\n• 联网：web_search、source_check、fetch_content、get_search_content、web_enable\n• 其他：todo、Plannotator、ask_user_question、skill_exec、qq_send_file、qq_send_media、qq_speak、qq_remind`,
    `**回复格式**：${config.replyFormat === "markdown" ? "Markdown" : "纯文本"}`,
    `**单聊流式**：${config.streamReplies ? "开启" : "关闭"}`,
    `**快捷按钮**：${config.quickActions ? "每次显示" : "按需 /actions"}`,
  ];
  if (status.gateway?.qq.lastError) lines.push(`最近错误: ${status.gateway.qq.lastError}`);
  return lines.join("\n");
}

async function updateRuntimeConfig(args: string, config: BridgeConfig, msg: QqInbound): Promise<string> {
  if (msg.kind !== "c2c") return "/config 仅限与机器人私聊使用。";
  const runtime = readRuntimeState();
  const previous = readRuntimeState();
  if (!args) return ["运行时配置（私聊）：", ...Object.keys(runtime.config).length ? Object.entries(runtime.config).map(([key, value]) => `${key} = ${JSON.stringify(value)}`) : ["无覆盖，全部使用 config.json"], `会话工作区覆盖: ${Object.keys(runtime.workspaces).length} 项`, "可修改：allowedUserOpenids、allowedGroupOpenids、allowedTools、workspace、promptTimeoutSec、watchdogSec、progressNotifySec、maxQueuedMessages、maxReplyChunks、replyFormat、streamReplies、quickActions、userTools、groupTools、denyTools、dangerousConfirm、groupReplyMode、groupContextEnabled、groupContextLimit、groupMemberEvents、groupAdminTools、groupPassiveReplyLimit、groupAttachmentCacheEnabled、groupAttachmentCacheTtlSec、groupAttachmentCacheMaxMb"].join("\n");
  const sceneKeys = new Set(["streamReplies", "replyLayout", "progressNotifySec", "maxReplyChunks", "quickActions"]);
  const [key, ...parts] = args.split(/\s+/);
  const value = parts.join(" ");
  if (key === "clear") {
    if (!value || value === "all") runtime.config = {};
    else {
      if (!(value in runtime.config)) return `没有运行时覆盖：${value}`;
      delete (runtime.config as Record<string, unknown>)[value];
      if (sceneKeys.has(value) && runtime.config.scenes?.[msg.kind]) {
        const scene = runtime.config.scenes[msg.kind];
        if (scene) delete scene[value as keyof typeof scene];
      }
    }
    writeRuntimeState(runtime); Object.assign(config, loadConfig()!); return "已清除运行时配置覆盖。";
  }
  const allowed = new Set(["allowedUserOpenids", "allowedGroupOpenids", "allowedTools", "workspace", "promptTimeoutSec", "watchdogSec", "progressNotifySec", "maxQueuedMessages", "maxReplyChunks", "replyFormat", "replyLayout", "streamReplies", "quickActions", "userTools", "groupTools", "denyTools", "dangerousConfirm", "quoteReplies", "verifyMarkdownImages", "allowMentionAll", "groupReplyMode", "groupContextEnabled", "groupContextLimit", "groupMemberEvents", "groupAdminTools", "groupPassiveReplyLimit", "groupAttachmentCacheEnabled", "groupAttachmentCacheTtlSec", "groupAttachmentCacheMaxMb"]);
  if (!allowed.has(key)) return `不支持的配置项：${key}`;
  if (!value) return `请提供值，例如 /config ${key} ...`;
  let parsed: unknown = value;
  if (["allowedUserOpenids", "allowedGroupOpenids", "allowedTools"].includes(key)) {
    try { parsed = value.startsWith("[") ? JSON.parse(value) : value.split(",").map((item) => item.trim()).filter(Boolean); }
    catch { return "列表格式错误，请使用逗号分隔或 JSON 数组。"; }
    if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) return "列表必须是字符串数组。";
    if (key === "allowedTools") {
      const permitted = new Set([...READ_ONLY_TOOLS, "bash", "edit", "write", "web_search", "source_check", "fetch_content", "get_search_content", "web_enable", "todo", "plannotator_mark_done", "plannotator_submit_plan", "ask_user_question"]);
      if (parsed.some((item) => !permitted.has(item))) return "QQ 远程配置只允许已授权工具；当前开放读、写、Bash、联网、Todo、Plannotator 和提问工具。";
    }
  } else if (key === "workspace") {
    if (!isAbsolute(value)) return "工作区必须使用绝对路径。";
    if (!existsSync(value) || !statSync(value).isDirectory()) return "工作区目录不存在或不是文件夹。";
  } else if (key === "replyFormat") {
    if (value !== "markdown" && value !== "text") return "replyFormat 只能是 markdown 或 text。";
    parsed = value;
  } else if (key === "replyLayout") {
    if (!["auto", "mobile", "desktop", "text", "markdown"].includes(value)) return "replyLayout 只能是 auto、mobile、desktop、text 或 markdown。";
    parsed = value;
  } else if (key === "streamReplies") {
    if (value !== "true" && value !== "false") return "streamReplies 只能是 true 或 false。";
    parsed = value === "true";
  } else if (key === "quickActions") {
    if (value !== "true" && value !== "false") return "quickActions 只能是 true 或 false。";
    parsed = value === "true";
  } else if (key === "userTools" || key === "groupTools") {
    try { parsed = JSON.parse(value); } catch { return "工具策略必须是 JSON 对象，例如 {\"openid\":[\"read\",\"bash\"]}"; }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.values(parsed as Record<string, unknown>).some((item) => !Array.isArray(item) || item.some((tool) => typeof tool !== "string"))) return "工具策略必须是 OpenID 到工具数组的 JSON 对象";
  } else if (key === "denyTools") {
    parsed = value.startsWith("[") ? JSON.parse(value) : value.split(",").map((item) => item.trim()).filter(Boolean);
    if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) return "denyTools 必须是工具名数组";
  } else if (key === "dangerousConfirm") {
    if (value !== "true" && value !== "false") return "dangerousConfirm 只能是 true 或 false。";
    parsed = value === "true";
  } else if (key === "quoteReplies") {
    if (value !== "true" && value !== "false") return "quoteReplies 只能是 true 或 false。";
    parsed = value === "true";
  } else if (key === "verifyMarkdownImages") {
    if (value !== "true" && value !== "false") return "verifyMarkdownImages 只能是 true 或 false。";
    parsed = value === "true";
  } else if (key === "groupReplyMode") {
    if (value !== "mention" && value !== "all") return "groupReplyMode 只能是 mention 或 all。";
    parsed = value;
  } else if (["groupContextEnabled", "groupMemberEvents", "groupAdminTools", "groupAttachmentCacheEnabled"].includes(key)) {
    if (value !== "true" && value !== "false") return `${key} 只能是 true 或 false。`;
    parsed = value === "true";
  } else if (key === "allowMentionAll") {
    if (value !== "true" && value !== "false") return "allowMentionAll 只能是 true 或 false。";
    parsed = value === "true";
  } else if (key === "groupAttachmentCacheTtlSec") {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 60 || n > 604800) return "groupAttachmentCacheTtlSec 需在 60-604800 秒之间。";
    parsed = n;
  } else if (key === "groupAttachmentCacheMaxMb") {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 16 || n > 4096) return "groupAttachmentCacheMaxMb 需在 16-4096 MB 之间。";
    parsed = n;
  } else {
    const n = Number(value); if (!Number.isFinite(n)) return "配置值必须是数字。"; parsed = n;
  }
  (runtime.config as Record<string, unknown>)[key] = parsed;
  if (sceneKeys.has(key)) {
    runtime.config.scenes ||= {};
    runtime.config.scenes[msg.kind] ||= {};
    (runtime.config.scenes[msg.kind] as Record<string, unknown>)[key] = parsed;
  }
  try { writeRuntimeState(runtime); Object.assign(config, loadConfig()!); }
  catch (error) { writeRuntimeState(previous); Object.assign(config, loadConfig()!); throw error; }
  return `已更新 ${key}，立即生效。`;
}

export function formatLogs(lines = "10") {
  const count = Math.min(20, Math.max(1, parseInt(lines, 10) || 10));
  const events = readRecentEvents(count);
  if (!events.length) return "暂无日志。";
  return events.map((line) => {
        try {
          const data = JSON.parse(line);
          const detail = data.details;
          if (data.event === "connection.status") return `[${data.at.slice(11, 19)}] 连接: ${detail.state}${detail.detail ? ` (${detail.detail})` : ""}`;
          if (data.event === "message.received") return `[${data.at.slice(11, 19)}] 收到消息: ${detail.kind} 长度=${detail.contentLength}`;
          if (data.event === "message.completed") return `[${data.at.slice(11, 19)}] 完成回复: chunks=${detail.chunks}`;
          if (data.event === "message.failed") return `[${data.at.slice(11, 19)}] 失败: ${detail.error}`;
          if (data.event === "message.queue_full") return `[${data.at.slice(11, 19)}] 队列已满，拒绝消息`;
          if (data.event === "message.resume_delivery") return `[${data.at.slice(11, 19)}] 续发回复: chunks=${detail.chunks}`;
          if (data.event === "message.duplicate_ignored") return `[${data.at.slice(11, 19)}] 重复消息已忽略`;
          return `[${data.at.slice(11, 19)}] ${data.event}`;
        } catch { return String(line); }
  }).join("\n");
}

export function daemonStatusSync() {
  try {
        const current = freshGateway() || readGateway();
        const service = serviceInfo();
        return {
          state: current ? (current.owner.status === "connected" ? "connected" : "starting") : "stopped",
          launchAgent: service.installed,
          service,
          gateway: current || readGateway(),
        };
  } catch {
        return { state: "stopped", launchAgent: false, service: serviceInfo(), gateway: null };
  }
}

let activeClient: QqClient | undefined;
let activeManager: ConversationManager | undefined;
let activeScheduler: ReminderScheduler | undefined;
let activeForms: QQFormManager | undefined;
let leaseRetryTimer: ReturnType<typeof setInterval> | undefined;

export default function qqBridge(pi: ExtensionAPI) {
  if (process.env.PI_QQ_CHILD_SESSION === "1" || activeClient) return;
  const daemon = process.env.PI_QQ_DAEMON === "1";
  let loaded: BridgeConfig | null = null;
  let activeCtx: ExtensionContext | undefined;
  const statusKey = "qq-connection";
  const setStatus = (text?: string) => activeCtx?.ui.setStatus(statusKey, text);
  const reload = () => { loaded = loadConfig(); return loaded; };
  qqRuntime.state = "starting"; qqRuntime.lastError = null; qqRuntime.activeSessions = 0; qqRuntime.queuedMessages = 0;

  async function connect(ctx: ExtensionContext) {
    const config = reload();
    if (!config) { setStatus("QQ: 未配置"); return "未配置：请设置 AppID/AppSecret"; }
    stop();
    const conversations = new ConversationManager(config);
    const groupContext = new GroupContextStore();
    const groupState = new GroupStateStore();
    const attachmentCache = new AttachmentCache(undefined, config.groupAttachmentCacheMaxMb * 1024 * 1024, config.groupAttachmentCacheTtlSec);
    conversations.groupContext = groupContext;
    conversations.onWatchdog = () => terminateDescendants(process.pid, "SIGKILL");
    const buttons = new CommandButtons(join(CONFIG_DIR, "buttons.json"));
    const interactionDedupe = new InteractionDedupe(join(CONFIG_DIR, "interactions.json"));
    const streamPolicy = new StreamFallbackPolicy();
    const taskStates = new TaskStateMachine(join(CONFIG_DIR, "tasks.json"));
    const outputQueue = new SerialOutputQueue();
    const taskJournal = new TaskJournal();
    conversations.taskJournal = taskJournal;
    const formStore = new FormStore(join(CONFIG_DIR, "forms.json"));
    const formMailbox = new FormAnswerMailbox(join(CONFIG_DIR, "form-answers.json"));
    const forms = new QQFormManager(formStore, formMailbox);
    conversations.formAnswerMailbox = formMailbox;
    activeForms = forms;
    conversations.formAsk = (msg, question, options, multiple, validation, timeoutSec) => forms.ask(msg, client, buttons, question, options, multiple, conversations.dedupe.nextSeq(msg), () => conversations.dedupe.advance(msg), validation, timeoutSec);
    activeManager = conversations;
    qqRuntime.activeSessions = 0;
    qqRuntime.queuedMessages = 0;
    const client = new QqClient(config);
    activeClient = client;
    conversations.attachmentReader = (url) => client.downloadAttachment(url);
    conversations.groupApi = {
      info: (groupOpenid) => client.getGroupInfo(groupOpenid),
      announcements: (groupOpenid, cursor, limit) => client.getGroupAnnouncements(groupOpenid, cursor, limit),
      botState: (groupOpenid) => client.getGroupBotState(groupOpenid),
      members: (groupOpenid, cursor) => client.getGroupMembers(groupOpenid, cursor),
      member: (groupOpenid, memberOpenid) => client.getGroupMember(groupOpenid, memberOpenid),
    };
    conversations.groupAdminApi = {
      recall: (groupOpenid, messageId) => client.recall(groupTargetFrom({ kind: "group", eventId: "group-admin", messageId: "", authorOpenid: "", conversationOpenid: groupOpenid, content: "", timestamp: "", messageType: 0, messageSeq: "", activeOnly: true, attachments: [] }, groupOpenid), messageId),
      removeMembers: (groupOpenid, memberOpenids) => client.removeGroupMembers(groupOpenid, memberOpenids),
      blacklist: (groupOpenid, cursor, limit) => client.getGroupBlacklist(groupOpenid, cursor, limit),
      blacklistAdd: (groupOpenid, memberOpenids) => client.modifyGroupBlacklist(groupOpenid, "add", memberOpenids),
      blacklistRemove: (groupOpenid, memberOpenids) => client.modifyGroupBlacklist(groupOpenid, "del", memberOpenids),
      muteState: (groupOpenid) => client.getGroupMuteState(groupOpenid),
      mute: (groupOpenid, members) => client.setGroupMemberMute(groupOpenid, members),
      joinRequests: (groupOpenid, cursor, limit) => client.getGroupJoinRequests(groupOpenid, cursor, limit),
      approveJoinRequest: (groupOpenid, memberOpenid, body) => client.approveGroupJoinRequest(groupOpenid, memberOpenid, body),
      approvalStrategies: (cursor, limit) => client.listJoinApprovalStrategies(cursor, limit),
      createApprovalStrategy: (body) => client.createJoinApprovalStrategy(body),
      updateApprovalStrategy: (strategyId, body) => client.updateJoinApprovalStrategy(strategyId, body),
      executeApprovalStrategy: (strategyId) => client.executeJoinApprovalStrategy(strategyId),
      modifyApprovalWhitelist: (strategyId, op, whitelistUsers) => client.modifyJoinApprovalWhitelist(strategyId, op, whitelistUsers),
      deleteApprovalStrategy: (strategyId) => client.deleteJoinApprovalStrategy(strategyId),
    };
    conversations.groupAttachmentText = async (groupOpenid, attachmentId) => {
      const found = groupContext.findAttachment(groupOpenid, attachmentId);
      if (!found) throw new Error("群上下文中不存在该附件，可能已过期或被清理");
      const cacheKey = attachmentCacheKey(groupOpenid, attachmentId, found.attachment.filename, found.attachment.size);
      return prepareAttachments([found.attachment], async (url) => {
        if (config.groupAttachmentCacheEnabled) {
          const cached = await attachmentCache.get(cacheKey);
          if (cached) return cached;
        }
        const downloaded = await client.downloadAttachment(url);
        if (config.groupAttachmentCacheEnabled) await attachmentCache.put(cacheKey, downloaded);
        return downloaded;
      });
    };
    conversations.fileSender = async (msg, path) => {
      const seq = conversations.dedupe.nextSeq(msg);
      await client.sendFile(msg, path, seq);
      conversations.dedupe.advance(msg);
      logEvent("message.file_sent", { messageId: msg.messageId, kind: msg.kind, path });
    };
    conversations.mediaSender = async (msg, path, type) => {
      const seq = conversations.dedupe.nextSeq(msg);
      await client.sendMedia(msg, path, type, seq);
      conversations.dedupe.advance(msg);
      logEvent("message.media_sent", { messageId: msg.messageId, kind: msg.kind, path, type });
    };
    conversations.urlMediaSender = async (msg, url, type) => {
      const seq = conversations.dedupe.nextSeq(msg);
      const messageId = await client.sendMediaFromUrl(msg, url, type, seq);
      conversations.dedupe.advance(msg);
      logEvent("message.url_media_sent", { messageId: msg.messageId, kind: msg.kind, url, type, sentMessageId: messageId });
    };
    conversations.materialUploader = async (path) => {
      const result = await client.uploadMaterialImage(path);
      return { url: result.url, previewUrl: result.previewUrl };
    };
    conversations.cardSender = async (msg, card) => {
      const seq = conversations.dedupe.nextSeq(msg);
      await client.sendTuwenCard(msg, card, seq);
      conversations.dedupe.advance(msg);
    };
    conversations.mentionSender = async (msg, text) => {
      const seq = conversations.dedupe.nextSeq(msg);
      await client.reply(msg, text, seq, undefined, true);
      conversations.dedupe.advance(msg);
    };
    const requireGroupMessageId = (messageId: string | undefined, label: string) => {
      if (!messageId) throw new Error(`${label}未返回 QQ 消息 ID`);
      return messageId;
    };
    conversations.groupSender = async (msg, text) => {
      const messageIds: string[] = [];
      const chunks = chunkMarkdownReply(text);
      for (const chunk of chunks) {
        const messageId = requireGroupMessageId(await client.reply(msg, chunk, 1, undefined, true), "QQ 群文本发送");
        messageIds.push(messageId);
        logEvent("message.group_sent", { sourceEventId: msg.eventId, targetGroupOpenid: msg.conversationOpenid, messageId, chunks: chunks.length });
      }
      return messageIds;
    };
    conversations.groupFileSender = async (msg, path) => {
      const messageId = requireGroupMessageId(await client.sendFile(msg, path, 1), "QQ 群文件发送");
      logEvent("message.group_file_sent", { sourceEventId: msg.eventId, targetGroupOpenid: msg.conversationOpenid, messageId, path });
      return [messageId];
    };
    conversations.groupMediaSender = async (msg, path, type) => {
      const messageId = requireGroupMessageId(await client.sendMedia(msg, path, type, 1), "QQ 群媒体发送");
      logEvent("message.group_media_sent", { sourceEventId: msg.eventId, targetGroupOpenid: msg.conversationOpenid, messageId, path, type });
      return [messageId];
    };
    conversations.groupUrlMediaSender = async (msg, url, type) => {
      const messageId = requireGroupMessageId(await client.sendMediaFromUrl(msg, url, type, 1), "QQ 群 URL 媒体发送");
      logEvent("message.group_url_media_sent", { sourceEventId: msg.eventId, targetGroupOpenid: msg.conversationOpenid, messageId, url, type });
      return [messageId];
    };
    conversations.groupCardSender = async (msg, card) => {
      const messageId = requireGroupMessageId(await client.sendTuwenCard(msg, card, 1), "QQ 群卡片发送");
      logEvent("message.group_card_sent", { sourceEventId: msg.eventId, targetGroupOpenid: msg.conversationOpenid, messageId, title: card.title });
      return [messageId];
    };
    const recoveryNotices = new Map<string, QqInbound>();
    client.on("status", (state, detail) => {
      const labels = { connecting: "连接中", ready: "已连接", disconnected: "已断开", error: "错误" };
      setStatus(`QQ: ${labels[state]}`);
      qqRuntime.state = state;
      qqRuntime.lastError = detail || null;
      qqRuntime.activeSessions = conversations.activeSessions;
      qqRuntime.queuedMessages = conversations.queuedMessages;
      logEvent("connection.status", { state, detail });
      if ((state === "error" || state === "disconnected") && conversations.activeTaskCount > 0) {
        for (const msg of conversations.activeMessageContexts()) recoveryNotices.set(sessionKey(msg), msg);
        logEvent("task.recovery_pending", { count: recoveryNotices.size });
      }
      if (state === "error" && detail) ctx.ui.notify(`QQ 连接重试中：${detail}`, "warning");
      if (state === "ready") {
        for (const entry of taskJournal.interrupted()) if (entry.message) recoveryNotices.set(entry.session, entry.message);
        const notices = [...recoveryNotices.values()];
        recoveryNotices.clear();
        if (notices.length) void (async () => {
          for (const msg of notices) {
            try {
              await client.reply({ ...msg, messageId: "", interactionId: undefined, activeOnly: true }, "QQ 连接已恢复。断线期间任务可能已中断，请发送 /status 查看，或 /new 重新开始。", 1, undefined, false);
              for (const entry of taskJournal.interrupted()) if (entry.messageId === msg.messageId) taskJournal.markNotified(entry.id);
              logEvent("task.recovery_notice", { kind: msg.kind, session: sessionKey(msg) });
            } catch (error) { logEvent("task.recovery_notice_failed", { kind: msg.kind, error: error instanceof Error ? error.message : String(error) }); }
          }
        })();
        ctx.ui.notify("QQ 机器人已连接", "info");
      }
    });
    client.on("unknownUser", (openid, kind) => ctx.ui.notify(`QQ 未授权访问：${kind} ${openid}（可用 /qq allow 授权）`, "warning"));
    const deliver = async (msg: QqInbound, chunks: string[], keyboard?: ReturnType<CommandButtons["keyboard"]>, markdown = config.replyFormat === "markdown") => {
      return outputQueue.run(sessionKey(msg), async () => {
        let seq = conversations.dedupe.nextSeq(msg);
        for (const [index, chunk] of chunks.entries()) {
          const isLast = index === chunks.length - 1;
          try {
            await client.reply(msg, chunk, seq, isLast ? keyboard : undefined, markdown);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (!markdown || !/HTTP 400/.test(message)) throw error;
            logEvent("message.markdown_fallback", { messageId: msg.messageId, error: message });
            await client.reply(msg, chunk, seq, isLast ? keyboard : undefined, false);
          }
          seq = conversations.dedupe.advance(msg);
        }
        qqRuntime.queuedMessages = conversations.queuedMessages;
        logEvent("message.completed", { messageId: msg.messageId, kind: msg.kind, chunks: chunks.length });
      });
    };
    const taskLine = (msg: QqInbound) => {
      const state = taskStates.get(sessionKey(msg));
      if (!state) return `**任务状态**：空闲｜队列：${conversations.queuedMessages}`;
      const elapsed = state.startedAt ? formatElapsed(Date.now() - state.startedAt) : "-";
      return `**任务状态**：${state.phase}｜已用：${elapsed}｜队列：${conversations.queuedMessages}`;
    };
    const handle = async (msg: QqInbound, onSettled?: (ok: boolean) => void) => {
      if (msg.kind === "group" && msg.mentioned === false && config.groupReplyMode === "mention") {
        logEvent("message.group_context_only", { messageId: msg.messageId, groupOpenid: msg.conversationOpenid });
        return "ignored";
      }
      const raw = msg.content.trim();
      const formCommand = /^\/form(?:\s+|$)/i.test(raw);
      const naturalForm = /表单|form/i.test(raw) && !/不要|无需|不用.*表单/i.test(raw);
      if (formCommand || naturalForm) {
        forms.cancelKey(sessionKey(msg));
        const request = formRequest(formCommand ? raw.slice(5).trim() : raw);
        const answers = await forms.ask(msg, client, buttons, request.question, request.options, false, conversations.dedupe.nextSeq(msg), () => conversations.dedupe.advance(msg), request.validation, 120);
        if (!answers.length) { await client.reply(msg, "表单已超时，你可以重新发送。", conversations.dedupe.nextSeq(msg)); return; }
        await handle({ ...msg, content: `我的选择：${answers.join("、")}` });
        return;
      }
      if (!raw.startsWith("/") && await forms.answerText(msg)) return;
      if (!raw.startsWith("/") && forms.answerRestoredText(msg)) {
        await handle({ ...msg, content: "请根据我已提交的表单回答继续处理。" });
        return;
      }
      if (raw.startsWith("/")) {
        const command = raw.slice(1).trim().split(/\s+/)[0]?.toLowerCase();
        if ((command === "stop" || command === "new") && conversations.isBusy(msg)) taskStates.update(sessionKey(msg), "stopping");
        const reply = await handleSlashCommand(raw.slice(1).trim(), config, msg, client, conversations, buttons, scheduler, taskLine(msg), async (expanded) => {
          await handle({ ...msg, content: expanded.text });
        });
        logEvent("message.command", { messageId: msg.messageId, command: raw });
        if (reply !== null) await client.reply(msg, markdownForQq(reply), 1, undefined, true).catch(() => {});
        return;
      }
      logEvent("message.received", { messageId: msg.messageId, kind: msg.kind, authorOpenid: msg.authorOpenid, contentLength: msg.content.length, attachments: msg.attachments?.length || 0 });
      const result = conversations.enqueue(msg, async (text, session, saved, images) => {
        const startedAt = Date.now();
        if (saved) { logEvent("message.resume_delivery", { messageId: msg.messageId, chunks: saved.length }); await deliver(msg, saved); taskJournal.finish(msg, "completed"); return; }
        if (!session) throw new Error("Pi session unavailable");
        const taskKey = sessionKey(msg);
        const sceneConfig = configForScene(config, msg.kind);
        taskStates.start(taskKey, startedAt);
        taskJournal.start(msg, startedAt);
        logEvent("task.started", { messageId: msg.messageId, session: taskKey });
        const useStream = streamingAllowed(msg, sceneConfig, !streamPolicy.canStream());
        let inputTimer: ReturnType<typeof setInterval> | undefined;
        let inputRefreshes = 0;
        const refreshInput = async () => {
          if (!inputNotifyAllowed(msg) || inputRefreshes >= 2) return;
          inputRefreshes++;
          try {
            await client.inputNotify(msg, 60, conversations.dedupe.nextSeq(msg));
            conversations.dedupe.advance(msg);
            logEvent("message.input_notify", { messageId: msg.messageId, refresh: inputRefreshes });
          } catch (error) { logEvent("message.input_notify_failed", { messageId: msg.messageId, error: error instanceof Error ? error.message : String(error) }); }
        };
        if (msg.kind === "c2c") {
          await refreshInput();
          inputTimer = setInterval(() => { void refreshInput(); }, 45_000);
          inputTimer.unref?.();
        }
        let answer: string;
        let streamId: string | undefined;
        let streamIndex = 0;
        let streamBuffer = "";
        let lastStreamContent = "";
        let streamQueue = Promise.resolve();
        let lastStreamAt = 0;
        let streamTimer: ReturnType<typeof setTimeout> | undefined;
        const STREAM_MIN_CHARS = 120;
        const STREAM_MIN_INTERVAL_MS = 600;
        let progressTimer: ReturnType<typeof setTimeout> | undefined;
        let warningTimer: ReturnType<typeof setTimeout> | undefined;
        let progressCount = 0;
        const progressGate = new TaskActivityGate(() => ["running", "stopping"].includes(taskStates.get(taskKey)?.phase || ""));
        const clearTaskTimers = () => {
          progressGate.cancel();
          if (progressTimer) clearTimeout(progressTimer);
          if (warningTimer) clearTimeout(warningTimer);
          progressTimer = undefined; warningTimer = undefined;
        };
        const scheduleProgress = () => {
          if (sceneConfig.progressNotifySec <= 0) return;
          const delaySec = progressCount === 0 ? Math.min(30, sceneConfig.progressNotifySec) : sceneConfig.progressNotifySec;
          progressTimer = setTimeout(() => {
            if (!progressGate.canSend) return;
            const elapsed = formatElapsed(Date.now() - startedAt);
            void outputQueue.run(taskKey, async () => {
              if (!progressGate.canSend) return;
              logEvent("task.progress", { messageId: msg.messageId, elapsedMs: Date.now() - startedAt, intervalSec: delaySec });
              await client.reply(msg, `仍在处理中（已用 ${elapsed}）……`, conversations.dedupe.nextSeq(msg), undefined, false);
              conversations.dedupe.advance(msg);
            }).catch((error) => logEvent("task.progress_failed", { messageId: msg.messageId, error: error instanceof Error ? error.message : String(error) }));
            progressCount++;
            scheduleProgress();
          }, delaySec * 1000);
          progressTimer.unref?.();
        };
        scheduleProgress();
        if (config.promptTimeoutSec > 35) {
          warningTimer = setTimeout(() => {
            if (!progressGate.canSend) return;
            void outputQueue.run(taskKey, async () => {
              if (!progressGate.canSend) return;
              logEvent("task.timeout_warning", { messageId: msg.messageId });
              await client.reply(msg, "即将超时（约 30 秒），可发送 /stop 停止。", conversations.dedupe.nextSeq(msg), undefined, false);
              conversations.dedupe.advance(msg);
            }).catch(() => {});
          }, (config.promptTimeoutSec - 30) * 1000);
          warningTimer.unref?.();
        }
        const flushStream = (final = false): Promise<void> => {
          streamQueue = streamQueue.catch(() => {}).then(async () => {
            if (!streamBuffer) return;
            const content = markdownForQq(streamBuffer);
            if (!final && content === lastStreamContent) return;
            const index = streamIndex;
            streamId = await client.streamReply(msg, content, index, conversations.dedupe.nextSeq(msg), streamId, final ? 10 : 1);
            streamIndex++;
            lastStreamContent = content;
            lastStreamAt = Date.now();
            logEvent("message.stream_chunk", { messageId: msg.messageId, index, final, length: content.length });
          });
          return streamQueue;
        };
        const executeStartedAt = Date.now();
        try {
          answer = await conversations.execute(text, session, msg, images, useStream ? (delta) => {
            streamBuffer += delta;
            if (streamBuffer.length - lastStreamContent.length < STREAM_MIN_CHARS || streamTimer) return;
            const delay = Math.max(0, STREAM_MIN_INTERVAL_MS - (Date.now() - lastStreamAt));
            streamTimer = setTimeout(() => {
              streamTimer = undefined;
              void flushStream().catch((error) => logEvent("message.stream_update_failed", { messageId: msg.messageId, error: error instanceof Error ? error.message : String(error) }));
            }, delay);
            streamTimer.unref?.();
          } : undefined);
        } catch (error) {
          const phase = taskStates.get(taskKey)?.phase === "stopping" ? "stopped" : "failed";
          taskStates.update(taskKey, phase);
          if (phase === "stopped") taskJournal.finish(msg, "stopped");
          else taskJournal.finish(msg, "failed", error instanceof Error ? error.message : String(error));
          logEvent(phase === "stopped" ? "task.stopped" : "task.failed", { messageId: msg.messageId, error: error instanceof Error ? error.message : String(error) });
          throw error;
        } finally {
          clearTaskTimers();
          if (inputTimer) clearInterval(inputTimer);
          if (streamTimer) clearTimeout(streamTimer);
        }
        await outputQueue.run(taskKey, async () => {});
        logEvent("message.model_completed", { messageId: msg.messageId, durationMs: Date.now() - executeStartedAt, totalDurationMs: Date.now() - startedAt });
        let fallbackPlainText = false;
        if (useStream) {
          if (!streamBuffer) streamBuffer = answer;
          let streamError: unknown;
          try { await flushStream(true); }
          catch (error) { streamError = error; }
          conversations.dedupe.advance(msg);
          if (streamError) {
            fallbackPlainText = true;
            const policy = streamPolicy.failure();
            let recalled = !streamId;
            let recallDisabled = false;
            if (streamId && streamPolicy.canRecall()) {
              recalled = await client.recallStream(msg, streamId);
              if (recalled) streamPolicy.recallSuccess();
              else recallDisabled = streamPolicy.recallFailure().disabled;
            } else if (streamId) recallDisabled = true;
            logEvent("message.stream_failed", { messageId: msg.messageId, error: streamError instanceof Error ? streamError.message : String(streamError), streamId, recalled, recallDisabled, streamingDisabled: policy.disabled, disabledUntil: policy.disabled ? new Date(policy.disabledUntil).toISOString() : undefined });
            if (!recalled) {
              await outputQueue.run(taskKey, async () => {
                const noticeSeq = conversations.dedupe.nextSeq(msg);
                await client.reply(msg, STREAM_FALLBACK_NOTICE, noticeSeq, undefined, false);
                conversations.dedupe.advance(msg);
              }).catch((error) => logEvent("message.stream_notice_failed", { messageId: msg.messageId, error: error instanceof Error ? error.message : String(error) }));
            }
          } else {
            streamPolicy.success();
            if (sceneConfig.quickActions) {
              await outputQueue.run(taskKey, async () => {
                const keyboard = quickActionKeyboard(msg, buttons);
                await client.reply(msg, "快捷操作", conversations.dedupe.nextSeq(msg), keyboard, true);
                conversations.dedupe.advance(msg);
              });
            }
            logEvent("message.stream_completed", { messageId: msg.messageId, chunks: streamIndex });
            taskStates.update(taskKey, "completed");
            taskJournal.finish(msg, "completed");
            logEvent("task.completed", { messageId: msg.messageId, durationMs: Date.now() - startedAt });
            return;
          }
        }
        const rendered = fallbackPlainText ? { chunks: chunkReply(answer), markdown: false, decision: { mode: "text" as LayoutMode, markdown: false, reason: "stream-fallback" } } : renderLayout(answer, sceneConfig.replyLayout);
        const allChunks = rendered.chunks;
        const chunks = allChunks.slice(0, sceneConfig.maxReplyChunks);
        if (allChunks.length > chunks.length && chunks[0]) chunks[chunks.length - 1] += "\n（内容较长，已截断）";
        conversations.dedupe.checkpointAnswer(msg, chunks);
        logEvent("message.layout", { messageId: msg.messageId, mode: rendered.decision.mode, markdown: rendered.markdown, reason: rendered.decision.reason, chunks: chunks.length });
        await deliver(msg, chunks, fallbackPlainText ? undefined : sceneConfig.quickActions ? quickActionKeyboard(msg, buttons) : undefined, !fallbackPlainText && rendered.markdown);
        taskStates.update(taskKey, "completed");
        taskJournal.finish(msg, "completed");
        logEvent("task.completed", { messageId: msg.messageId, durationMs: Date.now() - startedAt });
      }, async (message) => {
        qqRuntime.queuedMessages = conversations.queuedMessages;
        const taskKey = sessionKey(msg);
        const timeout = /处理超时|长时间无进展/.test(message);
        const clean = timeout ? message : `处理失败：${message}`;
        taskStates.update(taskKey, "failed");
        taskJournal.finish(msg, "failed", message);
        logEvent("message.failed", { messageId: msg.messageId, error: message, hasCheckpoint: conversations.dedupe.hasAnswer(msg), timeout });
        if (conversations.dedupe.hasAnswer(msg)) { ctx.ui.notify(message, "error"); return; }
        const text = timeout ? `${clean}\n发送任意消息继续，或输入 /new 重新开始。` : clean;
        await outputQueue.run(taskKey, async () => {
          await client.reply(msg, text.slice(0, 1800), conversations.dedupe.nextSeq(msg), undefined, false);
          conversations.dedupe.advance(msg);
        }).catch(() => {});
      }, onSettled, async (firstDeferred) => {
        if (!firstDeferred) return;
        await outputQueue.run(sessionKey(msg), async () => {
          await client.reply(msg, "当前 Pi 会话正由其他客户端使用，消息已排队，释放后会自动处理。", conversations.dedupe.nextSeq(msg), undefined, false);
          conversations.dedupe.advance(msg);
        }).catch(() => {});
      });
      if (result === "busy") {
        logEvent("message.queue_full", { messageId: msg.messageId });
        void client.reply(msg, "当前待处理消息较多，请稍后再发。", 1).catch(() => {});
      }
      if (result === "duplicate") logEvent("message.duplicate_ignored", { messageId: msg.messageId });
      qqRuntime.activeSessions = conversations.activeSessions;
      qqRuntime.queuedMessages = conversations.queuedMessages;
      return result;
    };
    const scheduler = new ReminderScheduler(async (reminder) => {
      const scheduled = reminderInbound(reminder);
      if (reminder.mode === "prompt") {
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          const finish = (ok: boolean) => {
            if (settled) return;
            settled = true;
            if (ok) resolve();
            else reject(new Error("定时任务执行或发送失败"));
          };
          void handle(scheduled, finish).then((result) => {
            if (result !== "queued") finish(false);
          }).catch(() => finish(false));
        });
        return;
      }
      try { await client.reply(scheduled, `⏰ 提醒：${reminder.text}`, 1, undefined, true); }
      catch (error) {
        if (reminder.kind === "group") await client.reply({ ...scheduled, kind: "c2c", conversationOpenid: reminder.authorOpenid }, `⏰ 群提醒发送失败，已转为私聊：${reminder.text}`, 1, undefined, true);
        else throw error;
      }
    });
    conversations.reminderScheduler = scheduler;
    activeScheduler = scheduler;
    scheduler.start();
    client.on("groupContext", (msg) => {
      if (!config.groupContextEnabled) return;
      groupContext.add(msg, config.groupContextLimit);
      logEvent("group.context_saved", { messageId: msg.messageId, groupOpenid: msg.conversationOpenid, attachments: msg.attachments.length });
    });
    client.on("groupEvent", (event) => {
      groupState.apply(event);
      logEvent("group.state_changed", { type: event.type, groupOpenid: event.groupOpenid });
      if (["GROUP_BOT_PROACTIVE_MSG_CHANGE", "GROUP_BOT_RECV_SCOPE_CHANGE", "GROUP_BOT_PERMISSION_CHANGE", "GROUP_MEMBER_ROLE_CHANGE", "GROUP_ADD_ROBOT", "GROUP_DEL_ROBOT"].includes(event.type)) {
        ctx.ui.notify(`QQ 群状态变更：${event.type}`, "info");
      }
    });
    client.on("message", handle);
    client.on("interaction", async (interaction) => {
      const msg: QqInbound = {
        kind: interaction.kind, eventId: interaction.eventId, messageId: interaction.eventId,
        authorOpenid: interaction.authorOpenid, conversationOpenid: interaction.conversationOpenid,
        content: "", timestamp: interaction.timestamp, messageType: 0, messageSeq: "", interactionId: interaction.eventId, attachments: [],
      };
      if (interaction.type === 11 || interaction.type === 12) {
        void client.respondInteraction(interaction.id, 0).catch((error) => logEvent("message.interaction_ack_failed", { interactionId: interaction.id, error: error instanceof Error ? error.message : String(error) }));
      }
      if (!interactionDedupe.claim(interaction.id)) {
        logEvent("message.interaction_duplicate", { interactionId: interaction.id, type: interaction.type });
        return;
      }
      logEvent("message.interaction", { interactionId: interaction.id, type: interaction.type, featureId: interaction.featureId, feedbackOpt: interaction.feedbackOpt, checked: interaction.checked, action: interaction.action, authorizeScope: interaction.authorizeScope });
      if (interaction.type === 13) return;
      if (interaction.type === 14) {
        const reply = await handleSlashCommand("new", config, msg, client, conversations, buttons, scheduler);
        if (reply) await replyCommand(client, msg, reply).catch(() => {});
        return;
      }
      if ([15, 16, 18, 19].includes(interaction.type)) return;
      if (interaction.type === 12) {
        const command = String(interaction.featureId || interaction.buttonData || "").replace(/^\//, "");
        if (!command) { await client.reply(msg, "快捷菜单未绑定命令。", 1).catch(() => {}); return; }
        const reply = await handleSlashCommand(command, config, msg, client, conversations, buttons, scheduler, undefined, async (expanded) => {
          await handle({ ...msg, content: expanded.text, attachments: [] });
        });
        if (reply) await replyCommand(client, msg, reply).catch(() => {});
        return;
      }
      const choice = buttons.consume(interaction.buttonData, sessionKey(msg));
      if (!choice) {
        if (forms.answerRaw(sessionKey(msg), interaction.buttonData)) return;
        await replyCommand(client, msg, "按钮已过期或无效，请重新发送 /model、/thinking 或 /resume；也可以直接发送对应文字命令。", 1).catch((error) => logEvent("message.interaction_reply_failed", { interactionId: interaction.id, error: error instanceof Error ? error.message : String(error) }));
        return;
      }
      if (choice.action === "answer") {
        const answered = forms.answer(sessionKey(msg), choice.value);
        if (answered) return;
        await replyCommand(client, msg, "表单已过期，请重新发送 /form 或直接回复文字。", 1).catch(() => {});
        return;
      }
      if (choice.action === "continue") {
        await handle({ ...msg, messageId: interaction.eventId, content: "请继续", attachments: [] });
        return;
      }
      const reply = await handleSlashCommand(`${choice.action} ${choice.value}`, config, msg, client, conversations, buttons, scheduler);
      if (reply) await replyCommand(client, msg, reply).catch((error) => logEvent("message.interaction_reply_failed", { interactionId: interaction.id, error: error instanceof Error ? error.message : String(error) }));
    });
    client.start();
    const retryLeaseBlocked = () => { for (const pending of conversations.dedupe.pendingLeaseBlocked()) void handle(pending); };
    leaseRetryTimer = setInterval(retryLeaseBlocked, 15_000);
    leaseRetryTimer.unref?.();
    retryLeaseBlocked();
    for (const pending of conversations.dedupe.pendingDeliveries()) handle(pending.msg);
    return config.sandbox ? "QQ 沙箱连接已启动" : "QQ 正式连接已启动";
  }

  function stop(ctx?: ExtensionContext) {
    if (leaseRetryTimer) clearInterval(leaseRetryTimer); leaseRetryTimer = undefined;
    activeClient?.stop(); activeClient = undefined;
    activeScheduler?.stop(); activeScheduler = undefined;
    activeForms?.clear(); activeForms = undefined;
    activeManager?.stop(); activeManager = undefined;
    qqRuntime.state = "disconnected";
    setStatus("QQ: 已停止");
    ctx?.ui.notify("QQ 已停止", "info");
  }

  async function refresh(ctx: ExtensionContext) {
    if (daemon) return;
    const status = await daemonStatus();
    setStatus(status.state === "connected" ? "QQ: 后台已连接" : status.state === "starting" ? "QQ: 后台启动中" : "QQ: 后台已停止");
  }

  pi.on("session_start", async (_event, ctx) => {
    activeCtx = ctx;
    const config = reload();
    if (!config) { setStatus("QQ: 未配置"); return; }
    if (daemon) await connect(ctx);
    else await refresh(ctx);
  });
  pi.on("session_shutdown", () => { if (daemon) stop(); activeCtx = undefined; });

  function requireConfig(ctx: ExtensionCommandContext): BridgeConfig {
    const config = reload();
    if (!config) throw new Error("QQ 未配置");
    return config;
  }

  async function dispatch(args: string, ctx: ExtensionCommandContext): Promise<string> {
    const [action = "status", value = ""] = args.trim().split(/\s+/);
    if (action === "status") {
      const status = await daemonStatus();
      const config = reload();
      if (!config) return "QQ: 未配置";
      return [`QQ 后台: ${status.state}｜${serviceLabel(status.service.backend)}: ${status.service.installed ? "已安装" : "未安装"}`,
        `AppID: ${config.appId}｜环境: ${config.sandbox ? "沙箱" : "正式"}`,
        `授权用户: ${config.allowedUserOpenids.length}｜授权群: ${config.allowedGroupOpenids.length}`,
        `工具: ${config.allowedTools.join(", ") || "无"}`, `工作区: ${config.workspace}`,
        status.gateway?.qq.lastError ? `最近错误: ${status.gateway.qq.lastError}` : ""].filter(Boolean).join("\n");
    }
    if (action === "start") return daemon ? await connect(ctx) : formatStart(await startDaemon());
    if (action === "stop") {
      if (daemon) { stop(ctx); return "QQ 已停止"; }
      return formatStop(await stopDaemon());
    }
    if (action === "restart") return daemon ? "后台模式请使用 qqctl restart 或系统服务管理器重启" : formatStart(await restartDaemon());
    if (action === "install") { await setAutostart(true); const config = requireConfig(ctx); config.autoStart = true; saveConfig(config); return `已安装并启动 ${serviceLabel(serviceInfo().backend)}`; }
    if (action === "uninstall") { await setAutostart(false); await stopDaemon(); const config = requireConfig(ctx); config.autoStart = false; saveConfig(config); return `已停止并卸载 ${serviceLabel(serviceInfo().backend)}`; }
    if (action === "logs") return `日志目录：${CONFIG_DIR}/logs`;
    if (action === "doctor") {
      const status = await daemonStatus();
      return [`后台进程: ${status.state}`, `${serviceLabel(status.service.backend)}: ${status.service.installed ? "已安装" : "未安装"}`,
        `心跳: ${status.gateway?.owner.heartbeatAt || "无"}`, `QQ: ${status.gateway?.qq.ready ? "已连接" : "未连接"}`,
        `最近错误: ${status.gateway?.qq.lastError || "无"}`].join("\n");
    }
    const config = requireConfig(ctx);
    if (["allow-user", "deny-user", "allow-group", "deny-group"].includes(action)) {
      if (!value) throw new Error("请提供 openid");
      const field = action.endsWith("user") ? "allowedUserOpenids" : "allowedGroupOpenids";
      config[field] = action.startsWith("allow") ? [...new Set([...config[field], value])] : config[field].filter((v) => v !== value);
      saveConfig(config); reload();
      if (!daemon && (await daemonStatus()).state !== "stopped") await restartDaemon();
      return `已更新授权${action.endsWith("user") ? "用户" : "群"}：${value}`;
    }
    if (action === "sandbox" || action === "autostart") {
      if (value !== "on" && value !== "off") throw new Error("请指定 on 或 off");
      if (action === "sandbox") { config.sandbox = value === "on"; saveConfig(config); reload(); if (!daemon) await restartDaemon(); }
      else { await setAutostart(value === "on"); config.autoStart = value === "on"; saveConfig(config); }
      return `已设置 ${action}=${value}`;
    }
    return "未知命令。使用 /qq status 查看用法。";
  }

  pi.registerCommand("qq", {
    description: "QQ 后台桥接：status|start|stop|restart|install|uninstall|logs|doctor|allow-user|allow-group|sandbox|autostart",
    handler: async (args, ctx) => {
      try { ctx.ui.notify(await dispatch(args, ctx), "info"); }
      catch (error) { ctx.ui.notify(`QQ 错误：${error instanceof Error ? error.message : String(error)}`, "error"); }
    },
  });
}

function formatStart(result: { status: string; gateway?: { owner: { pid: number; supervisorPid: number } } }) {
  return result.status === "already-running" ? "QQ 后台已在运行" : `QQ 后台已启动（Pi PID ${result.gateway?.owner.pid}，Supervisor PID ${result.gateway?.owner.supervisorPid}）`;
}
function formatStop(result: { status: string }) { return result.status === "not-running" ? "QQ 后台未运行" : "QQ 后台已停止"; }

function serviceLabel(backend: string): string {
  return backend === "systemd" ? "systemd 用户服务" : backend === "windows-startup" ? "Windows 登录启动" : "LaunchAgent";
}