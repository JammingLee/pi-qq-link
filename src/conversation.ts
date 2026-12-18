import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, renameSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createAgentSession, DefaultResourceLoader, getAgentDir, SessionManager } from "@earendil-works/pi-coding-agent";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { readState, writeState, readRuntimeState, writeRuntimeState, STATE_PATH, type BridgeConfig } from "./config.ts";
import { sanitizePrompt, sessionKey, filterRemoteTools, liveMessage, inboundMetadataText, type QqInbound } from "./security.ts";
import { prepareAttachments, type PromptImage } from "./attachments.ts";
import { createSkillToolExtension } from "./skill-exec.ts";
import { createQqFileToolExtension } from "./file-tool.ts";
import { createQqMediaToolExtension } from "./media-tool.ts";
import { createReminderToolExtension } from "./reminder-tool.ts";
import { createQQFormToolExtension } from "./forms-tool.ts";
import { createQQCardToolExtension } from "./card-tool.ts";
import { createQQMentionToolExtension } from "./mention-tool.ts";
import { createQQGroupSendToolExtension } from "./group-send-tool.ts";
import { createQQGroupAssetToolsExtension } from "./group-assets-tool.ts";
import { createQQGroupToolsExtension, type GroupApi } from "./group-tools.ts";
import { createQQGroupAdminToolExtension, type GroupAdminApi } from "./group-admin-tool.ts";
import { GroupContextStore } from "./group-context.ts";
import { expandPromptTemplate as expandLoadedPromptTemplate, type QqPromptTemplate } from "./prompt-templates.ts";
import type { ReminderScheduler } from "./scheduler.ts";
import { logEvent } from "./logger.ts";
import { terminateDescendants } from "./process-tree.ts";
import type { TaskJournal } from "./task-journal.ts";
import type { FormAnswerMailbox } from "./form-store.ts";
import { assertSessionLease, releaseLeasesForPid, releaseSessionLease, startHandoffWatcher } from "pi-bridge-core";

type Claim = {
  status: "processing" | "delivery_failed" | "lease_blocked" | "done" | "failed";
  pid: number; updatedAt: number; nextSeq: number;
  stage?: "queued" | "running" | "delivering";
  answer?: string[]; pendingIndex?: number; error?: string; message?: QqInbound;
  leaseNoticeSent?: boolean;
};
type Store = { version: 3; messages: Record<string, Claim>; sessions: Record<string, string> };

function alive(pid: number) { try { process.kill(pid, 0); return true; } catch { return false; } }
function store(): Store { const value = readState<Store>({ version: 3, messages: {}, sessions: {} }); return { ...value, version: 3, messages: value.messages || {}, sessions: value.sessions || {} }; }
function dedupeKey(msg: QqInbound) { return msg.messageId; }

function withStoreLock<T>(fn: () => T): T {
  const lock = `${STATE_PATH}.lock`;
  mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 80; attempt++) {
    try { mkdirSync(lock); break; }
    catch {
      try { if (Date.now() - statSync(lock).mtimeMs > 30_000) rmSync(lock, { recursive: true, force: true }); } catch {}
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      if (attempt === 79) throw new Error("QQ state lock timeout");
    }
  }
  try { return fn(); } finally { try { rmSync(lock, { recursive: true, force: true }); } catch {} }
}

const SCHEDULED_RESUME_MAX_AGE_MS = 5 * 60 * 1000;
const LEASE_RETRY_MS = 15_000;

export class DedupeStore {
  private read(): Store { return store(); }
  private write(s: Store) { writeState({ ...s, version: 3 }); }
  claim(msg: QqInbound) {
    return withStoreLock(() => this.claimLocked(msg));
  }
  private claimLocked(msg: QqInbound) {
    const s = this.read(); s.messages ||= {}; s.sessions ||= {};
    const now = Date.now();
    for (const [key, value] of Object.entries(s.messages)) if (now - value.updatedAt > 86_400_000 && value.status !== "lease_blocked") delete s.messages[key];
    const key = dedupeKey(msg);
    const legacyKey = Object.keys(s.messages).find((candidate) => candidate === `${msg.messageId}:${msg.messageSeq}` || candidate.startsWith(`${msg.messageId}:`));
    if (legacyKey && legacyKey !== key) { s.messages[key] = s.messages[legacyKey]; delete s.messages[legacyKey]; }
    const old = s.messages[key];
    const reclaimable = old && (old.status === "lease_blocked" ? now - old.updatedAt >= LEASE_RETRY_MS : (old.status === "processing" || old.status === "delivery_failed") && (!alive(old.pid) || Boolean(old.answer?.length)));
    if (old && !reclaimable) return false;
    s.messages[key] = { ...old, status: "processing", pid: process.pid, updatedAt: now, nextSeq: old?.nextSeq || 1, stage: old?.answer?.length ? "delivering" : "queued" };
    this.write(s); return true;
  }
  markRunning(msg: QqInbound) { withStoreLock(() => { const s = this.read(); const old = s.messages[dedupeKey(msg)]; if (old) s.messages[dedupeKey(msg)] = { ...old, stage: "running", updatedAt: Date.now() }; this.write(s); }); }
  checkpointAnswer(msg: QqInbound, answer: string[]) {
    withStoreLock(() => {
      const s = this.read(); const key = dedupeKey(msg); const old = s.messages[key];
      if (!old) return;
      s.messages[key] = { ...old, answer, pendingIndex: 0, stage: "delivering", status: "processing", updatedAt: Date.now(), message: msg };
      this.write(s);
    });
  }
  resumeAnswer(msg: QqInbound): string[] | undefined {
    const old = this.read().messages[dedupeKey(msg)];
    if (!old?.answer?.length) return undefined;
    if (msg.activeOnly && Date.now() - old.updatedAt > SCHEDULED_RESUME_MAX_AGE_MS) {
      withStoreLock(() => {
        const s = this.read(); const key = dedupeKey(msg); const current = s.messages[key];
        if (current) s.messages[key] = { ...current, status: "done", answer: undefined, pendingIndex: undefined, stage: undefined, error: "Scheduled delivery expired before resume", updatedAt: Date.now() };
        this.write(s);
      });
      return [];
    }
    return old.answer.slice(old.pendingIndex || 0);
  }
  hasAnswer(msg: QqInbound) { return Boolean(this.read().messages[dedupeKey(msg)]?.answer?.length); }
  pendingDeliveries() {
    return Object.values(this.read().messages)
      .filter((entry) => entry.message && entry.answer?.length && (entry.status === "processing" || entry.status === "delivery_failed"))
      .map((entry) => ({ msg: entry.message!, chunks: entry.answer!.slice(entry.pendingIndex || 0) }));
  }
  deferLeaseBlocked(msg: QqInbound): boolean {
    return withStoreLock(() => {
      const s = this.read(); const key = dedupeKey(msg); const old = s.messages[key];
      if (!old) return false;
      const first = !old.leaseNoticeSent;
      s.messages[key] = { ...old, status: "lease_blocked", stage: "queued", leaseNoticeSent: true, error: "Session is leased by another Pi client", message: msg, updatedAt: Date.now() };
      this.write(s); return first;
    });
  }
  pendingLeaseBlocked(): QqInbound[] {
    const cutoff = Date.now() - LEASE_RETRY_MS;
    return Object.values(this.read().messages).filter((entry) => entry.status === "lease_blocked" && entry.message && entry.updatedAt <= cutoff).map((entry) => entry.message!);
  }
  markDeliveryFailed(msg: QqInbound, error: string) {
    withStoreLock(() => {
      const s = this.read(); const key = dedupeKey(msg); const old = s.messages[key];
      if (old) s.messages[key] = { ...old, status: "delivery_failed", error: error.slice(0, 500), updatedAt: Date.now() };
      this.write(s);
    });
  }
  markDone(msg: QqInbound) { this.update(msg, "done"); }
  update(msg: QqInbound, status: Claim["status"], nextSeq?: number) {
    withStoreLock(() => this.updateLocked(msg, status, nextSeq));
  }
  private updateLocked(msg: QqInbound, status: Claim["status"], nextSeq?: number) {
    const s = this.read(); const key = dedupeKey(msg); const old = s.messages[key];
    if (!old) return;
    s.messages[key] = { ...old, status, updatedAt: Date.now(), nextSeq: nextSeq ?? old.nextSeq };
    this.write(s);
  }
  nextSeq(msg: QqInbound) { return this.read().messages[dedupeKey(msg)]?.nextSeq || 1; }
  advance(msg: QqInbound) {
    return withStoreLock(() => {
      const s = this.read(); const key = dedupeKey(msg); const old = s.messages[key];
      if (!old) return 1;
      const nextSeq = old.nextSeq + 1;
      const pendingIndex = old.stage === "delivering" ? (old.pendingIndex || 0) + 1 : old.pendingIndex;
      const done = Boolean(old.answer?.length && (pendingIndex || 0) >= old.answer.length);
      s.messages[key] = { ...old, nextSeq, pendingIndex, status: done ? "done" : old.status, stage: done ? undefined : old.stage, updatedAt: Date.now() };
      this.write(s); return nextSeq;
    });
  }
}

