import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import type { BridgeConfig } from "./config.ts";
import { authorize, authorizeInteraction, parseInbound, parseInteraction, parseGroupEvent, type QqInbound, type QqInteraction, type QqGroupEvent } from "./security.ts";
import type { QqKeyboard } from "./interactions.ts";
import { MAX_ATTACHMENT_BYTES } from "./attachments.ts";
import { logEvent } from "./logger.ts";
import { RateLimiter, rateLimitPolicy } from "./rate-limit.ts";
import { ApiCircuitBreaker } from "./api-circuit.ts";

export type ClientEvents = {
  status: [state: "connecting" | "ready" | "disconnected" | "error", detail?: string];
  message: [msg: QqInbound];
  groupContext: [msg: QqInbound];
  groupEvent: [event: QqGroupEvent];
  interaction: [interaction: QqInteraction];
  unknownUser: [openid: string, kind: string];
};

type Envelope = { op: number; s?: number; t?: string; id?: string; d?: any };
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  const timer = setTimeout(done, ms);
  function done() { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); }
  signal?.addEventListener("abort", done, { once: true });
});

function replySource(msg: QqInbound, seq: number) {
  if (msg.activeOnly) return {};
  return msg.interactionId ? { event_id: msg.interactionId } : msg.messageId ? { msg_id: msg.messageId, msg_seq: seq } : {};
}

function replyContextError(code: unknown): boolean {
  return [304103, 40034005, 40034024, 40034025, 40034026].includes(Number(code));
}

export class QqClient extends EventEmitter<ClientEvents> {
  private sentMessages = new Map<string, string>();
  private passiveReplies = new Map<string, number>();
  private uploadJobs = new Map<string, { uploadId: string; blockSize: number; parts: any[]; completed: Set<number> }>();
  private materialCache = new Map<string, { url: string; imageId: string; previewUrl: string; ttl: number }>();
  private limiter = new RateLimiter();
  private circuit = new ApiCircuitBreaker();
  private token = "";
  private tokenPromise?: Promise<string>;;
  private expiresAt = 0;
  private socket?: WebSocket;
  private heartbeat?: ReturnType<typeof setInterval>;
  private stopped = true;
  private attempt = 0;
  private lastSeq = 0;
  private lastHeartbeatAck = 0;
  private sessionId = "";
  private status: "connecting" | "ready" | "disconnected" | "error" = "disconnected";

  readonly config: BridgeConfig;
  private fetcher: typeof fetch;
  constructor(config: BridgeConfig, fetcher: typeof fetch = fetch) { super(); this.config = config; this.fetcher = fetcher; }

  get apiBase() { return this.config.sandbox ? "https://api.sgroup.qq.com" : "https://api.bot.qq.com"; }
  get connected() { return this.status === "ready"; }

  private async request(url: string, init: RequestInit): Promise<Response> {
    let body: unknown;
    if (typeof init.body === "string") { try { body = JSON.parse(init.body); } catch {} }
    const policy = rateLimitPolicy(url, body);
    const circuitKey = url.includes("getAppAccessToken") ? "auth" : url.includes("stream_messages") ? "stream" : url.includes("/interactions/") ? "interaction" : url.includes("/messages") ? "message" : "default";
    for (let attempt = 0; ; attempt++) {
      await this.circuit.wait(circuitKey);
      await this.limiter.wait(policy);
      const response = await this.fetcher(url, init);
      if (response.ok) this.circuit.success(circuitKey);
      else this.circuit.failure(circuitKey);
      const retryAfter = Number(response.headers.get("retry-after") || 0);
      let streamLimited = false;
      if (url.includes("stream_messages")) {
        try { const data: any = await response.clone().json(); streamLimited = Number(data.code ?? data.err_code) === 50002; } catch {}
      }
      if (attempt < 3 && (response.status === 429 || streamLimited)) {
        const delay = retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** attempt;
        logEvent("api.rate_limited", { url, attempt, delay });
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }
      return response;
    }
  }

  private setStatus(state: typeof this.status, detail?: string) { this.status = state; this.emit("status", state, detail); }

  private getToken(signal?: AbortSignal): Promise<string> {
    if (this.token && Date.now() < this.expiresAt - 60_000) return Promise.resolve(this.token);
    if (this.tokenPromise) return this.tokenPromise;
    this.tokenPromise = this.fetchToken(signal).finally(() => { this.tokenPromise = undefined; });
    return this.tokenPromise;
  }

