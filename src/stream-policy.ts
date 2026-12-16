import type { BridgeConfig } from "./config.ts";
import type { QqInbound } from "./security.ts";

export const STREAM_FALLBACK_NOTICE = "上一条流式回复不完整，请以下一条完整回复为准。";

export function streamingAllowed(msg: QqInbound, config: Pick<BridgeConfig, "streamReplies" | "replyFormat">, circuitOpen: boolean): boolean {
  return msg.kind === "c2c" && !msg.activeOnly && config.streamReplies && config.replyFormat === "markdown" && !circuitOpen;
}

export function inputNotifyAllowed(msg: QqInbound): boolean {
  return msg.kind === "c2c" && !msg.activeOnly;
}

export class StreamFallbackPolicy {
  private failures = 0;
  private disabledUntil = 0;
  private recallFailures = 0;
  private recallDisabledUntil = 0;
  private readonly disableMs: number;
  private readonly threshold: number;

  constructor(disableMs = 10 * 60_000, threshold = 2) {
    this.disableMs = disableMs;
    this.threshold = threshold;
  }

  canStream(now = Date.now()): boolean {
    return now >= this.disabledUntil;
  }

  success(): void {
    this.failures = 0;
    this.disabledUntil = 0;
  }

  failure(now = Date.now()): { failures: number; disabledUntil: number; disabled: boolean } {
    this.failures++;
    if (this.failures >= this.threshold) this.disabledUntil = now + this.disableMs;
    return { failures: this.failures, disabledUntil: this.disabledUntil, disabled: this.disabledUntil > now };
  }

  canRecall(now = Date.now()): boolean {
    return now >= this.recallDisabledUntil;
  }

  recallSuccess(): void {
    this.recallFailures = 0;
    this.recallDisabledUntil = 0;
  }

  recallFailure(now = Date.now()): { failures: number; disabledUntil: number; disabled: boolean } {
    this.recallFailures++;
    if (this.recallFailures >= 2) this.recallDisabledUntil = now + this.disableMs;
    return { failures: this.recallFailures, disabledUntil: this.recallDisabledUntil, disabled: this.recallDisabledUntil > now };
  }
}
