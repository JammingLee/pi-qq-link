import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { QqInbound } from "./security.ts";
import { normalizeAllowedGroups, resolveGroupOpenid } from "./group-target.ts";

export type GroupAdminApi = {
  recall: (groupOpenid: string, messageId: string) => Promise<string>;
  removeMembers: (groupOpenid: string, memberOpenids: string[]) => Promise<any>;
  blacklist: (groupOpenid: string, cursor?: string, limit?: number) => Promise<any>;
  blacklistAdd: (groupOpenid: string, memberOpenids: string[]) => Promise<any>;
  blacklistRemove: (groupOpenid: string, memberOpenids: string[]) => Promise<any>;
  muteState: (groupOpenid: string) => Promise<any>;
  mute: (groupOpenid: string, members: Array<{ op: "add" | "update" | "del"; member_openid: string; mute_expire_at?: string }>) => Promise<any>;
  joinRequests: (groupOpenid: string, cursor?: string, limit?: number) => Promise<any>;
  approveJoinRequest: (groupOpenid: string, memberOpenid: string, body: { op: "approve" | "decline"; join_request_id?: string; reject_reason?: string; add_to_member_blacklist?: boolean }) => Promise<any>;
  approvalStrategies: (cursor?: string, limit?: number) => Promise<any>;
  createApprovalStrategy: (body: { group_openids: string[]; is_enable?: string; expire_at?: string; remark?: string }) => Promise<any>;
  updateApprovalStrategy: (strategyId: string, body: { is_enable?: string; expire_at?: string; remark?: string; group_action?: { op: "add" | "del"; group_openids: string[] } }) => Promise<any>;
  executeApprovalStrategy: (strategyId: string) => Promise<any>;
  modifyApprovalWhitelist: (strategyId: string, op: "add" | "del", whitelistUsers: string[]) => Promise<any>;
  deleteApprovalStrategy: (strategyId: string) => Promise<any>;
};

const DESTRUCTIVE = new Set([
  "recall_message", "remove_members", "blacklist_add", "blacklist_remove", "mute_members", "unmute_members",
  "approve_join_request", "decline_join_request", "approval_strategy_create", "approval_strategy_update",
  "approval_strategy_execute", "approval_strategy_whitelist", "approval_strategy_delete",
]);
const ACTIONS = new Set([
  ...DESTRUCTIVE, "blacklist_list", "mute_status", "join_requests", "approval_strategy_list",
]);

