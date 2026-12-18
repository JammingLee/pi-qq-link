import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type SceneSettings = Pick<BridgeConfig, "streamReplies" | "replyLayout" | "progressNotifySec" | "maxReplyChunks" | "quickActions">;

export type BridgeConfig = {
  appId: string;
  appSecret: string;
  sandbox: boolean;
  autoStart: boolean;
  allowedUserOpenids: string[];
  allowedGroupOpenids: string[];
  allowedTools: string[];
  workspace: string;
  promptTimeoutSec: number;
  watchdogSec: number;
  progressNotifySec: number;
  maxQueuedMessages: number;
  maxReplyChunks: number;
  replyFormat: "markdown" | "text";
  replyLayout: "auto" | "mobile" | "desktop" | "text" | "markdown";
  streamReplies: boolean;
  quickActions: boolean;
  userTools: Record<string, string[]>;
  groupTools: Record<string, string[]>;
  denyTools: string[];
  dangerousConfirm: boolean;
  quoteReplies: boolean;
  verifyMarkdownImages: boolean;
  allowMentionAll: boolean;
  groupReplyMode: "mention" | "all";
  groupContextEnabled: boolean;
  groupContextLimit: number;
  groupMemberEvents: boolean;
  groupAdminTools: boolean;
  groupPassiveReplyLimit: number;
  groupAttachmentCacheEnabled: boolean;
  groupAttachmentCacheTtlSec: number;
  groupAttachmentCacheMaxMb: number;
  scenes: Record<"c2c" | "group", SceneSettings>;
};

export const CONFIG_DIR = process.env.PI_QQ_CONFIG_DIR || join(homedir(), ".pi", "agent", "qq");
export const CONFIG_PATH = join(CONFIG_DIR, "config.json");
export const STATE_PATH = join(CONFIG_DIR, "state.json");
export const RUNTIME_PATH = join(CONFIG_DIR, "runtime.json");
export const GROUP_CONTEXT_PATH = join(CONFIG_DIR, "group-context.json");
export const GROUP_STATE_PATH = join(CONFIG_DIR, "group-state.json");
export const GROUP_ATTACHMENT_CACHE_DIR = join(CONFIG_DIR, "group-attachment-cache");
export const DEFAULT_WORKSPACE = process.env.PI_QQ_WORKSPACE || join(homedir(), "pi-qq-workspace");
export const READ_ONLY_TOOLS = ["read", "grep", "find", "ls"];

const defaults: BridgeConfig = {
  appId: "", appSecret: "", sandbox: true, autoStart: true,
  allowedUserOpenids: [], allowedGroupOpenids: [], allowedTools: READ_ONLY_TOOLS,
  workspace: DEFAULT_WORKSPACE, promptTimeoutSec: 300, watchdogSec: 120, progressNotifySec: 60, maxQueuedMessages: 5, maxReplyChunks: 3, replyFormat: "markdown", replyLayout: "auto", streamReplies: false, quickActions: false, userTools: {}, groupTools: {}, denyTools: [], dangerousConfirm: true, quoteReplies: false, verifyMarkdownImages: true, allowMentionAll: false,
  groupReplyMode: "mention", groupContextEnabled: false, groupContextLimit: 30, groupMemberEvents: false, groupAdminTools: false, groupPassiveReplyLimit: 5,
  groupAttachmentCacheEnabled: true, groupAttachmentCacheTtlSec: 86400, groupAttachmentCacheMaxMb: 512,
  scenes: {
    c2c: { streamReplies: false, replyLayout: "markdown", progressNotifySec: 60, maxReplyChunks: 3, quickActions: false },
    group: { streamReplies: false, replyLayout: "desktop", progressNotifySec: 60, maxReplyChunks: 2, quickActions: false },
  },
};

function list(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? JSON.parse(value) : [];
  if (!Array.isArray(raw) || raw.some((v) => typeof v !== "string")) throw new Error("QQ whitelist must be a JSON string array");
  return [...new Set(raw.map((v) => v.trim()).filter(Boolean))];
}

function objectListMap(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const output: Record<string, string[]> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    try { output[key] = list(raw); } catch {}
  }
  return output;
}

function num(value: unknown, fallback: number, min: number, max: number) {
  const n = Number(value ?? fallback);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`Invalid QQ numeric setting (expected ${min}-${max})`);
  return n;
}

