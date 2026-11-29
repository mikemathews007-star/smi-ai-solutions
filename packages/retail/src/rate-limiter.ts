// Token-bucket rate limiting per key (e.g. per provider + credential).
// In-memory: correct for a single worker process. A shared store (Postgres or
// Redis) implementing the same interface is required before running several
// worker instances against the same quota.

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

export interface RateLimit {
  /** Sustained requests per interval. */
  requests: number;
  intervalMs: number;
  /** Bucket size (burst). Defaults to `requests`. */
  burst?: number;
}

export interface RateLimiter {
  /** Takes a token now, or reports how long until one is available. */
  tryAcquire(key: string): { granted: true } | { granted: false; retryAfterMs: number };
  /** Waits up to maxWaitMs for a token. Returns false if it would wait longer. */
  acquire(key: string, maxWaitMs: number): Promise<boolean>;
}

export class TokenBucketLimiter implements RateLimiter {
  private buckets = new Map<string, { tokens: number; updated: number }>();
  private readonly capacity: number;
  private readonly refillPerMs: number;

  constructor(private readonly limit: RateLimit, private readonly clock: Clock = systemClock) {
    if (limit.requests <= 0 || limit.intervalMs <= 0) throw new Error('rate limit must be positive');
    this.capacity = limit.burst ?? limit.requests;
    this.refillPerMs = limit.requests / limit.intervalMs;
  }

  private bucket(key: string) {
    const now = this.clock.now();
    const b = this.buckets.get(key) ?? { tokens: this.capacity, updated: now };
    b.tokens = Math.min(this.capacity, b.tokens + (now - b.updated) * this.refillPerMs);
    b.updated = now;
    this.buckets.set(key, b);
    return b;
  }

  tryAcquire(key: string) {
    const b = this.bucket(key);
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return { granted: true as const };
    }
    return { granted: false as const, retryAfterMs: Math.ceil((1 - b.tokens) / this.refillPerMs) };
  }

  async acquire(key: string, maxWaitMs: number): Promise<boolean> {
    const deadline = this.clock.now() + maxWaitMs;
    for (;;) {
      const r = this.tryAcquire(key);
      if (r.granted) return true;
      if (this.clock.now() + r.retryAfterMs > deadline) return false;
      await this.clock.sleep(r.retryAfterMs);
    }
  }
}