export function createQQGroupAdminToolExtension(
  api: GroupAdminApi,
  allowedGroupOpenids: string[],
  msg: QqInbound,
  enabled: boolean,
  confirm: (question: string) => Promise<boolean>,
): ExtensionFactory {
  const allowed = normalizeAllowedGroups(allowedGroupOpenids);
  return (pi) => {
    if (!enabled) return;
    pi.registerTool({
      name: "qq_group_admin",
      label: "QQ 群管理操作",
      description: "调用 QQ 官方群管理接口：撤回成员消息、移除成员、黑名单、禁言、入群申请查询/审批、入群自动审批策略。需要机器人是群管理员且群主已授权对应权限。破坏性操作会通过 QQ 向用户发起二次确认，用户取消或超时则不执行。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: [...ACTIONS] },
          groupOpenid: { type: "string", description: "目标群 OpenID；群聊中默认当前群" },
          messageId: { type: "string", description: "recall_message 的消息 ID" },
          memberOpenids: { type: "array", items: { type: "string" }, description: "成员 OpenID 列表，最多 20 个" },
          memberOpenid: { type: "string", description: "入群审批的申请人 OpenID" },
          durationSec: { type: "number", description: "禁言秒数，60-2592000，默认 600" },
          cursor: { type: "string", description: "分页游标" },
          limit: { type: "number", description: "分页数量" },
          joinRequestId: { type: "string", description: "入群申请 ID" },
          rejectReason: { type: "string", description: "拒绝理由" },
          addToBlacklist: { type: "boolean", description: "拒绝申请时同时拉黑" },
          strategyId: { type: "string", description: "入群自动审批策略 ID" },
          groupOpenids: { type: "array", items: { type: "string" }, description: "关联群 OpenID，最多 100 个" },
          isEnabled: { type: "string", enum: ["on", "off"], description: "策略开关" },
          expireAt: { type: "string", description: "策略过期时间 RFC3339" },
          remark: { type: "string", description: "策略备注，最多 255 字" },
          groupAction: { type: "string", enum: ["add", "del"], description: "修改策略关联群的操作" },
          whitelistOp: { type: "string", enum: ["add", "del"], description: "白名单号码操作" },
          whitelistUsers: { type: "array", items: { type: "string" }, description: "白名单 QQ 号码，单次最多 10000 个" },
        },
        required: ["action"],
        additionalProperties: false,
      },
      async execute(_id, params: any) {
        const action = String(params.action || "");
        if (!ACTIONS.has(action)) throw new Error("不支持的群管理操作");
        const strategyAction = action.startsWith("approval_strategy_");
        const explicitGroups = Array.isArray(params.groupOpenids) && params.groupOpenids.length > 0;
        const groupOpenid = strategyAction && (action !== "approval_strategy_create" || explicitGroups)
          ? ""
          : resolveGroupOpenid(allowed, String(params.groupOpenid || "").trim(), msg.kind === "group" ? msg.conversationOpenid : undefined);
        const memberOpenids: string[] = Array.isArray(params.memberOpenids) ? [...new Set<string>(params.memberOpenids.map((item: any) => String(item).trim()).filter(Boolean))] : [];
        if (["remove_members", "blacklist_add", "blacklist_remove", "mute_members", "unmute_members"].includes(action)) {
          if (!memberOpenids.length) throw new Error("请提供 memberOpenids");
          if (memberOpenids.length > 20) throw new Error("单次最多操作 20 个成员");
        }
        const requestedGroups = (): string[] => {
          const values = Array.isArray(params.groupOpenids) ? params.groupOpenids.map((item: any) => String(item).trim()).filter(Boolean) : [];
          const groups = values.length ? [...new Set<string>(values)] : groupOpenid ? [groupOpenid] : [];
          if (!groups.length) throw new Error("请提供 groupOpenids 或在群聊中调用");
          if (groups.some((item) => !allowed.includes(item))) throw new Error("目标群不在 QQ 群白名单中");
          if (groups.length > 100) throw new Error("单次最多关联 100 个群");
          return groups;
        };
        if (DESTRUCTIVE.has(action)) {
          const summary = JSON.stringify({ action, groupOpenid, messageId: params.messageId, memberOpenids, memberOpenid: params.memberOpenid, durationSec: params.durationSec, strategyId: params.strategyId, groupOpenids: params.groupOpenids, whitelistUsers: params.whitelistUsers }, null, 2).slice(0, 1800);
          const approved = await confirm(`危险群操作确认：\n${summary}\n\n是否确认执行？`);
          if (!approved) throw new Error("用户取消或未确认，群管理操作未执行");
        }
        let result: unknown;
        if (action === "recall_message") {
          const messageId = String(params.messageId || "").trim();
          if (!messageId) throw new Error("请提供 messageId");
          result = { recalled: await api.recall(groupOpenid, messageId) };
        } else if (action === "remove_members") result = await api.removeMembers(groupOpenid, memberOpenids);
        else if (action === "blacklist_list") result = await api.blacklist(groupOpenid, String(params.cursor || ""), Number(params.limit) || 20);
        else if (action === "blacklist_add") result = await api.blacklistAdd(groupOpenid, memberOpenids);
        else if (action === "blacklist_remove") result = await api.blacklistRemove(groupOpenid, memberOpenids);
        else if (action === "mute_status") result = await api.muteState(groupOpenid);
        else if (action === "mute_members" || action === "unmute_members") {
          const durationSec = Math.max(60, Math.min(2_592_000, Number(params.durationSec) || 600));
          const muteExpireAt = action === "unmute_members" ? "" : new Date(Date.now() + durationSec * 1000).toISOString();
          result = await api.mute(groupOpenid, memberOpenids.map((memberOpenid) => ({ op: action === "unmute_members" ? "del" : "add", member_openid: memberOpenid, mute_expire_at: muteExpireAt })));
        } else if (action === "join_requests") result = await api.joinRequests(groupOpenid, String(params.cursor || ""), Number(params.limit) || 20);
        else if (action === "approve_join_request" || action === "decline_join_request") {
          const memberOpenid = String(params.memberOpenid || "").trim();
          if (!memberOpenid) throw new Error("请提供 memberOpenid");
          result = await api.approveJoinRequest(groupOpenid, memberOpenid, {
            op: action === "approve_join_request" ? "approve" : "decline",
            join_request_id: params.joinRequestId ? String(params.joinRequestId) : undefined,
            reject_reason: action === "decline_join_request" && params.rejectReason ? String(params.rejectReason) : undefined,
            add_to_member_blacklist: action === "decline_join_request" ? params.addToBlacklist === true : undefined,
          });
        } else if (action === "approval_strategy_list") result = await api.approvalStrategies(String(params.cursor || ""), Number(params.limit) || 20);
        else if (action === "approval_strategy_create") result = await api.createApprovalStrategy({ group_openids: requestedGroups(), is_enable: params.isEnabled ? String(params.isEnabled) : undefined, expire_at: params.expireAt ? String(params.expireAt) : undefined, remark: params.remark ? String(params.remark) : undefined });
        else if (action === "approval_strategy_update") {
          const strategyId = String(params.strategyId || "").trim();
          if (!strategyId) throw new Error("请提供 strategyId");
          result = await api.updateApprovalStrategy(strategyId, { is_enable: params.isEnabled ? String(params.isEnabled) : undefined, expire_at: params.expireAt ? String(params.expireAt) : undefined, remark: params.remark ? String(params.remark) : undefined, group_action: params.groupAction ? { op: params.groupAction === "del" ? "del" : "add", group_openids: requestedGroups() } : undefined });
        } else if (action === "approval_strategy_execute") {
          const strategyId = String(params.strategyId || "").trim();
          if (!strategyId) throw new Error("请提供 strategyId");
          result = await api.executeApprovalStrategy(strategyId);
        } else if (action === "approval_strategy_whitelist") {
          const strategyId = String(params.strategyId || "").trim();
          const whitelistUsers = Array.isArray(params.whitelistUsers) ? [...new Set<string>(params.whitelistUsers.map((item: any) => String(item).trim()).filter(Boolean))] : [];
          if (!strategyId) throw new Error("请提供 strategyId");
          if (!whitelistUsers.length || whitelistUsers.length > 10000) throw new Error("白名单号码需为 1-10000 个");
          result = await api.modifyApprovalWhitelist(strategyId, params.whitelistOp === "del" ? "del" : "add", whitelistUsers);
        } else if (action === "approval_strategy_delete") {
          const strategyId = String(params.strategyId || "").trim();
          if (!strategyId) throw new Error("请提供 strategyId");
          result = await api.deleteApprovalStrategy(strategyId);
        }
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2).slice(0, 12000) }], details: { action, groupOpenid, userConfirmed: DESTRUCTIVE.has(action) } };
      },
    });
  };
}
