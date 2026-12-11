import { logEvent } from "./logger.ts";

export class ApiCircuitBreaker {
  private failures = new Map<string, number>();
  private openUntil = new Map<string, number>();
  private readonly threshold: number;
  private readonly openMs: number;

  constructor(threshold = 5, openMs = 30_000) {
    this.threshold = threshold;
    this.openMs = openMs;
  }

  async wait(key: string, now = Date.now()): Promise<void> {
    const until = this.openUntil.get(key) || 0;
    if (until > now) throw new Error(`API circuit open for ${key} (${Math.ceil((until - now) / 1000)}s)`);
  }

  success(key: string): void { this.failures.delete(key); this.openUntil.delete(key); }

  failure(key: string, now = Date.now()): void {
    const count = (this.failures.get(key) || 0) + 1;
    this.failures.set(key, count);
    if (count < this.threshold) return;
    this.openUntil.set(key, now + this.openMs);
    logEvent("api.circuit_open", { key, failures: count, openMs: this.openMs });
  }

  snapshot(): Record<string, { failures: number; openUntil: number }> {
    return Object.fromEntries([...this.failures.entries()].map(([key, failures]) => [key, { failures, openUntil: this.openUntil.get(key) || 0 }]));
  }
}
