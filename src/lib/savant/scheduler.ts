/**
 * Default SubQ limits for subq-savant-1.4 (docs.subq.ai, rate limits):
 * 250 requests/min, 5M input tokens/min, 500K output tokens/min,
 * 10 concurrent requests, 5M concurrent input tokens. Per-minute limits reset
 * at the start of each minute and no Retry-After header is sent, so pacing
 * happens here. In practice one ~3.9M-token request fits per minute, which is
 * why the agents take turns.
 */

export interface Limits {
  requestsPerMinute: number;
  inputTokensPerMinute: number;
  concurrentRequests: number;
  concurrentInputTokens: number;
}

export const SAVANT_LIMITS: Limits = {
  requestsPerMinute: 250,
  inputTokensPerMinute: 5_000_000,
  concurrentRequests: 10,
  concurrentInputTokens: 5_000_000,
};

export interface SchedulerOptions {
  limits?: Limits;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onWait?: (info: { reason: string; ms: number }) => void;
}

const RETRYABLE_STATUS = new Set([429, 502, 503, 504, 529]);

export function isRetryable(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  return typeof status === "number" && RETRYABLE_STATUS.has(status);
}

export class Scheduler {
  private readonly limits: Limits;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly onWait?: (info: { reason: string; ms: number }) => void;

  private windowId = -1;
  private windowRequests = 0;
  private windowInputTokens = 0;
  private activeRequests = 0;
  private activeInputTokens = 0;
  /** Serializes admission so two large requests cannot both pass the check. */
  private gate: Promise<void> = Promise.resolve();

  constructor(options: SchedulerOptions = {}) {
    this.limits = options.limits ?? SAVANT_LIMITS;
    this.maxAttempts = options.maxAttempts ?? 6;
    this.baseDelayMs = options.baseDelayMs ?? 2_000;
    this.maxDelayMs = options.maxDelayMs ?? 60_000;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.random = options.random ?? Math.random;
    this.onWait = options.onWait;
  }

  private rollWindow(): void {
    const id = Math.floor(this.now() / 60_000);
    if (id !== this.windowId) {
      this.windowId = id;
      this.windowRequests = 0;
      this.windowInputTokens = 0;
    }
  }

  private msToNextWindow(): number {
    return 60_000 - (this.now() % 60_000) + 250;
  }

  private blockedBy(inputTokens: number): "window" | "concurrency" | null {
    this.rollWindow();
    if (
      this.windowRequests + 1 > this.limits.requestsPerMinute ||
      this.windowInputTokens + inputTokens > this.limits.inputTokensPerMinute
    ) {
      return "window";
    }
    if (
      this.activeRequests + 1 > this.limits.concurrentRequests ||
      this.activeInputTokens + inputTokens > this.limits.concurrentInputTokens
    ) {
      return "concurrency";
    }
    return null;
  }

  private async admit(inputTokens: number): Promise<void> {
    if (inputTokens > this.limits.inputTokensPerMinute) {
      throw new Error(
        `Request of ~${inputTokens} input tokens can never fit the per-minute limit of ${this.limits.inputTokensPerMinute}.`,
      );
    }
    const previous = this.gate;
    let release!: () => void;
    this.gate = new Promise<void>((r) => (release = r));
    await previous;
    try {
      for (;;) {
        const blocked = this.blockedBy(inputTokens);
        if (!blocked) break;
        const ms = blocked === "window" ? this.msToNextWindow() : 500;
        this.onWait?.({ reason: blocked, ms });
        await this.sleep(ms);
      }
      this.windowRequests += 1;
      this.windowInputTokens += inputTokens;
      this.activeRequests += 1;
      this.activeInputTokens += inputTokens;
    } finally {
      release();
    }
  }

  private finish(inputTokens: number): void {
    this.activeRequests -= 1;
    this.activeInputTokens -= inputTokens;
  }

  /** Run `fn` when the limits allow it; retry 429/5xx with backoff and jitter. */
  async run<T>(estimatedInputTokens: number, fn: () => Promise<T>): Promise<T> {
    let attempt = 0;
    for (;;) {
      attempt += 1;
      await this.admit(estimatedInputTokens);
      try {
        const result = await fn();
        this.finish(estimatedInputTokens);
        return result;
      } catch (error) {
        // Free the slot before backing off, so the wait does not block others.
        this.finish(estimatedInputTokens);
        if (!isRetryable(error) || attempt >= this.maxAttempts) throw error;
        const exp = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** (attempt - 1));
        const ms = Math.round(exp / 2 + this.random() * (exp / 2));
        this.onWait?.({ reason: `retry ${attempt}`, ms });
        await this.sleep(ms);
      }
    }
  }
}
