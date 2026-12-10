export const STREAM_FALLBACK_NOTICE = "上一条流式回复不完整，请以下一条完整回复为准。";

export class StreamFallbackPolicy {
  private failures = 0;
  private disabledUntil = 0;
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
}