  private async fetchToken(signal?: AbortSignal): Promise<string> {
    const response = await this.request(`https://api.bot.qq.com/app/getAppAccessToken`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ appId: this.config.appId, clientSecret: this.config.appSecret }),
      signal: signal ?? AbortSignal.timeout(15_000),
    });
    const data: any = await response.json();
    if (!response.ok || !data.access_token || (data.code !== undefined && Number(data.code) !== 0)) {
      throw new Error(`QQ token request failed (HTTP ${response.status}, code ${data.code ?? "none"})`);
    }
    this.token = String(data.access_token);
    this.expiresAt = Date.now() + Number(data.expires_in || 7200) * 1000;
    return this.token;
  }

  private applyPassiveBudget(msg: QqInbound): QqInbound {
    if (msg.activeOnly || !msg.messageId || msg.interactionId) return msg;
    const limit = msg.kind === "group" ? this.config.groupPassiveReplyLimit : 4;
    const used = this.passiveReplies.get(msg.messageId) || 0;
    if (used < limit) {
      this.passiveReplies.set(msg.messageId, used + 1);
      return msg;
    }
    logEvent("message.passive_budget_exceeded", { messageId: msg.messageId, kind: msg.kind, limit });
    return { ...msg, activeOnly: true, messageId: "", interactionId: undefined, referenceId: undefined };
  }

  private async getJson<T>(path: string): Promise<T> {
    const token = await this.getToken();
    const response = await this.request(`${this.apiBase}${path}`, { headers: { Authorization: `QQBot ${token}` }, signal: AbortSignal.timeout(20_000) });
    const data: any = await response.json().catch(() => ({}));
    if (!response.ok || (data.code !== undefined && Number(data.code) !== 0) || (data.err_code !== undefined && Number(data.err_code) !== 0)) {
      const code = data.code ?? data.err_code ?? "none";
      if (Number(code) === 11253) throw new Error("QQ 应用无该接口访问权限（11253），需平台白名单或额外授权");
      throw new Error(`QQ API failed (HTTP ${response.status}, code ${code})`);
    }
    return data as T;
  }

  getGroupInfo(groupOpenid: string) { return this.getJson<any>(`/v2/groups/${encodeURIComponent(groupOpenid)}/info`); }
  getGroupAnnouncements(groupOpenid: string, cursor = "", limit = 10) { return this.getJson<any>(`/v2/groups/${encodeURIComponent(groupOpenid)}/announces?cursor=${encodeURIComponent(cursor)}&limit=${Math.max(1, Math.min(50, limit))}`); }
  getGroupBotState(groupOpenid: string) { return this.getJson<any>(`/v2/groups/${encodeURIComponent(groupOpenid)}/bot_state`); }
  getGroupMembers(groupOpenid: string, cursor = "") { return this.getJson<any>(`/v2/groups/${encodeURIComponent(groupOpenid)}/members?cursor=${encodeURIComponent(cursor)}`); }
  getGroupMember(groupOpenid: string, memberOpenid: string) { return this.getJson<any>(`/v2/groups/${encodeURIComponent(groupOpenid)}/members/${encodeURIComponent(memberOpenid)}`); }

  private async postJson<T>(path: string, body: unknown): Promise<T> {
    const token = await this.getToken();
    const response = await this.request(`${this.apiBase}${path}`, {
      method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    });
    const data: any = await response.json().catch(() => ({}));
    if (!response.ok || (data.code !== undefined && Number(data.code) !== 0) || (data.err_code !== undefined && Number(data.err_code) !== 0)) {
      const code = data.code ?? data.err_code ?? "none";
      if (Number(code) === 11253) throw new Error("QQ 应用无该接口访问权限（11253），需平台白名单或额外授权");
      throw new Error(`QQ API failed (HTTP ${response.status}, code ${code})`);
    }
    return data as T;
  }

  private async patchJson<T>(path: string, body: unknown): Promise<T> {
    const token = await this.getToken();
    const response = await this.request(`${this.apiBase}${path}`, {
      method: "PATCH", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    });
    const data: any = await response.json().catch(() => ({}));
    if (!response.ok || (data.code !== undefined && Number(data.code) !== 0) || (data.err_code !== undefined && Number(data.err_code) !== 0)) {
      const code = data.code ?? data.err_code ?? "none";
      if (Number(code) === 11253) throw new Error("QQ 应用无该接口访问权限（11253），需平台白名单或额外授权");
      throw new Error(`QQ API failed (HTTP ${response.status}, code ${code})`);
    }
    return data as T;
  }

  private async deleteJson<T>(path: string): Promise<T> {
    const token = await this.getToken();
    const response = await this.request(`${this.apiBase}${path}`, {
      method: "DELETE", headers: { Authorization: `QQBot ${token}` }, signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text().catch(() => "");
    const data: any = text ? JSON.parse(text) : {};
    if (!response.ok || (data.code !== undefined && Number(data.code) !== 0) || (data.err_code !== undefined && Number(data.err_code) !== 0)) {
      const code = data.code ?? data.err_code ?? "none";
      if (Number(code) === 11253) throw new Error("QQ 应用无该接口访问权限（11253），需平台白名单或额外授权");
      throw new Error(`QQ API failed (HTTP ${response.status}, code ${code})`);
    }
    return data as T;
  }

  removeGroupMembers(groupOpenid: string, memberOpenids: string[]) { return this.postJson<any>(`/v2/groups/${encodeURIComponent(groupOpenid)}/batch_remove_members`, { member_openids: memberOpenids }); }
  getGroupBlacklist(groupOpenid: string, cursor = "", limit = 20) { return this.getJson<any>(`/v2/groups/${encodeURIComponent(groupOpenid)}/member_blacklist?cursor=${encodeURIComponent(cursor)}&limit=${Math.max(1, Math.min(100, limit))}`); }
  modifyGroupBlacklist(groupOpenid: string, op: "add" | "del", memberOpenids: string[]) { return this.postJson<any>(`/v2/groups/${encodeURIComponent(groupOpenid)}/member_blacklist`, { op, member_openids: memberOpenids }); }
  getGroupMuteState(groupOpenid: string) { return this.getJson<any>(`/v2/groups/${encodeURIComponent(groupOpenid)}/restrict_chat_setting`); }
  setGroupMemberMute(groupOpenid: string, members: Array<{ op: "add" | "update" | "del"; member_openid: string; mute_expire_at?: string }>) { return this.postJson<any>(`/v2/groups/${encodeURIComponent(groupOpenid)}/restrict_chat_setting`, { members }); }
  getGroupJoinRequests(groupOpenid: string, cursor = "", limit = 20) { return this.getJson<any>(`/v2/groups/${encodeURIComponent(groupOpenid)}/join_request_list?cursor=${encodeURIComponent(cursor)}&limit=${Math.max(1, Math.min(50, limit))}`); }
  approveGroupJoinRequest(groupOpenid: string, memberOpenid: string, body: { op: "approve" | "decline"; join_request_id?: string; reject_reason?: string; add_to_member_blacklist?: boolean }) { return this.postJson<any>(`/v2/groups/${encodeURIComponent(groupOpenid)}/approval_join_request/${encodeURIComponent(memberOpenid)}`, body); }
  listJoinApprovalStrategies(cursor = "", limit = 20) { return this.getJson<any>(`/v2/groups/join_approval_strategy?cursor=${encodeURIComponent(cursor)}&limit=${Math.max(1, Math.min(50, limit))}`); }
  createJoinApprovalStrategy(body: { group_openids: string[]; is_enable?: string; expire_at?: string; remark?: string }) { return this.postJson<any>("/v2/groups/join_approval_strategy", body); }
  updateJoinApprovalStrategy(strategyId: string, body: { is_enable?: string; expire_at?: string; remark?: string; group_action?: { op: "add" | "del"; group_openids: string[] } }) { return this.patchJson<any>(`/v2/groups/join_approval_strategy/${encodeURIComponent(strategyId)}`, body); }
  executeJoinApprovalStrategy(strategyId: string) { return this.postJson<any>(`/v2/groups/join_approval_strategy/${encodeURIComponent(strategyId)}/execute`, {}); }
  modifyJoinApprovalWhitelist(strategyId: string, op: "add" | "del", whitelistUsers: string[]) { return this.postJson<any>(`/v2/groups/join_approval_strategy/${encodeURIComponent(strategyId)}/whitelist_users`, { op, whitelist_users: whitelistUsers }); }
  deleteJoinApprovalStrategy(strategyId: string) { return this.deleteJson<any>(`/v2/groups/join_approval_strategy/${encodeURIComponent(strategyId)}`); }

  async start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.attempt = 0;
    this.lastSeq = 0;
    this.sessionId = "";
    void this.loop();
  }

  private async loop() {
    while (!this.stopped) {
      try {
        this.setStatus("connecting");
        const token = await this.getToken();
        if (this.stopped) return;
        const gatewayResponse = await this.request(`${this.apiBase}/gateway`, { headers: { Authorization: `QQBot ${token}` }, signal: AbortSignal.timeout(15_000) });
        const gateway: any = await gatewayResponse.json();
        if (!gatewayResponse.ok || !gateway.url) throw new Error(`QQ gateway failed (HTTP ${gatewayResponse.status}, code ${gateway.code ?? "none"})`);
        await this.connect(gateway.url, token);
        this.attempt = 0;
      } catch (error) {
        if (this.stopped) return;
        this.setStatus("error", error instanceof Error ? error.message : String(error));
      }
      if (this.stopped) return;
      await sleep(Math.min(60_000, 1000 * 2 ** this.attempt++) + Math.random() * 500);
    }
  }

  private async connect(url: string, token: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const socket = new WebSocket(url);
      this.socket = socket;
      let readyTimer: ReturnType<typeof setTimeout> | undefined;
      const finish = (error?: Error) => { if (!settled) { settled = true; if (error) reject(error); } };
      const cleanup = () => {
        if (readyTimer) clearTimeout(readyTimer);
        readyTimer = undefined;
        if (this.heartbeat) clearInterval(this.heartbeat);
        this.heartbeat = undefined;
      };
      readyTimer = setTimeout(() => {
        finish(new Error("QQ WebSocket ready timeout"));
        socket.close(4000, "Ready timeout");
      }, 20_000);
      socket.addEventListener("message", (event) => {
        try {
          this.handle(JSON.parse(String(event.data)), token, finish, () => socket.readyState === WebSocket.OPEN);
          if (this.status === "ready" && readyTimer) { clearTimeout(readyTimer); readyTimer = undefined; }
        }
        catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
      });
      socket.addEventListener("error", () => { finish(new Error("QQ WebSocket connection error")); socket.close(); });
      socket.addEventListener("close", (event) => {
        cleanup();
        const reason = event.reason ? `: ${event.reason.slice(0, 200)}` : "";
        logEvent("connection.closed", { code: event.code, reason: event.reason || "" });
        if (event.code === 4009) {
          this.sessionId = "";
          this.lastSeq = 0;
        }
        finish(new Error(`QQ WebSocket closed (${event.code})${reason}`));
      });
    });
  }

  private handle(data: Envelope, token: string, ready: (error?: Error) => void, send: () => boolean) {
    if (typeof data.s === "number") this.lastSeq = Math.max(this.lastSeq, data.s);
    if (data.op === 10) {
      const interval = Number(data.d?.heartbeat_interval || 45_000);
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.lastHeartbeatAck = Date.now();
      const resume = Boolean(this.sessionId);
      logEvent("connection.identify", { resume, sessionId: this.sessionId || undefined, lastSeq: this.lastSeq });
      this.heartbeat = setInterval(() => {
        if (!send()) return;
        if (Date.now() - this.lastHeartbeatAck > interval * 2) {
          logEvent("connection.heartbeat_timeout", { interval, lastAckMs: Date.now() - this.lastHeartbeatAck });
          this.socket?.close(4000, "Heartbeat timeout");
          return;
        }
        this.socket?.send(JSON.stringify({ op: 1, d: this.lastSeq }));
      }, interval);
      this.socket?.send(JSON.stringify(resume ? { op: 6, d: {
        token: `QQBot ${token}`, session_id: this.sessionId, seq: this.lastSeq,
      } } : { op: 2, d: {
        token: `QQBot ${token}`, intents: (1 << 25) | (1 << 26) | (this.config.groupMemberEvents ? 1 << 24 : 0), shard: [0, 1], properties: { $os: process.platform, $browser: "pi-qq-link", $device: "pi" },
      } }));
    } else if (data.op === 11) {
      this.lastHeartbeatAck = Date.now();
    } else if (data.op === 0 && (data.t === "READY" || data.t === "RESUMED")) {
      this.sessionId = String(data.d?.session_id || this.sessionId);
      this.attempt = 0;
      this.setStatus("ready");
      logEvent("connection.ready", { sessionId: this.sessionId });
    } else if (data.op === 0 && data.t === "INTERACTION_CREATE") {
      logEvent("interaction.received", { id: String(data.id || data.d?.id || ""), type: Number(data.d?.type || 0), scene: String(data.d?.scene || "") });
      const interaction = parseInteraction(data.t, data.d, data.id || "");
      if (interaction) {
        const reason = authorizeInteraction(interaction, this.config);
        if (reason === "user_not_allowed") { void this.respondInteraction(interaction.id, 4).catch(() => {}); this.emit("unknownUser", interaction.authorOpenid, interaction.kind); }
        else if (reason === "group_not_allowed") { void this.respondInteraction(interaction.id, 4).catch(() => {}); this.emit("unknownUser", interaction.conversationOpenid, "group"); }
        else this.emit("interaction", interaction);
      } else {
        logEvent("interaction.ignored", { reason: "unsupported_or_malformed", id: String(data.id || data.d?.id || ""), type: Number(data.d?.type || 0), scene: String(data.d?.scene || "") });
      }
    } else if (data.op === 0 && data.t) {
      const groupEvent = parseGroupEvent(data.t, data.d);
      if (groupEvent) {
        logEvent("group.event", { type: groupEvent.type, groupOpenid: groupEvent.groupOpenid });
        if (this.config.allowedGroupOpenids.includes(groupEvent.groupOpenid)) this.emit("groupEvent", groupEvent);
        return;
      }
      const msg = parseInbound(data.t, data.d, data.id || "");
      if (msg) {
        if (msg.kind === "group" && this.config.groupContextEnabled && this.config.allowedGroupOpenids.includes(msg.conversationOpenid)) this.emit("groupContext", msg);
        const reason = authorize(msg, this.config);
        if (reason === "user_not_allowed") {
          if (!(msg.kind === "group" && this.config.groupContextEnabled)) this.emit("unknownUser", msg.authorOpenid, msg.kind);
        } else if (reason === "group_not_allowed") this.emit("unknownUser", msg.conversationOpenid, "group");
        else if (!reason) this.emit("message", msg);
      }
    } else if (data.op === 9) {
      logEvent("connection.invalid_session", { lastSeq: this.lastSeq });
      this.sessionId = "";
      this.lastSeq = 0;
      this.socket?.close(4008, "Invalid session");
    }
  }

  async inputNotify(msg: QqInbound, seconds = 60, seq = 1): Promise<void> {
    if (msg.kind !== "c2c") return;
    const token = await this.getToken();
    const response = await this.request(`${this.apiBase}/v2/users/${encodeURIComponent(msg.conversationOpenid)}/messages`, {
      method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ msg_type: 6, input_notify: { input_type: 1, input_second: Math.min(60, Math.max(1, seconds)) }, ...replySource(msg, seq) }),
      signal: AbortSignal.timeout(20_000),
    });
    const data: any = await response.json().catch(() => ({}));
    if (!response.ok || (data.err_code !== undefined && Number(data.err_code) !== 0)) throw new Error(`QQ input notify failed (HTTP ${response.status}, code ${data.err_code ?? "none"})`);
  }

  async streamReply(msg: QqInbound, content: string, index: number, seq: number, streamMsgId?: string, state: 1 | 10 = 1): Promise<string> {
    if (msg.kind !== "c2c") throw new Error("QQ 流式消息仅支持单聊");
    const token = await this.getToken();
    for (let attempt = 0; attempt < 2; attempt++) {
      let response: Response;
      try {
        response = await this.request(`${this.apiBase}/v2/users/${encodeURIComponent(msg.conversationOpenid)}/stream_messages`, {
          method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json; charset=utf-8" },
          body: JSON.stringify({ input_mode: "replace", input_state: state, index, content_type: "markdown", content_raw: content, ...replySource(msg, seq), ...(streamMsgId ? { stream_msg_id: streamMsgId } : {}) }),
          signal: AbortSignal.timeout(20_000),
        });
      } catch (error) {
        if (state === 10 && attempt === 0) { await sleep(300); continue; }
        throw error;
      }
      const data: any = await response.json().catch(() => ({}));
      if (response.ok && data.id && (data.err_code === undefined || Number(data.err_code) === 0)) {
        this.sentMessages.set(`${msg.kind}:${msg.conversationOpenid}`, String(data.id));
        return String(data.id);
      }
      const error = new Error(`QQ stream reply failed (HTTP ${response.status}, code ${data.err_code ?? data.code ?? "none"}, message ${data.message || data.msg || "none"}, trace ${data.trace_id || "none"})`);
      if (state === 10 && attempt === 0 && response.status >= 500) { await sleep(300); continue; }
      throw error;
    }
    throw new Error("QQ stream final retry exhausted");
  }

  async reply(msg: QqInbound, text: string, seq: number, keyboard?: QqKeyboard, markdown = false): Promise<string | undefined> {
    msg = this.applyPassiveBudget(msg);
    const token = await this.getToken();
    const base = msg.kind === "group" ? `/v2/groups/${encodeURIComponent(msg.conversationOpenid)}/messages` : `/v2/users/${encodeURIComponent(msg.conversationOpenid)}/messages`;
    const source = replySource(msg, seq);
    const reference = !msg.activeOnly && this.config.quoteReplies && msg.referenceId ? { message_reference: { message_id: msg.referenceId } } : {};
    const payload = (src: object, ref: object) => JSON.stringify(keyboard
      ? { msg_type: 2, markdown: { content: markdown ? text : text.replace(/[\\`*_[\]<>]/g, "\\$&"), force_verify_image_resource: this.config.verifyMarkdownImages }, ...src, ...ref, keyboard }
      : markdown
        ? { msg_type: 2, markdown: { content: text, force_verify_image_resource: this.config.verifyMarkdownImages }, ...src, ...ref }
        : { msg_type: 0, content: text, ...src, ...ref });
    // Never automatically retry transport failures: a timeout may mean QQ already accepted the message.
    let response = await this.request(`${this.apiBase}${base}`, {
      method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json; charset=utf-8" },
      body: payload(source, reference), signal: AbortSignal.timeout(20_000),
    });
    let data: any = await response.json().catch(() => ({}));
    if ((!response.ok || Number(data.err_code ?? 0) !== 0) && Object.keys(source).length && replyContextError(data.err_code)) {
      logEvent("message.active_fallback", { messageId: msg.messageId, kind: msg.kind, code: Number(data.err_code), reason: "invalid_reply_context" });
      response = await this.request(`${this.apiBase}${base}`, {
        method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json; charset=utf-8" },
        body: payload({}, {}), signal: AbortSignal.timeout(20_000),
      });
      data = await response.json().catch(() => ({}));
    }
    if (!response.ok || (data.err_code !== undefined && Number(data.err_code) !== 0)) {
      throw new Error(`QQ reply failed (HTTP ${response.status}, code ${data.err_code ?? "none"})`);
    }
    if (data.id) this.sentMessages.set(`${msg.kind}:${msg.conversationOpenid}`, String(data.id));
    return data.id ? String(data.id) : undefined;
  }

  wasSent(msg: QqInbound, messageId: string) { return this.sentMessages.get(`${msg.kind}:${msg.conversationOpenid}`) === messageId; }

  async recall(msg: QqInbound, messageId?: string): Promise<string> {
    const id = messageId || this.sentMessages.get(`${msg.kind}:${msg.conversationOpenid}`);
    if (!id) throw new Error("没有可撤回的机器人消息");
    const token = await this.getToken();
    const scope = msg.kind === "group" ? `groups/${encodeURIComponent(msg.conversationOpenid)}` : `users/${encodeURIComponent(msg.conversationOpenid)}`;
    const response = await this.request(`${this.apiBase}/v2/${scope}/messages/${encodeURIComponent(id)}`, { method: "DELETE", headers: { Authorization: `QQBot ${token}` }, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`QQ 撤回失败（HTTP ${response.status}）`);
    this.sentMessages.delete(`${msg.kind}:${msg.conversationOpenid}`);
    return id;
  }

  async downloadAttachment(url: string): Promise<{ data: Buffer; contentType: string }> {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("附件协议不受支持");
    const token = await this.getToken();
    const response = await this.request(parsed.href, { headers: { Authorization: `QQBot ${token}` }, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`附件下载失败（HTTP ${response.status}）`);
    const length = Number(response.headers.get("content-length") || 0);
    if (length > MAX_ATTACHMENT_BYTES) throw new Error("附件超过 10 MB 限制");
    if (!response.body) {
      const data = Buffer.from(await response.arrayBuffer());
      if (data.length > MAX_ATTACHMENT_BYTES) throw new Error("附件超过 10 MB 限制");
      return { data, contentType: response.headers.get("content-type") || "" };
    }
    const reader = response.body.getReader();
    const chunks: Buffer[] = []; let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_ATTACHMENT_BYTES) { await reader.cancel(); throw new Error("附件超过 10 MB 限制"); }
      chunks.push(Buffer.from(value));
    }
    return { data: Buffer.concat(chunks), contentType: response.headers.get("content-type") || "" };
  }

  async uploadMaterialImage(filePath: string): Promise<{ url: string; imageId: string; previewUrl: string; ttl: number }> {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error("图片路径不是文件");
    if (info.size > 10 * 1024 * 1024) throw new Error("素材图片不能超过 10 MB");
    const data = await readFile(filePath);
    const ext = basename(filePath).toLowerCase().match(/\.(png|jpe?g|gif|webp)$/)?.[1];
    if (!ext) throw new Error("素材仅支持 PNG、JPEG、GIF、WebP");
    const contentType = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext}`;
    const md5 = createHash("md5").update(data).digest("hex");
    const cacheKey = `${md5}:${data.length}`;
    const cached = this.materialCache.get(cacheKey);
    if (cached) return cached;
    const token = await this.getToken();
    const prepare = await this.request(`${this.apiBase}/v2/media-images/prepare`, {
      method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ file_name: basename(filePath), file_size: data.length, content_type: contentType, md5, sha1: createHash("sha1").update(data).digest("hex") }),
      signal: AbortSignal.timeout(30_000),
    });
    const prepared: any = await prepare.json().catch(() => ({}));
    if (!prepare.ok || !prepared.upload_id || !prepared.presigned_url) throw new Error(`QQ 素材预上传失败（HTTP ${prepare.status}，code ${prepared.code ?? "none"}）`);
    const put = await this.request(String(prepared.presigned_url), { method: "PUT", headers: { "content-type": contentType }, body: new Uint8Array(data), signal: AbortSignal.timeout(120_000) });
    if (!put.ok) throw new Error(`QQ 素材上传失败（HTTP ${put.status}）`);
    const etag = put.headers.get("etag")?.replace(/^"+|"+$/g, "") || md5;
    const complete = await this.request(`${this.apiBase}/v2/media-images/complete`, {
      method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ upload_id: prepared.upload_id, md5: etag }),
      signal: AbortSignal.timeout(30_000),
    });
    const uploaded: any = await complete.json().catch(() => ({}));
    if (!complete.ok || !uploaded.url) throw new Error(`QQ 素材完成失败（HTTP ${complete.status}，code ${uploaded.code ?? "none"}）`);
    const result = { url: String(uploaded.url), imageId: String(uploaded.image_id || ""), previewUrl: String(uploaded.preview_url || ""), ttl: Number(uploaded.ttl || 0) };
    this.materialCache.set(cacheKey, result);
    if (this.materialCache.size > 100) this.materialCache.delete(this.materialCache.keys().next().value!);
    logEvent("media.material_uploaded", { file_name: basename(filePath), size: data.length, image_id: result.imageId });
    return result;
  }

  async sendMedia(msg: QqInbound, filePath: string, fileType: 1 | 2 | 3 | 4, seq: number): Promise<string | undefined> {
    msg = this.applyPassiveBudget(msg);
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error("发送路径不是文件");
    if (info.size > 200 * 1024 * 1024) throw new Error("文件超过 200 MB 硬限制");
    const token = await this.getToken();
    const scope = msg.kind === "group" ? `groups/${encodeURIComponent(msg.conversationOpenid)}` : `users/${encodeURIComponent(msg.conversationOpenid)}`;
    const data = await readFile(filePath);
    let fileInfo: string;
    if (data.length > 5 * 1024 * 1024) fileInfo = await this.uploadChunked(token, scope, filePath, fileType, data);
    else {
      const upload = await this.request(`${this.apiBase}/v2/${scope}/files`, {
        method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ file_type: fileType, file_name: basename(filePath), file_data: data.toString("base64"), srv_send_msg: false }),
        signal: AbortSignal.timeout(30_000),
      });
      const uploaded: any = await upload.json().catch(() => ({}));
      if (!upload.ok || !uploaded.file_info || (uploaded.code !== undefined && Number(uploaded.code) !== 0)) throw new Error(`QQ 媒体上传失败（HTTP ${upload.status}，code ${uploaded.code ?? "none"}）`);
      fileInfo = String(uploaded.file_info);
    }
    const source = replySource(msg, seq);
    let response = await this.request(`${this.apiBase}/v2/${scope}/messages`, {
      method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ msg_type: 7, media: { file_info: fileInfo }, ...source }),
      signal: AbortSignal.timeout(20_000),
    });
    let result: any = await response.json().catch(() => ({}));
    if ((!response.ok || Number(result.err_code ?? 0) !== 0) && Object.keys(source).length && replyContextError(result.err_code)) {
      logEvent("message.active_fallback", { messageId: msg.messageId, kind: msg.kind, code: Number(result.err_code), reason: "invalid_reply_context", media: true });
      response = await this.request(`${this.apiBase}/v2/${scope}/messages`, {
        method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ msg_type: 7, media: { file_info: fileInfo } }),
        signal: AbortSignal.timeout(20_000),
      });
      result = await response.json().catch(() => ({}));
    }
    if (!response.ok || (result.err_code !== undefined && Number(result.err_code) !== 0)) {
      logEvent("media.send_failed", { messageId: msg.messageId, kind: msg.kind, fileType, error: `HTTP ${response.status}, code ${result.err_code ?? "none"}` });
      throw new Error(`QQ 媒体消息发送失败（HTTP ${response.status}，code ${result.err_code ?? "none"})`);
    }
    if (result.id) this.sentMessages.set(`${msg.kind}:${msg.conversationOpenid}`, String(result.id));
    return result.id ? String(result.id) : undefined;
  }

  async sendMediaFromUrl(msg: QqInbound, url: string, fileType: 1 | 2 | 3 | 4, seq: number): Promise<string | undefined> {
    msg = this.applyPassiveBudget(msg);
    const target = new URL(url);
    if (target.protocol !== "https:") throw new Error("媒体 URL 必须使用 HTTPS");
    const token = await this.getToken();
    const scope = msg.kind === "group" ? `groups/${encodeURIComponent(msg.conversationOpenid)}` : `users/${encodeURIComponent(msg.conversationOpenid)}`;
    const upload = await this.request(`${this.apiBase}/v2/${scope}/files`, {
      method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ url, file_type: fileType, srv_send_msg: false }), signal: AbortSignal.timeout(60_000),
    });
    const uploaded: any = await upload.json().catch(() => ({}));
    if (!upload.ok || !uploaded.file_info || (uploaded.code !== undefined && Number(uploaded.code) !== 0)) throw new Error(`QQ URL 媒体上传失败（HTTP ${upload.status}，code ${uploaded.code ?? "none"}）`);
    const source = replySource(msg, seq);
    let response = await this.request(`${this.apiBase}/v2/${scope}/messages`, {
      method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ msg_type: 7, media: { file_info: uploaded.file_info }, ...source }), signal: AbortSignal.timeout(20_000),
    });
    let result: any = await response.json().catch(() => ({}));
    if ((!response.ok || Number(result.err_code ?? 0) !== 0) && Object.keys(source).length && replyContextError(result.err_code)) {
      response = await this.request(`${this.apiBase}/v2/${scope}/messages`, {
        method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ msg_type: 7, media: { file_info: uploaded.file_info } }), signal: AbortSignal.timeout(20_000),
      });
      result = await response.json().catch(() => ({}));
    }
    if (!response.ok || (result.err_code !== undefined && Number(result.err_code) !== 0)) throw new Error(`QQ URL 媒体发送失败（HTTP ${response.status}，code ${result.err_code ?? "none"}）`);
    if (result.id) this.sentMessages.set(`${msg.kind}:${msg.conversationOpenid}`, String(result.id));
    return result.id ? String(result.id) : undefined;
  }

  private async uploadChunked(token: string, scope: string, filePath: string, fileType: 1 | 2 | 3 | 4, data: Buffer): Promise<string> {
    const md5 = (value: Buffer) => createHash("md5").update(value).digest("hex");
    const jobKey = `${scope}:${fileType}:${basename(filePath)}:${data.length}:${md5(data)}`;
    let job = this.uploadJobs.get(jobKey);
    if (!job) {
      const prepare = await this.request(`${this.apiBase}/v2/${scope}/upload_prepare`, {
        method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ file_type: fileType, file_size: String(data.length), file_name: basename(filePath), md5: md5(data), sha1: createHash("sha1").update(data).digest("hex"), md5_10m: md5(data.subarray(0, 10_002_432)) }),
        signal: AbortSignal.timeout(30_000),
      });
      const prepared: any = await prepare.json().catch(() => ({}));
      if (Number(prepared.code) === 40093002 || Number(prepared.err_code) === 40093002) throw new Error("QQ 今日上传配额已满，请明天再试");
      if (!prepare.ok || !prepared.upload_id || !Array.isArray(prepared.parts)) throw new Error(`QQ 分片预上传失败（HTTP ${prepare.status}，code ${prepared.code ?? "none"}）`);
      job = { uploadId: String(prepared.upload_id), blockSize: Number(prepared.block_size), parts: prepared.parts, completed: new Set() };
      this.uploadJobs.set(jobKey, job);
      logEvent("media.chunk_prepared", { file_name: basename(filePath), size: data.length, parts: prepared.parts.length });
    }
    for (const part of job.parts) {
      if (job.completed.has(Number(part.index))) continue;
      const start = (Number(part.index) - 1) * job.blockSize;
      const chunk = data.subarray(start, start + Number(part.block_size));
      let finish: Response | undefined;
      for (let attempt = 0; attempt < 4; attempt++) {
        const put = await this.request(String(part.presigned_url), { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array(chunk), signal: AbortSignal.timeout(120_000) });
        if (!put.ok) throw new Error(`QQ 分片 ${part.index} 上传失败（HTTP ${put.status}）`);
        await new Promise((resolve) => setTimeout(resolve, 500));
        finish = await this.request(`${this.apiBase}/v2/${scope}/upload_part_finish`, {
          method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ upload_id: job.uploadId, part_index: Number(part.index), block_size: String(chunk.length), md5: md5(chunk) }),
          signal: AbortSignal.timeout(30_000),
        });
        if (finish.ok) break;
        if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
      }
      if (!finish?.ok) throw new Error(`QQ 分片 ${part.index} 确认失败（HTTP ${finish?.status ?? "unknown"}）：${finish ? await finish.text() : ""}`);
      logEvent("media.chunk_done", { file_name: basename(filePath), part: part.index, size: chunk.length, completed: job.completed.size, total: job.parts.length });
      job.completed.add(Number(part.index));
    }
    const merge = await this.request(`${this.apiBase}/v2/${scope}/files`, {
      method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ file_type: fileType, file_name: basename(filePath), upload_id: job.uploadId, srv_send_msg: false }),
      signal: AbortSignal.timeout(60_000),
    });
    const merged: any = await merge.json().catch(() => ({}));
    if (Number(merged.code) === 40093002 || Number(merged.err_code) === 40093002) throw new Error("QQ 今日上传配额已满，请明天再试");
    if (!merge.ok || !merged.file_info) throw new Error(`QQ 分片合并失败（HTTP ${merge.status}，code ${merged.code ?? "none"}）`);
    logEvent("media.chunk_merged", { file_name: basename(filePath), size: data.length });
    this.uploadJobs.delete(jobKey);
    return String(merged.file_info);
  }

  async sendTuwenCard(msg: QqInbound, card: { title: string; description: string; url: string; picUrl: string }, seq: number): Promise<string | undefined> {
    msg = this.applyPassiveBudget(msg);
    const title = card.title.trim();
    const description = card.description.trim();
    if (!title || title.length > 50) throw new Error("图文卡片标题必须为 1-50 个字符");
    if (!description || description.length > 200) throw new Error("图文卡片描述必须为 1-200 个字符");
    for (const [name, value] of [["url", card.url], ["pic_url", card.picUrl]] as const) {
      if (!/^https:\/\//.test(value) || value.length > 1024) throw new Error(`图文卡片 ${name} 必须是长度不超过 1024 的 HTTPS URL`);
    }
    const token = await this.getToken();
    const scope = msg.kind === "group" ? `groups/${encodeURIComponent(msg.conversationOpenid)}` : `users/${encodeURIComponent(msg.conversationOpenid)}`;
    const source = replySource(msg, seq);
    const reference = !msg.activeOnly && this.config.quoteReplies && msg.referenceId ? { message_reference: { message_id: msg.referenceId } } : {};
    const payload = (src: object, ref: object) => JSON.stringify({ msg_type: 8, card: { type: "tuwen", content: { title, description, url: card.url, pic_url: card.picUrl } }, ...src, ...ref });
    let response = await this.request(`${this.apiBase}/v2/${scope}/messages`, {
      method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json" },
      body: payload(source, reference), signal: AbortSignal.timeout(20_000),
    });
    let result: any = await response.json().catch(() => ({}));
    if ((!response.ok || Number(result.err_code ?? 0) !== 0) && Object.keys(source).length && replyContextError(result.err_code)) {
      logEvent("message.active_fallback", { messageId: msg.messageId, kind: msg.kind, code: Number(result.err_code), reason: "invalid_reply_context", card: true });
      response = await this.request(`${this.apiBase}/v2/${scope}/messages`, {
        method: "POST", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json" },
        body: payload({}, {}), signal: AbortSignal.timeout(20_000),
      });
      result = await response.json().catch(() => ({}));
    }
    if (!response.ok || (result.err_code !== undefined && Number(result.err_code) !== 0)) throw new Error(`QQ 图文卡片发送失败（HTTP ${response.status}，code ${result.err_code ?? "none"})`);
    if (result.id) this.sentMessages.set(`${msg.kind}:${msg.conversationOpenid}`, String(result.id));
    logEvent("message.card_sent", { messageId: msg.messageId, kind: msg.kind, title });
    return result.id ? String(result.id) : undefined;
  }

  async sendFile(msg: QqInbound, filePath: string, seq: number): Promise<string | undefined> {
    return this.sendMedia(msg, filePath, 4, seq);
  }

  async respondInteraction(interactionId: string, code = 0): Promise<void> {
    const token = await this.getToken();
    // Interaction ACKs are latency-sensitive. Do not wait behind the general
    // API rate limiter or retry after QQ's short callback window has closed.
    const response = await this.fetcher(`${this.apiBase}/interactions/${encodeURIComponent(interactionId)}`, {
      method: "PUT", headers: { Authorization: `QQBot ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ code }), signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) throw new Error(`QQ interaction response failed (HTTP ${response.status})`);
  }

  async recallStream(msg: QqInbound, messageId: string): Promise<boolean> {
    // QQ stream IDs are UUIDs, while the recall endpoint accepts ROBOT...
    // message IDs. Calling recall with a stream ID only produces failed API
    // requests and can trigger platform abuse warnings.
    if (!/^ROBOT/i.test(messageId)) {
      logEvent("message.stream_recall_skipped", { messageId, reason: "stream_id_not_recallable" });
      return false;
    }
    try { await this.recall(msg, messageId); return true; }
    catch (error) { logEvent("message.stream_recall_failed", { messageId, error: error instanceof Error ? error.message : String(error) }); return false; }
  }

  stop() {
    this.stopped = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    this.socket?.close(1000, "Pi shutting down");
    this.socket = undefined;
    this.token = "";
    this.setStatus("disconnected");
  }
}