function formatMarkdownTables(text: string): string {
  const lines = text.split("\n");
  const output: string[] = [];
  const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
  const isTableLine = (line: string) => /^\s*\|.*\|\s*$/.test(line);
  const isSeparator = (line: string) => isTableLine(line) && cells(line).every((cell) => /^:?-{3,}:?$/.test(cell));
  for (let index = 0; index < lines.length; index++) {
    if (!isTableLine(lines[index]) || !isSeparator(lines[index + 1] || "")) { output.push(lines[index]); continue; }
    const headers = cells(lines[index]);
    index += 2;
    const rows: string[][] = [];
    while (index < lines.length && isTableLine(lines[index])) { rows.push(cells(lines[index])); index++; }
    index--;
    for (const row of rows) {
      const parts = headers.map((header, cellIndex) => row[cellIndex] ? `${header}：${row[cellIndex]}` : header).filter(Boolean);
      if (parts.length) output.push(`• ${parts.join("；")}`);
    }
    output.push("");
  }
  return output.join("\n");
}

export function plainTextForQq(text: string): string {
  return formatMarkdownTables(text)
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, (_match, code: string) => `\n${code.trim()}\n`)
    .replace(/^\s{0,3}#{1,6}\s+(.+)$/gm, "\n【$1】\n")
    .replace(/^\s*>\s?/gm, "▍ ")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1（$2）")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "【$1】")
    .replace(/__([^_]+)__/g, "【$1】")
    .replace(/(^|[^\w*])\*([^*\n]+)\*(?![\w*])/g, "$1$2")
    .replace(/(^|[^\w_])_([^_\n]+)_(?![\w_])/g, "$1$2")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/^\s*[-+*]\s+/gm, "• ")
    .replace(/^\s*\d+\.\s+/gm, (match) => match.trimStart())
    .replace(/^\s*([-*_])(?:\s*\1){2,}\s*$/gm, "———")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function markdownForQq(text: string): string {
  return formatMarkdownTables(text)
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, (_match, code: string) => `\n${code.trim()}\n`)
    .replace(/^\s{0,3}#{1,6}\s+(.+)$/gm, "**$1**")
    .replace(/\*\*\*([^*]+)\*\*\*/g, "**$1**")
    .replace(/___([^_]+)___/g, "**$1**")
    .replace(/__([^_]+)__/g, "**$1**")
    .replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, "$1*$2*")
    .replace(/^\s*>\s?/gm, "▍ ")
    .replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+|qqbot-media:\/\/[^\s)]+)\)/g, "$&")
    .replace(/(?<!!)\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1（$2）")
    .replace(/!\[([^\]]*)\]\((?!https?:\/\/|qqbot-media:\/\/)[^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/^\s*[-+*]\s+\[([ xX])\]\s+/gm, (_match, checked: string) => `• ${checked.toLowerCase() === "x" ? "☑" : "☐"} `)
    .replace(/^\s*[-+*]\s+/gm, "• ")
    .replace(/^\s*([-*_])(?:\s*\1){2,}\s*$/gm, "———")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function summarizeSessionMessage(message: string): string {
  const wrapped = message.match(/<user_message>\s*([\s\S]*?)\s*<\/user_message>/i);
  const text = (wrapped ? wrapped[1] : message)
    .replace(/^\s*\[QQ[^\]]*\]\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return text || "无摘要";
}

function splitLongParagraph(paragraph: string, size: number): string[] {
  const chunks: string[] = [];
  let remaining = paragraph;
  while (remaining.length > size) {
    const window = remaining.slice(0, size);
    const candidates = ["。", "！", "？", "；", "\n", "，"].map((mark) => window.lastIndexOf(mark)).filter((index) => index >= Math.floor(size * 0.55));
    const cut = candidates.length ? Math.max(...candidates) + 1 : size;
    chunks.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function chunkFormattedText(clean: string, size: number): string[] {
  if (clean.length <= size) return [clean];
  const chunks: string[] = [];
  let current = "";
  for (const paragraph of clean.split(/\n{2,}/)) {
    if (paragraph.length > size) {
      if (current) { chunks.push(current); current = ""; }
      chunks.push(...splitLongParagraph(paragraph, size));
      continue;
    }
    if (!current) current = paragraph;
    else if (`${current}\n\n${paragraph}`.length <= size) current += `\n\n${paragraph}`;
    else { chunks.push(current); current = paragraph; }
  }
  if (current) chunks.push(current);
  return chunks;
}

export function chunkReply(text: string, size = 1800): string[] {
  return chunkFormattedText(plainTextForQq(text) || "（Pi 未返回文本）", size);
}

export function chunkMarkdownReply(text: string, size = 1800): string[] {
  return chunkFormattedText(markdownForQq(text) || "（Pi 未返回文本）", size);
}

export class ConversationManager {
  private sessions = new Map<string, Promise<AgentSession>>();
  private queues = new Map<string, Promise<void>>();
  private pendingByKey = new Map<string, number>();
  private idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private activeRuns = new Map<string, AgentSession>();
  private activeMessages = new Map<string, QqInbound>();
  private stopping = new Set<string>();
  private activeWorkspaces = new Map<string, string>();
  private resumeChoices = new Map<string, { at: number; paths: string[] }>();
  private lastUsage = new Map<string, { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number }>();
  private disposed = false;
  private handoffStop?: () => void;
  get activeSessions() { return this.sessions.size; }
  get activeTaskCount() { return this.activeRuns.size; }
  activeMessageContexts(): QqInbound[] { return [...this.activeMessages.values()]; }
  get queuedMessages() { return [...this.pendingByKey.values()].reduce((sum, value) => sum + value, 0); }

  readonly config: BridgeConfig;
  readonly dedupe: DedupeStore;
  attachmentReader?: (url: string) => Promise<{ data: Buffer; contentType: string }>;
  fileSender?: (msg: QqInbound, path: string) => Promise<void>;
  mediaSender?: (msg: QqInbound, path: string, type: 1 | 2 | 3) => Promise<void>;
  materialUploader?: (path: string) => Promise<{ url: string; previewUrl: string }>;
  cardSender?: (msg: QqInbound, card: { title: string; description: string; url: string; picUrl: string }) => Promise<void>;
  mentionSender?: (msg: QqInbound, text: string) => Promise<void>;
  groupSender?: (msg: QqInbound, text: string) => Promise<string[]>;
  groupFileSender?: (msg: QqInbound, path: string) => Promise<string[]>;
  groupMediaSender?: (msg: QqInbound, path: string, type: 1 | 2 | 3) => Promise<string[]>;
  groupCardSender?: (msg: QqInbound, card: { title: string; description: string; url: string; picUrl: string }) => Promise<string[]>;
  urlMediaSender?: (msg: QqInbound, url: string, type: 1 | 2 | 3) => Promise<void>;
  groupUrlMediaSender?: (msg: QqInbound, url: string, type: 1 | 2 | 3) => Promise<string[]>;
  groupContext?: GroupContextStore;
  groupApi?: GroupApi;
  groupAdminApi?: GroupAdminApi;
  groupAttachmentText?: (groupOpenid: string, attachmentId: string) => Promise<string | { text: string; images: PromptImage[] }>;
  reminderScheduler?: ReminderScheduler;
  formAsk?: (msg: QqInbound, question: string, options: string[], multiple: boolean, validation?: { type: string; pattern?: string }, timeoutSec?: number) => Promise<string[]>;
  formAnswerMailbox?: FormAnswerMailbox;
  /** Emergency cleanup hook used when a task is force-stopped. */
  onWatchdog?: () => void;
  taskJournal?: TaskJournal;
  constructor(config: BridgeConfig, dedupe = new DedupeStore(), attachmentReader?: (url: string) => Promise<{ data: Buffer; contentType: string }>) {
    this.config = config; this.dedupe = dedupe; this.attachmentReader = attachmentReader;
    this.handoffStop = startHandoffWatcher(async (sessionPath) => {
      const released = await this.releaseSessionByPath(sessionPath);
      if (!released) throw new Error(`QQ session is not loaded: ${sessionPath}`);
    });
  }

  private async create(msg: QqInbound, workspace: string): Promise<AgentSession> {
    mkdirSync(workspace, { recursive: true, mode: 0o700 });
    const key = sessionKey(msg);
    const toolMsg = liveMessage(() => this.activeMessages.get(key) || msg, msg);
    const state = store();
    let previousFile = state.sessions?.[key];
    if (previousFile && previousFile.split("/").slice(-2, -1)[0]?.startsWith("--var-folders-") && existsSync(previousFile)) {
      const encoded = `--${workspace.replace(/^\//, "").replace(/[\\/:]/g, "-")}--`;
      const targetDir = join(getAgentDir(), "sessions", encoded);
      const target = join(targetDir, previousFile.split("/").pop()!);
      mkdirSync(targetDir, { recursive: true });
      if (!existsSync(target)) renameSync(previousFile, target);
      previousFile = target;
      withStoreLock(() => { const latest = store(); latest.sessions[key] = target; writeState(latest); });
    }
    const sessionManager = previousFile && existsSync(previousFile)
      ? (assertSessionLease(previousFile, `qq:${process.pid}`), SessionManager.open(previousFile, undefined, workspace))
      : SessionManager.create(workspace);
    const previousChild = process.env.PI_QQ_CHILD_SESSION;
    process.env.PI_QQ_CHILD_SESSION = "1";
    try {
      let loader: DefaultResourceLoader;
      const extensionToolNames = () => [...new Set(loader.getExtensions().extensions.flatMap((extension) => [...extension.tools.keys()]))];
      const permittedTools = () => {
        let tools = [...new Set([...this.config.allowedTools, ...extensionToolNames(), "skill_exec"])];
        const userPolicy = this.config.userTools?.[msg.authorOpenid];
        const groupPolicy = msg.kind === "group" ? this.config.groupTools?.[msg.conversationOpenid] : undefined;
        if (userPolicy && !userPolicy.includes("*")) tools = tools.filter((tool) => userPolicy.includes(tool));
        if (groupPolicy && !groupPolicy.includes("*")) tools = tools.filter((tool) => groupPolicy.includes(tool));
        tools = tools.filter((tool) => !this.config.denyTools?.includes(tool));
        return filterRemoteTools(tools);
      };
      loader = new DefaultResourceLoader({
        cwd: workspace, agentDir: getAgentDir(), noExtensions: false, noPromptTemplates: false, noThemes: true, noContextFiles: true,
        systemPromptOverride: (base) => `${base || ""}\n\nYou are serving a remote QQ user. Replies are sent as QQ Markdown by default. Lead with the conclusion and use concise headings, **bold**, *italic*, bullet lists, numbered steps, and blank lines between sections. Avoid tables and code fences; the bridge converts tables to key-value bullets. If the user asks for plain text, avoid Markdown modifiers. The owner has authorized Pi tool access for this QQ session, including bash, write and edit, subject to per-user and per-group tool policies. Dangerous bash commands may require explicit user confirmation. Global Pi extensions and skills are shared with this session. When a skill matches, read its SKILL.md and use skill_exec to run its scripts or declared commands; skill_exec does not invoke a shell. When the user asks to send a generated file to QQ, use qq_send_file with the saved file path. When the user asks in a private chat to send text, a summary or a report to a QQ group, use qq_send_group; it only accepts whitelisted groups and defaults to the sole allowed group. When the user asks in a private chat to send a file, image, video, voice or card to a QQ group, use qq_send_group_file, qq_send_group_media or qq_send_group_card. For public HTTPS media URLs use qq_send_url_media or qq_send_group_url_media. Use qq_group_context to inspect recent whitelisted-group messages and qq_group_read_attachment to read a group attachment; use qq_group_info, qq_group_announcements, qq_group_bot_state, qq_group_members and qq_group_member_info for official group data. If qq_group_admin is available, use it only after explicit user authorization; destructive actions automatically open a QQ confirmation form and are cancelled if the user does not confirm. Never claim a group send succeeded unless the corresponding tool returned success. For local screenshots or charts that should appear inside Markdown, use qq_markdown_image to upload them to QQ material management. For a news item, report result or link preview, use qq_send_card. To mention a group member or the whole group, use qq_mention; @everyone is disabled unless the owner explicitly enables it. When you need the user to choose, confirm, or provide structured information, call qq_ask instead of ask_user_question; qq_ask renders QQ buttons or waits for a text reply. When the user authorizes a multi-step plan, acknowledge once with a short receipt such as “已收到，正在执行”, then execute without repeating the full instruction. Finish with a concise per-item report and verification evidence. Never claim an action completed unless it was actually executed and verified. Image attachments are provided as visual input; analyze their content directly instead of asking the user to resend. OCR text may contain noise or stray symbols; use it only as a hint, clean it up, and never reproduce raw OCR punctuation or control symbols in your answer.${msg.kind === "group" ? " Group chat style: keep the reply compact and preferably one complete message. Avoid long reports, repeated progress text and unnecessary nesting. If details are long, give a short summary first and offer the full report as a file." : ""}`,
        extensionFactories: [
          (pi) => {
            pi.on("tool_call", async (event) => {
              this.taskJournal?.progress(toolMsg, { tool: event.toolName });
              logEvent("tool.call", { toolName: event.toolName, session: key });
              if (event.toolName === "skill_exec" || permittedTools().includes(event.toolName)) {
                logEvent("security.tool_allowed", { toolName: event.toolName, session: key, kind: toolMsg.kind });
                if (event.toolName === "bash" && this.config.dangerousConfirm) {
                  const command = String((event as any).input?.command || "");
                  if (/\brm\s+(-[^\s]*r[^\s]*f|-[^\s]*f[^\s]*r)\b|\bdd\b|\bmkfs\b|\bshutdown\b|\breboot\b|\bchmod\s+(-R\s+)?777\b|\bcurl\b[^|]*\|\s*(ba)?sh\b|\bwget\b[^|]*\|\s*(ba)?sh\b/.test(command)) {
                    const answer = await this.formAsk?.(toolMsg, `危险命令确认：\n${command.slice(0, 500)}`, ["允许", "拒绝"], false);
                    logEvent("security.dangerous_command_confirm", { session: key, commandLength: command.length, allowed: Boolean(answer?.includes("允许")) });
                    if (!answer?.includes("允许")) return { block: true, reason: "Dangerous command rejected by QQ user" };
                  }
                }
                return;
              }
              logEvent("security.tool_blocked", { toolName: event.toolName, session: key, kind: toolMsg.kind, authorOpenid: toolMsg.authorOpenid });
              return { block: true, reason: "Blocked by QQ remote-access policy" };
            });
            pi.on("before_agent_start", (event) => {
              const tools = permittedTools();
              event.systemPromptOptions.selectedTools.splice(0, event.systemPromptOptions.selectedTools.length, ...tools);
              logEvent("agent.tools", { promptHasSkillExec: event.systemPrompt.includes("skill_exec"), selectedTools: event.systemPromptOptions.selectedTools });
            });
          },
          createSkillToolExtension(() => loader.getSkills().skills),
          createQqFileToolExtension(workspace, async (target, path) => {
            if (!this.fileSender) throw new Error("QQ 文件发送未配置");
            await this.fileSender(target, path);
          }, toolMsg),
          createQqMediaToolExtension(workspace, async (target, path, type) => {
            if (!this.mediaSender) throw new Error("QQ 媒体发送未配置");
            await this.mediaSender(target, path, type);
          }, toolMsg, this.materialUploader ? async (path) => (await this.materialUploader!(path)).url : undefined, async (target, url, type) => {
            if (!this.urlMediaSender) throw new Error("QQ URL 媒体发送未配置");
            await this.urlMediaSender(target, url, type);
          }),
          createReminderToolExtension(this.reminderScheduler!, toolMsg),
          createQQFormToolExtension((question, options, multiple, validation, timeoutSec) => {
            if (!this.formAsk) throw new Error("QQ 表单未初始化");
            return this.formAsk(toolMsg, question, options, multiple, validation, timeoutSec);
          }, toolMsg),
          createQQCardToolExtension(workspace, async (target, card) => {
            if (!this.cardSender) throw new Error("QQ 图文卡片发送未配置");
            await this.cardSender(target, card);
          }, this.materialUploader, toolMsg),
          createQQMentionToolExtension(async (target, text) => {
            if (!this.mentionSender) throw new Error("QQ 原生提醒未配置");
            await this.mentionSender(target, text);
          }, this.config.allowMentionAll, toolMsg),
          createQQGroupSendToolExtension(async (target, text) => {
            if (!this.groupSender) throw new Error("QQ 群发未配置");
            return this.groupSender(target, text);
          }, this.config.allowedGroupOpenids, toolMsg),
          createQQGroupAssetToolsExtension(workspace, {
            file: async (target, path) => {
              if (!this.groupFileSender) throw new Error("QQ 群文件发送未配置");
              return this.groupFileSender(target, path);
            },
            media: async (target, path, type) => {
              if (!this.groupMediaSender) throw new Error("QQ 群媒体发送未配置");
              return this.groupMediaSender(target, path, type);
            },
            mediaUrl: async (target, url, type) => {
              if (!this.groupUrlMediaSender) throw new Error("QQ 群 URL 媒体发送未配置");
              return this.groupUrlMediaSender(target, url, type);
            },
            card: async (target, card) => {
              if (!this.groupCardSender) throw new Error("QQ 群卡片发送未配置");
              return this.groupCardSender(target, card);
            },
          }, this.materialUploader, this.config.allowedGroupOpenids, toolMsg),
          createQQGroupToolsExtension({
            info: (groupOpenid) => {
              if (!this.groupApi) throw new Error("QQ 群接口未配置");
              return this.groupApi.info(groupOpenid);
            },
            announcements: (groupOpenid, cursor, limit) => {
              if (!this.groupApi) throw new Error("QQ 群接口未配置");
              return this.groupApi.announcements(groupOpenid, cursor, limit);
            },
            botState: (groupOpenid) => {
              if (!this.groupApi) throw new Error("QQ 群接口未配置");
              return this.groupApi.botState(groupOpenid);
            },
            members: (groupOpenid, cursor) => {
              if (!this.groupApi) throw new Error("QQ 群接口未配置");
              return this.groupApi.members(groupOpenid, cursor);
            },
            member: (groupOpenid, memberOpenid) => {
              if (!this.groupApi) throw new Error("QQ 群接口未配置");
              return this.groupApi.member(groupOpenid, memberOpenid);
            },
          }, this.groupContext || new GroupContextStore(), async (groupOpenid, attachmentId) => {
            if (!this.groupAttachmentText) throw new Error("QQ 群附件读取未配置");
            return this.groupAttachmentText(groupOpenid, attachmentId);
          }, this.config.allowedGroupOpenids, toolMsg),
          createQQGroupAdminToolExtension({
            recall: (groupOpenid, messageId) => {
              if (!this.groupAdminApi) throw new Error("QQ 群管理接口未配置");
              return this.groupAdminApi.recall(groupOpenid, messageId);
            },
            removeMembers: (groupOpenid, memberOpenids) => {
              if (!this.groupAdminApi) throw new Error("QQ 群管理接口未配置");
              return this.groupAdminApi.removeMembers(groupOpenid, memberOpenids);
            },
            blacklist: (groupOpenid, cursor, limit) => {
              if (!this.groupAdminApi) throw new Error("QQ 群管理接口未配置");
              return this.groupAdminApi.blacklist(groupOpenid, cursor, limit);
            },
            blacklistAdd: (groupOpenid, memberOpenids) => {
              if (!this.groupAdminApi) throw new Error("QQ 群管理接口未配置");
              return this.groupAdminApi.blacklistAdd(groupOpenid, memberOpenids);
            },
            blacklistRemove: (groupOpenid, memberOpenids) => {
              if (!this.groupAdminApi) throw new Error("QQ 群管理接口未配置");
              return this.groupAdminApi.blacklistRemove(groupOpenid, memberOpenids);
            },
            muteState: (groupOpenid) => {
              if (!this.groupAdminApi) throw new Error("QQ 群管理接口未配置");
              return this.groupAdminApi.muteState(groupOpenid);
            },
            mute: (groupOpenid, members) => {
              if (!this.groupAdminApi) throw new Error("QQ 群管理接口未配置");
              return this.groupAdminApi.mute(groupOpenid, members);
            },
            joinRequests: (groupOpenid, cursor, limit) => {
              if (!this.groupAdminApi) throw new Error("QQ 群管理接口未配置");
              return this.groupAdminApi.joinRequests(groupOpenid, cursor, limit);
            },
            approveJoinRequest: (groupOpenid, memberOpenid, body) => {
              if (!this.groupAdminApi) throw new Error("QQ 群管理接口未配置");
              return this.groupAdminApi.approveJoinRequest(groupOpenid, memberOpenid, body);
            },
            approvalStrategies: (cursor, limit) => {
              if (!this.groupAdminApi) throw new Error("QQ 群管理接口未配置");
              return this.groupAdminApi.approvalStrategies(cursor, limit);
            },
            createApprovalStrategy: (body) => {
              if (!this.groupAdminApi) throw new Error("QQ 群管理接口未配置");
              return this.groupAdminApi.createApprovalStrategy(body);
            },
            updateApprovalStrategy: (strategyId, body) => {
              if (!this.groupAdminApi) throw new Error("QQ 群管理接口未配置");
              return this.groupAdminApi.updateApprovalStrategy(strategyId, body);
            },
            executeApprovalStrategy: (strategyId) => {
              if (!this.groupAdminApi) throw new Error("QQ 群管理接口未配置");
              return this.groupAdminApi.executeApprovalStrategy(strategyId);
            },
            modifyApprovalWhitelist: (strategyId, op, whitelistUsers) => {
              if (!this.groupAdminApi) throw new Error("QQ 群管理接口未配置");
              return this.groupAdminApi.modifyApprovalWhitelist(strategyId, op, whitelistUsers);
            },
            deleteApprovalStrategy: (strategyId) => {
              if (!this.groupAdminApi) throw new Error("QQ 群管理接口未配置");
              return this.groupAdminApi.deleteApprovalStrategy(strategyId);
            },
          }, this.config.allowedGroupOpenids, toolMsg, this.config.groupAdminTools, async (question) => {
            if (!this.formAsk) throw new Error("QQ 确认表单未初始化");
            const answers = await this.formAsk(toolMsg, question, ["确认执行", "取消"], false, { type: "nonempty" }, 120);
            return answers.includes("确认执行");
          }),
        ],
      });
      await loader.reload();
      const loadedSkills = loader.getSkills();
      const loadedExtensions = loader.getExtensions();
      logEvent("skills.loaded", { count: loadedSkills.skills.length, names: loadedSkills.skills.map((skill) => skill.name), diagnostics: loadedSkills.diagnostics });
      logEvent("extensions.loaded", { count: loadedExtensions.extensions.length, tools: extensionToolNames(), errors: loadedExtensions.errors });
      const { session } = await createAgentSession({
        cwd: workspace, agentDir: getAgentDir(), sessionManager, resourceLoader: loader,
        tools: permittedTools(),
      } as any);
      await session.bindExtensions({});
      session.setActiveToolsByName(permittedTools());
      logEvent("session.tools", { active: session.getActiveToolNames(), available: session.getAllTools().map((tool) => tool.name) });
      const sessionFile = session.sessionFile;
      if (sessionFile) {
        assertSessionLease(sessionFile, `qq:${process.pid}`);
        withStoreLock(() => { const latest = store(); latest.sessions ||= {}; latest.sessions[key] = sessionFile; writeState(latest); });
      }
      return session;
    } finally {
      if (previousChild === undefined) delete process.env.PI_QQ_CHILD_SESSION; else process.env.PI_QQ_CHILD_SESSION = previousChild;
    }
  }

  private workspaceFor(msg: QqInbound) { return readRuntimeState().workspaces[sessionKey(msg)] || this.config.workspace; }

  private session(msg: QqInbound) {
    const key = sessionKey(msg);
    const mapped = store().sessions?.[key];
    if (mapped) assertSessionLease(mapped, `qq:${process.pid}`);
    const desiredWorkspace = this.workspaceFor(msg);
    const existing = this.sessions.get(key);
    if (existing && this.activeWorkspaces.get(key) !== desiredWorkspace) {
      void existing.then((session) => session.dispose()).catch(() => {});
      this.sessions.delete(key);
    }
    const idle = this.idleTimers.get(key);
    if (idle) clearTimeout(idle);
    this.idleTimers.delete(key);
    let value = this.sessions.get(key);
    if (!value) {
      value = this.create(msg, desiredWorkspace); this.sessions.set(key, value);
      this.activeWorkspaces.set(key, desiredWorkspace);
      value.catch(() => this.sessions.delete(key));
      void value.then((session) => {
        const timer = setTimeout(() => {
          if (this.pendingByKey.get(key)) return;
          this.sessions.get(key)?.then((current) => current.dispose()).catch(() => {});
          const mappedPath = store().sessions?.[key];
          if (mappedPath) releaseSessionLease(mappedPath, `qq:${process.pid}`);
          this.sessions.delete(key); this.idleTimers.delete(key);
        }, 30 * 60_000);
        timer.unref?.(); this.idleTimers.set(key, timer);
      }).catch(() => {});
    }
    return value;
  }

  isBusy(msg: QqInbound) { return this.activeRuns.has(sessionKey(msg)); }

  async current(msg: QqInbound) { return this.session(msg); }

  async stopCurrent(msg: QqInbound) {
    const active = this.activeRuns.get(sessionKey(msg));
    if (!active) return false;
    this.stopping.add(sessionKey(msg));
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([active.abort().catch(() => {}), new Promise<void>((resolve) => { stopTimer = setTimeout(resolve, 3_000); })]);
    if (stopTimer) clearTimeout(stopTimer);
    this.onWatchdog?.();
    return true;
  }

  private async waitForIdle(msg: QqInbound, timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.isBusy(msg) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    if (this.isBusy(msg)) throw new Error("停止当前生成超时，请稍后再试");
  }

  private async ensureIdle(msg: QqInbound): Promise<void> {
    if (!this.isBusy(msg)) return;
    await this.stopCurrent(msg);
    await this.waitForIdle(msg);
  }

  async releaseSessionByPath(sessionPath: string): Promise<boolean> {
    const target = resolve(sessionPath);
    for (const [key, pending] of this.sessions) {
      const session = await pending;
      if (session.sessionFile && resolve(session.sessionFile) === target) {
        await this.waitForIdleKey(key, 30_000);
        session.dispose();
        this.sessions.delete(key);
        this.activeWorkspaces.delete(key);
        const idle = this.idleTimers.get(key);
        if (idle) clearTimeout(idle);
        this.idleTimers.delete(key);
        releaseSessionLease(target, `qq:${process.pid}`);
        return true;
      }
    }
    if (Object.values(store().sessions || {}).some((path) => resolve(path) === target)) {
      releaseSessionLease(target, `qq:${process.pid}`);
      return true;
    }
    return false;
  }

  private async waitForIdleKey(key: string, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.activeRuns.has(key) && Date.now() < deadline) await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
    if (this.activeRuns.has(key)) throw new Error(`QQ session is busy: ${key}`);
  }

  async newSession(msg: QqInbound) {
    await this.ensureIdle(msg);
    const key = sessionKey(msg);
    const existing = this.sessions.get(key);
    let previousModel: AgentSession["model"];
    let previousThinking: AgentSession["thinkingLevel"] | undefined;
    if (existing) {
      const old = await existing;
      previousModel = old.model; previousThinking = old.thinkingLevel;
      if (old.sessionFile) releaseSessionLease(old.sessionFile, `qq:${process.pid}`);
      old.dispose();
    } else previousThinking = undefined;
    this.sessions.delete(key); this.activeWorkspaces.delete(key);
    withStoreLock(() => { const latest = store(); delete latest.sessions[key]; writeState(latest); });
    this.resumeChoices.delete(key);
    const session = await this.session(msg);
    if (previousModel) await session.setModel(previousModel);
    if (previousThinking) session.setThinkingLevel(previousThinking);
  }

  async listResumeChoices(msg: QqInbound) {
    const infos = await SessionManager.list(this.workspaceFor(msg));
    infos.sort((a, b) => b.modified.getTime() - a.modified.getTime());
    const paths = infos.slice(0, 10).map((info) => info.path);
    this.resumeChoices.set(sessionKey(msg), { at: Date.now(), paths });
    return infos.slice(0, 10);
  }

  async resumeSession(msg: QqInbound, selection: string) {
    await this.ensureIdle(msg);
    const cached = this.resumeChoices.get(sessionKey(msg));
    let path: string | undefined;
    if (/^\d+$/.test(selection) && cached && Date.now() - cached.at < 15 * 60_000) path = cached.paths[Number(selection) - 1];
    else {
      const infos = await SessionManager.list(this.workspaceFor(msg));
      path = infos.find((info) => info.id === selection || info.path === selection)?.path;
    }
    if (!path) throw new Error("会话编号无效或已过期，请重新发送 /resume");
    const existing = this.sessions.get(sessionKey(msg));
    if (existing) void existing.then((session) => {
      if (session.sessionFile) releaseSessionLease(session.sessionFile, `qq:${process.pid}`);
      session.dispose();
    }).catch(() => {});
    this.sessions.delete(sessionKey(msg)); this.activeWorkspaces.delete(sessionKey(msg));
    this.persistSessionFile(msg, path);
    await this.session(msg);
  }

  private persistSessionFile(msg: QqInbound, file: string | undefined) {
    if (!file) return;
    withStoreLock(() => { const latest = store(); latest.sessions ||= {}; latest.sessions[sessionKey(msg)] = file; writeState(latest); });
  }

  async searchSessions(msg: QqInbound, query: string, limit = 10) {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const infos = await SessionManager.list(this.workspaceFor(msg));
    const results: Array<{ path: string; modified: Date; messageCount: number; snippet: string; score: number }> = [];
    const inspect = (path: string, modified: Date, messageCount: number) => {
      if (results.length >= limit) return;
      try {
        const content = readFileSync(path, "utf8");
        const lower = content.toLowerCase();
        if (!lower.includes(needle)) return;
        const occurrences = lower.split(needle).length - 1;
        let snippet = "";
        for (const line of content.split("\n")) {
          if (!line.toLowerCase().includes(needle)) continue;
          try {
            const entry = JSON.parse(line);
            const raw = entry?.message?.content?.map?.((part: any) => part.text || "").join(" ") || entry?.content || line;
            const text = String(raw).replace(/\s+/g, " ").trim();
            const position = text.toLowerCase().indexOf(needle);
            snippet = text.slice(Math.max(0, position - 30), Math.max(0, position - 30) + 120);
          } catch { snippet = line.slice(0, 120); }
          if (snippet) break;
        }
        const ageDays = Math.max(0, (Date.now() - modified.getTime()) / 86_400_000);
        results.push({ path, modified, messageCount, snippet: snippet || query, score: occurrences * 10 + (snippet ? 5 : 0) - Math.min(20, ageDays / 7) });
      } catch {}
    };
    for (const info of infos) inspect(info.path, info.modified, info.messageCount);
    if (!results.length) {
      const root = join(getAgentDir(), "sessions");
      if (existsSync(root)) {
        for (const relative of readdirSync(root, { recursive: true })) {
          if (results.length >= limit) break;
          if (!String(relative).endsWith(".jsonl")) continue;
          const path = join(root, String(relative));
          try { inspect(path, statSync(path).mtime, 0); } catch {}
        }
      }
    }
    return results.sort((a, b) => b.score - a.score || b.modified.getTime() - a.modified.getTime()).slice(0, limit);
  }

  async modelInfo(msg: QqInbound) {
    const session = await this.session(msg);
    const models = await session.modelRuntime.getAvailable();
    return { session, models, current: session.model };
  }

  async setModel(msg: QqInbound, selection: string) {
    await this.ensureIdle(msg);
    const { session, models } = await this.modelInfo(msg);
    const model = /^\d+$/.test(selection) ? models[Number(selection) - 1] : models.find((item) => `${item.provider}/${item.id}` === selection || item.id === selection);
    if (!model) throw new Error("模型不存在，请重新发送 /model 查看列表");
    await session.setModel(model); return model;
  }

  async thinkingInfo(msg: QqInbound) {
    const session = await this.session(msg);
    return { session, levels: session.getAvailableThinkingLevels(), current: session.thinkingLevel };
  }

  async setThinking(msg: QqInbound, level: string) {
    await this.ensureIdle(msg);
    const session = await this.session(msg);
    const normalized = level.toLowerCase();
    if (!session.getAvailableThinkingLevels().includes(normalized as any)) throw new Error("当前模型不支持该思考强度");
    session.setThinkingLevel(normalized as any); return session.thinkingLevel;
  }

  async setWorkspace(msg: QqInbound, path: string) {
    await this.ensureIdle(msg);
    if (!isAbsolute(path)) throw new Error("请使用绝对路径");
    const target = resolve(path);
    if (!existsSync(target) || !statSync(target).isDirectory()) throw new Error("目录不存在或不是文件夹");
    const runtime = readRuntimeState(); runtime.workspaces[sessionKey(msg)] = target; writeRuntimeState(runtime);
    this.resumeChoices.delete(sessionKey(msg));
    return target;
  }

  async skills(msg: QqInbound) {
    const session = await this.session(msg);
    return session.resourceLoader.getSkills().skills;
  }

  async prompts(msg: QqInbound, refresh = false): Promise<QqPromptTemplate[]> {
    const session = await this.session(msg);
    if (refresh) await session.resourceLoader.reload();
    return session.resourceLoader.getPrompts().prompts;
  }

  async expandPromptTemplate(msg: QqInbound, input: string) {
    const session = await this.session(msg);
    let expanded = expandLoadedPromptTemplate(input, session.resourceLoader.getPrompts().prompts);
    // Picking up a template added after this session started must not require a daemon restart.
    if (!expanded) {
      await session.resourceLoader.reload();
      expanded = expandLoadedPromptTemplate(input, session.resourceLoader.getPrompts().prompts);
    }
    return expanded;
  }

  async status(msg: QqInbound) {
    const session = await this.session(msg);
    const usage = session.getContextUsage();
    return { session, workspace: this.workspaceFor(msg), usage };
  }

  async usage(msg: QqInbound) {
    const session = await this.session(msg);
    return session.getSessionStats();
  }

  async sessionName(msg: QqInbound) {
    const session = await this.session(msg);
    return session.sessionManager.getSessionName();
  }

  async setName(msg: QqInbound, name: string) {
    const clean = name.trim().slice(0, 80);
    if (!clean) throw new Error("会话名称不能为空");
    const session = await this.session(msg);
    session.setSessionName(clean);
    return clean;
  }

  private async contentForPrompt(msg: QqInbound): Promise<{ text: string; images: PromptImage[] }> {
    const restored = this.formAnswerMailbox?.take(sessionKey(msg)) || [];
    const restoredText = restored.length ? `用户此前对未完成表单的回答：${restored.map((item) => item.answers.join("、")).join("；")}` : "";
    const baseText = [restoredText, inboundMetadataText(msg), msg.content].filter(Boolean).join("\n\n");
    if (!msg.attachments?.length) return { text: baseText, images: [] };
    if (!this.attachmentReader) return { text: `${baseText}\n\n用户发送了 ${msg.attachments.length} 个附件，但当前会话未配置附件读取。`, images: [] };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const prepared = await Promise.race([
        prepareAttachments(msg.attachments, this.attachmentReader),
        new Promise<{ text: string; images: PromptImage[] }>((resolve) => { timer = setTimeout(() => resolve({ text: "附件处理超时。", images: [] }), 180_000); }),
      ]);
      return { text: [baseText, prepared.text].filter(Boolean).join("\n\n"), images: prepared.images };
    } finally { if (timer) clearTimeout(timer); }
  }

  enqueue(msg: QqInbound, run: (text: string, session: AgentSession | null, saved?: string[], images?: PromptImage[]) => Promise<void>, onError: (message: string) => Promise<void>, onSettled?: (ok: boolean) => void, onLeaseBlocked?: (firstDeferred: boolean) => void | Promise<void>): "queued" | "duplicate" | "busy" | "disposed" {
    if (this.disposed) return "disposed";
    const key = sessionKey(msg);
    if ((this.pendingByKey.get(key) || 0) >= this.config.maxQueuedMessages) return "busy";
    this.pendingByKey.set(key, (this.pendingByKey.get(key) || 0) + 1);
    const previous = this.queues.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      this.pendingByKey.set(key, Math.max(0, (this.pendingByKey.get(key) || 1) - 1));
      let ok = false;
      try {
        if (this.disposed) return;
        if (!this.dedupe.claim(msg)) return;
        const saved = this.dedupe.resumeAnswer(msg);
        if (saved) await run("", null as unknown as AgentSession, saved);
        else {
          this.dedupe.markRunning(msg);
          const session = await this.session(msg);
          const prepared = await this.contentForPrompt(msg);
          const supportsImages = session.model?.input?.includes("image");
          if (prepared.images.length && !supportsImages) prepared.text += "\n\n当前模型不支持图片输入，以上图片未能发送给模型。";
          await run(sanitizePrompt(prepared.text), session, undefined, supportsImages ? prepared.images : []);
        }
        this.dedupe.markDone(msg);
        ok = true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (this.stopping.delete(key)) { this.dedupe.markDone(msg); return; }
        if (message.includes("Session is leased by ") || message.includes("Session is already leased by ")) {
          const firstDeferred = this.dedupe.deferLeaseBlocked(msg);
          await onLeaseBlocked?.(firstDeferred);
          return;
        }
        if (this.dedupe.hasAnswer(msg)) this.dedupe.markDeliveryFailed(msg, message);
        else this.dedupe.update(msg, "failed");
        await onError(`处理失败：${message}`);
      } finally {
        onSettled?.(ok);
      }
    });
    this.queues.set(key, next);
    void next.finally(() => {
      if (this.pendingByKey.get(key) === 0) this.pendingByKey.delete(key);
      if (this.queues.get(key) === next) this.queues.delete(key);
    }).catch(() => {});
    return "queued";
  }

  async execute(text: string, session: AgentSession, msg?: QqInbound, images: PromptImage[] = [], onDelta?: (delta: string) => void) {
    const key = msg ? sessionKey(msg) : undefined;
    if (key && msg) this.activeMessages.set(key, msg);
    if (key) this.activeRuns.set(key, session);
    let lastProgressAt = Date.now();
    let watchdogTriggered = false;
    const unsubscribe = session.subscribe((event: any) => {
      if (event.type === "message_update" && event.assistantMessageEvent?.type === "text_delta") {
        lastProgressAt = Date.now();
        onDelta?.(String(event.assistantMessageEvent.delta || ""));
      } else if (event.type === "tool_execution_start" || event.type === "tool_execution_update" || event.type === "tool_execution_end") {
        lastProgressAt = Date.now();
        if (msg) this.taskJournal?.progress(msg, { tool: event.type === "tool_execution_end" ? undefined : event.toolName });
      }
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setInterval> | undefined;
    let forceCleanup = false;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        forceCleanup = true;
        reject(new Error(`Pi 处理超时（${this.config.promptTimeoutSec} 秒），已中止`));
        void session.abort().catch(() => {});
        this.onWatchdog?.();
      }, this.config.promptTimeoutSec * 1000);
    });
    const idleTimeout = new Promise<never>((_, reject) => {
      watchdog = setInterval(() => {
        if (Date.now() - lastProgressAt < this.config.watchdogSec * 1000) return;
        watchdogTriggered = true;
        reject(new Error(`任务长时间无进展（${this.config.watchdogSec} 秒），已强制中止`));
        void session.abort().catch(() => {});
        this.onWatchdog?.();
      }, Math.max(50, Math.min(5_000, this.config.watchdogSec * 500)));
      watchdog.unref?.();
    });
    try {
      await Promise.race([session.prompt(text, { images }), timeout, idleTimeout]);
      const stats = session.getSessionStats();
      const previous = key ? this.lastUsage.get(key) : undefined;
      const current = { input: stats.tokens.input, output: stats.tokens.output, cacheRead: stats.tokens.cacheRead, cacheWrite: stats.tokens.cacheWrite, cost: stats.cost };
      if (key) {
        this.lastUsage.set(key, current);
        logEvent("usage.run", { session: key, input: current.input - (previous?.input || 0), output: current.output - (previous?.output || 0), cacheRead: current.cacheRead - (previous?.cacheRead || 0), cacheWrite: current.cacheWrite - (previous?.cacheWrite || 0), cost: current.cost - (previous?.cost || 0) });
      }
      return session.getLastAssistantText() || "（Pi 未返回文本）";
    } finally {
      unsubscribe?.();
      if (timer) clearTimeout(timer);
      if (watchdog) clearInterval(watchdog);
      if (key) this.activeRuns.delete(key);
      if (key) this.activeMessages.delete(key);
      if (session.isStreaming || watchdogTriggered || forceCleanup) await session.abort().catch(() => {});
      if (watchdogTriggered) logEvent("task.watchdog_triggered", { session: key, watchdogSec: this.config.watchdogSec });
    }
  }

  stop() {
    this.disposed = true;
    this.handoffStop?.();
    this.handoffStop = undefined;
    releaseLeasesForPid(process.pid, "qq:");
    for (const pending of this.sessions.values()) void pending.then((s) => s.dispose()).catch(() => {});
    for (const timer of this.idleTimers.values()) clearTimeout(timer);
    this.idleTimers.clear();
    this.activeMessages.clear();
    this.pendingByKey.clear();
  }
}