export type RuntimeState = { version: 1; config: Partial<Omit<BridgeConfig, "appId" | "appSecret" | "sandbox" | "autoStart" | "scenes">> & { scenes?: Partial<Record<"c2c" | "group", Partial<SceneSettings>>> }; workspaces: Record<string, string> };
const runtimeDefaults: RuntimeState = { version: 1, config: {}, workspaces: {} };

export function readRuntimeState(): RuntimeState {
  try { const value = existsSync(RUNTIME_PATH) ? JSON.parse(readFileSync(RUNTIME_PATH, "utf8")) : runtimeDefaults; return { ...runtimeDefaults, ...value, config: value.config || {}, workspaces: value.workspaces || {} }; }
  catch { return { ...runtimeDefaults, config: {}, workspaces: {} }; }
}

export function writeRuntimeState(value: RuntimeState) {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const temp = `${RUNTIME_PATH}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  chmodSync(temp, 0o600); renameSync(temp, RUNTIME_PATH);
}

function sceneSettings(value: unknown, fallback: SceneSettings): SceneSettings {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return {
    streamReplies: typeof raw.streamReplies === "boolean" ? raw.streamReplies : fallback.streamReplies,
    replyLayout: ["auto", "mobile", "desktop", "text", "markdown"].includes(String(raw.replyLayout)) ? raw.replyLayout as SceneSettings["replyLayout"] : fallback.replyLayout,
    progressNotifySec: num(raw.progressNotifySec, fallback.progressNotifySec, 0, 3600),
    maxReplyChunks: num(raw.maxReplyChunks, fallback.maxReplyChunks, 1, 5),
    quickActions: typeof raw.quickActions === "boolean" ? raw.quickActions : fallback.quickActions,
  };
}

export function configForScene(config: BridgeConfig, kind: "c2c" | "group"): BridgeConfig & SceneSettings {
  return { ...config, ...config.scenes[kind] };
}

export function loadConfig(): BridgeConfig | null {
  let disk: Record<string, unknown> = {};
  if (existsSync(CONFIG_PATH)) {
    try { disk = JSON.parse(readFileSync(CONFIG_PATH, "utf8")); }
    catch { throw new Error(`Invalid JSON in ${CONFIG_PATH}`); }
  }
  const appId = String(process.env.QQ_BOT_APP_ID || disk.appId || "").trim();
  const appSecret = String(process.env.QQ_BOT_APP_SECRET || disk.appSecret || "").trim();
  if (!appId && !appSecret && !existsSync(CONFIG_PATH)) return null;
  if (!appId || !appSecret) throw new Error("QQ AppID/AppSecret missing; configure ~/.pi/agent/qq/config.json or QQ_BOT_APP_ID/QQ_BOT_APP_SECRET");
  const config: BridgeConfig = {
    appId, appSecret,
    sandbox: disk.sandbox !== false,
    autoStart: disk.autoStart !== false,
    allowedUserOpenids: list(disk.allowedUserOpenids ?? process.env.QQ_ALLOWED_USER_OPENIDS ?? []),
    allowedGroupOpenids: list(disk.allowedGroupOpenids ?? process.env.QQ_ALLOWED_GROUP_OPENIDS ?? []),
    allowedTools: list(disk.allowedTools ?? READ_ONLY_TOOLS),
    workspace: String(disk.workspace || DEFAULT_WORKSPACE),
    promptTimeoutSec: num(disk.promptTimeoutSec, 300, 10, 3600),
    watchdogSec: num(disk.watchdogSec, 120, 5, 3600),
    progressNotifySec: num(disk.progressNotifySec, 60, 0, 3600),
    maxQueuedMessages: num(disk.maxQueuedMessages, 5, 1, 20),
    maxReplyChunks: num(disk.maxReplyChunks, 3, 1, 5),
    replyFormat: disk.replyFormat === "text" ? "text" : "markdown",
    replyLayout: ["auto", "mobile", "desktop", "text", "markdown"].includes(String(disk.replyLayout)) ? disk.replyLayout as BridgeConfig["replyLayout"] : "auto",
    streamReplies: disk.streamReplies === true,
    quickActions: disk.quickActions === true,
    userTools: objectListMap(disk.userTools),
    groupTools: objectListMap(disk.groupTools),
    denyTools: list(disk.denyTools || []),
    dangerousConfirm: disk.dangerousConfirm !== false,
    quoteReplies: disk.quoteReplies === true,
    verifyMarkdownImages: disk.verifyMarkdownImages !== false,
    allowMentionAll: disk.allowMentionAll === true,
    groupReplyMode: disk.groupReplyMode === "all" ? "all" : "mention",
    groupContextEnabled: disk.groupContextEnabled === true,
    groupContextLimit: num(disk.groupContextLimit, 30, 1, 200),
    groupMemberEvents: disk.groupMemberEvents === true,
    groupAdminTools: disk.groupAdminTools === true,
    groupPassiveReplyLimit: num(disk.groupPassiveReplyLimit, 5, 1, 50),
    groupAttachmentCacheEnabled: disk.groupAttachmentCacheEnabled !== false,
    groupAttachmentCacheTtlSec: num(disk.groupAttachmentCacheTtlSec, 86400, 60, 604800),
    groupAttachmentCacheMaxMb: num(disk.groupAttachmentCacheMaxMb, 512, 16, 4096),
    scenes: {
      c2c: { streamReplies: false, replyLayout: "markdown", progressNotifySec: 60, maxReplyChunks: 3, quickActions: false },
      group: { streamReplies: false, replyLayout: "desktop", progressNotifySec: 60, maxReplyChunks: 2, quickActions: false },
    },
  };
  const baseScene: SceneSettings = {
    streamReplies: config.streamReplies,
    replyLayout: config.replyLayout,
    progressNotifySec: config.progressNotifySec,
    maxReplyChunks: config.maxReplyChunks,
    quickActions: config.quickActions,
  };
  const diskScenes = disk.scenes && typeof disk.scenes === "object" ? disk.scenes as Record<string, unknown> : {};
  config.scenes = {
    c2c: sceneSettings(diskScenes.c2c, { ...baseScene, replyLayout: "markdown" }),
    group: sceneSettings(diskScenes.group, { ...baseScene, streamReplies: false, replyLayout: "desktop", maxReplyChunks: 2, quickActions: false }),
  };
  const runtime = readRuntimeState().config;
  if (runtime.allowedUserOpenids) config.allowedUserOpenids = list(runtime.allowedUserOpenids);
  if (runtime.allowedGroupOpenids) config.allowedGroupOpenids = list(runtime.allowedGroupOpenids);
  if (runtime.allowedTools) config.allowedTools = list(runtime.allowedTools);
  if (runtime.workspace) config.workspace = String(runtime.workspace);
  if (runtime.promptTimeoutSec !== undefined) config.promptTimeoutSec = num(runtime.promptTimeoutSec, 300, 10, 3600);
  if (runtime.watchdogSec !== undefined) config.watchdogSec = num(runtime.watchdogSec, 120, 5, 3600);
  if (runtime.progressNotifySec !== undefined) config.progressNotifySec = num(runtime.progressNotifySec, 30, 0, 3600);
  if (runtime.maxQueuedMessages !== undefined) config.maxQueuedMessages = num(runtime.maxQueuedMessages, 5, 1, 20);
  if (runtime.maxReplyChunks !== undefined) config.maxReplyChunks = num(runtime.maxReplyChunks, 3, 1, 5);
  if (runtime.replyFormat !== undefined) config.replyFormat = runtime.replyFormat === "text" ? "text" : "markdown";
  if (runtime.replyLayout !== undefined && ["auto", "mobile", "desktop", "text", "markdown"].includes(runtime.replyLayout)) config.replyLayout = runtime.replyLayout;
  if (runtime.streamReplies !== undefined) config.streamReplies = runtime.streamReplies === true;
  if (runtime.quickActions !== undefined) config.quickActions = runtime.quickActions === true;
  if (runtime.userTools) config.userTools = objectListMap(runtime.userTools);
  if (runtime.groupTools) config.groupTools = objectListMap(runtime.groupTools);
  if (runtime.denyTools) config.denyTools = list(runtime.denyTools);
  if (runtime.dangerousConfirm !== undefined) config.dangerousConfirm = runtime.dangerousConfirm !== false;
  if (runtime.quoteReplies !== undefined) config.quoteReplies = runtime.quoteReplies !== false;
  if (runtime.verifyMarkdownImages !== undefined) config.verifyMarkdownImages = runtime.verifyMarkdownImages !== false;
  if (runtime.allowMentionAll !== undefined) config.allowMentionAll = runtime.allowMentionAll !== false;
  if (runtime.groupReplyMode !== undefined) config.groupReplyMode = runtime.groupReplyMode === "all" ? "all" : "mention";
  if (runtime.groupContextEnabled !== undefined) config.groupContextEnabled = runtime.groupContextEnabled !== false;
  if (runtime.groupContextLimit !== undefined) config.groupContextLimit = num(runtime.groupContextLimit, 30, 1, 200);
  if (runtime.groupMemberEvents !== undefined) config.groupMemberEvents = runtime.groupMemberEvents !== false;
  if (runtime.groupAdminTools !== undefined) config.groupAdminTools = runtime.groupAdminTools !== false;
  if (runtime.groupPassiveReplyLimit !== undefined) config.groupPassiveReplyLimit = num(runtime.groupPassiveReplyLimit, 5, 1, 50);
  if (runtime.groupAttachmentCacheEnabled !== undefined) config.groupAttachmentCacheEnabled = runtime.groupAttachmentCacheEnabled !== false;
  if (runtime.groupAttachmentCacheTtlSec !== undefined) config.groupAttachmentCacheTtlSec = num(runtime.groupAttachmentCacheTtlSec, 86400, 60, 604800);
  if (runtime.groupAttachmentCacheMaxMb !== undefined) config.groupAttachmentCacheMaxMb = num(runtime.groupAttachmentCacheMaxMb, 512, 16, 4096);
  if (runtime.scenes) {
    config.scenes = {
      c2c: sceneSettings(runtime.scenes.c2c, config.scenes.c2c),
      group: sceneSettings(runtime.scenes.group, config.scenes.group),
    };
  }
  return config;
}

export function saveConfig(config: BridgeConfig) {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const temp = `${CONFIG_PATH}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify({ ...config, appSecret: process.env.QQ_BOT_APP_SECRET ? undefined : config.appSecret }, null, 2) + "\n", { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, CONFIG_PATH);
}

function writePrivateJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
}

/** Migrate legacy streaming-enabled installations to the stable non-streaming profile. */
export function disableStreaming(): { configBackup?: string; runtimeBackup?: string; changed: boolean } {
  const stamp = Date.now();
  let changed = false;
  let configBackup: string | undefined;
  let runtimeBackup: string | undefined;
  if (existsSync(CONFIG_PATH)) {
    const disk = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
    const c2c = disk.scenes?.c2c || {};
    const group = disk.scenes?.group || {};
    if (disk.streamReplies === true || c2c.streamReplies === true || group.streamReplies === true) {
      configBackup = `${CONFIG_PATH}.pre-nonstream.${stamp}.bak`;
      writeFileSync(configBackup, readFileSync(CONFIG_PATH), { mode: 0o600 });
      disk.streamReplies = false;
      disk.scenes = { ...disk.scenes, c2c: { ...c2c, streamReplies: false }, group: { ...group, streamReplies: false } };
      writePrivateJson(CONFIG_PATH, disk);
      changed = true;
    }
  }
  if (existsSync(RUNTIME_PATH)) {
    const runtime = JSON.parse(readFileSync(RUNTIME_PATH, "utf8"));
    const c2c = runtime.config?.scenes?.c2c || {};
    const group = runtime.config?.scenes?.group || {};
    if (runtime.config?.streamReplies === true || c2c.streamReplies === true || group.streamReplies === true) {
      runtimeBackup = `${RUNTIME_PATH}.pre-nonstream.${stamp}.bak`;
      writeFileSync(runtimeBackup, readFileSync(RUNTIME_PATH), { mode: 0o600 });
      runtime.config = runtime.config || {};
      runtime.config.streamReplies = false;
      runtime.config.scenes = { ...runtime.config.scenes, c2c: { ...c2c, streamReplies: false }, group: { ...group, streamReplies: false } };
      writePrivateJson(RUNTIME_PATH, runtime);
      changed = true;
    }
  }
  return { configBackup, runtimeBackup, changed };
}

export function readState<T>(fallback: T): T {
  try { return existsSync(STATE_PATH) ? JSON.parse(readFileSync(STATE_PATH, "utf8")) : fallback; }
  catch { return fallback; }
}

export function writeState(state: unknown) {
  mkdirSync(dirname(STATE_PATH), { recursive: true, mode: 0o700 });
  const temp = `${STATE_PATH}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, STATE_PATH);
  chmodSync(STATE_PATH, 0o600);
}
