export type RateLimitPolicy = { key: string; requestsPerSecond: number };

export function rateLimitPolicy(url: string, body?: unknown): RateLimitPolicy {
  const target = String(url);
  if (target.includes("getAppAccessToken")) return { key: "auth", requestsPerSecond: 2 };
  if (target.includes("/bot_state") || target.includes("/members") || target.includes("restrict_chat_setting") || target.includes("join_request_list") || target.includes("member_blacklist") || target.includes("batch_remove_members") || target.includes("approval_join_request") || target.includes("join_approval_strategy")) return { key: `group-admin:${target}`, requestsPerSecond: 0.5 };
  if (target.includes("/info") || target.includes("/announces")) return { key: `group-read:${target}`, requestsPerSecond: 30 };
  if (/\/v2\/(?:groups|users)\/[^/]+\/messages\/[^/]+$/.test(target)) return { key: `recall:${target}`, requestsPerSecond: 10 };
  if (target.includes("stream_messages")) {
    const scope = target.match(/\/users\/([^/]+)\//)?.[1] || "unknown";
    return { key: `stream:${scope}`, requestsPerSecond: 40 };
  }
  if (target.includes("upload_prepare") || target.includes("upload_part_finish")) {
    const scope = target.match(/\/(?:groups|users)\/([^/]+)\//)?.[1] || "unknown";
    return { key: `upload:${scope}`, requestsPerSecond: 8 };
  }
  const scope = target.match(/\/v2\/(groups|users)\/([^/]+)\/messages/);
  if (scope) {
    const kind = scope[1];
    const id = scope[2];
    const payload = body && typeof body === "object" ? body as Record<string, unknown> : {};
    const passive = Boolean(payload.msg_id || payload.event_id);
    if (!passive) return { key: `active:${kind}:${id}`, requestsPerSecond: kind === "groups" ? 1 / 3 : 0.3 };
    return { key: `passive:${kind}:${id}`, requestsPerSecond: 20 };
  }
  return { key: "default", requestsPerSecond: 50 };
}

export class RateLimiter {
  private nextAt = new Map<string, number>();

  async wait(policy: RateLimitPolicy): Promise<void> {
    const interval = 1000 / policy.requestsPerSecond;
    const now = Date.now();
    const scheduled = Math.max(now, this.nextAt.get(policy.key) || 0);
    this.nextAt.set(policy.key, scheduled + interval);
    const delay = scheduled - now;
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  }
}
