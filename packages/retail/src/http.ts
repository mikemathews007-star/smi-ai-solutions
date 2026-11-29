// Resilient JSON-over-HTTP client for official retailer APIs.
//
// Every request goes through, in order:
//   circuit breaker → cache (GET) → rate limiter → fetch with timeout → retry policy
// and is reported to the log hook with secrets removed. Retries apply only to
// failures that are safe to retry (network, timeout, 429, 502/503/504) and honour
// the server's Retry-After header.
import { TtlCache } from './cache';
import { type Clock, type RateLimiter, systemClock } from './rate-limiter';
import { type IntegrationLogEntry, type Result, fail, ok } from './types';

export interface HttpClientOptions {
  provider: string;
  baseUrl: string;
  limiter: RateLimiter;
  /** Key for the rate-limit bucket (one per credential/quota). */
  limitKey?: string;
  timeoutMs?: number;
  maxRetries?: number;
  /** Base for exponential backoff. */
  backoffMs?: number;
  /** Longest we will wait for our own limiter or a Retry-After before giving up. */
  maxWaitMs?: number;
  /** Consecutive failures that open the circuit, and how long it stays open. */
  circuitThreshold?: number;
  circuitCooldownMs?: number;
  cache?: TtlCache<Result<unknown>>;
  /** Headers added to every request (e.g. API keys). Never logged. */
  headers?: () => Record<string, string>;
  /** Query parameters added to every request (e.g. apiKey). Never logged. */
  secretParams?: () => Record<string, string>;
  fetchImpl?: typeof fetch;
  clock?: Clock;
  log?: (entry: IntegrationLogEntry) => void;
  /** Deterministic jitter in tests. */
  random?: () => number;
}

export interface RequestOptions {
  operation: string;
  query?: Record<string, string | number | undefined>;
  /** Extra headers for this request (e.g. marketplace id). Never logged. */
  headers?: Record<string, string>;
  /** Per-request log hook (in addition to the client's), e.g. to attribute calls to a business. */
  log?: (entry: IntegrationLogEntry) => void;
  /** Cache successful responses for this long (GET only). */
  cacheTtlMs?: number;
}

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);

export class ResilientHttpClient {
  private failures = 0;
  private openUntil = 0;
  private readonly o: Required<Omit<HttpClientOptions, 'cache' | 'headers' | 'secretParams' | 'log' | 'limitKey'>> &
    Pick<HttpClientOptions, 'cache' | 'headers' | 'secretParams' | 'log' | 'limitKey'>;

  constructor(options: HttpClientOptions) {
    this.o = {
      timeoutMs: 10_000,
      maxRetries: 3,
      backoffMs: 500,
      maxWaitMs: 30_000,
      circuitThreshold: 5,
      circuitCooldownMs: 60_000,
      fetchImpl: globalThis.fetch,
      clock: systemClock,
      random: Math.random,
      ...options,
    };
  }

  /** URL with secret parameters stripped — the only form ever logged. */
  private publicPath(path: string, query: RequestOptions['query']): string {
    const u = new URL(path, this.o.baseUrl);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) u.searchParams.set(k, String(v));
    return u.pathname + (u.search ? u.search : '');
  }

  async getJson<T = unknown>(path: string, req: RequestOptions): Promise<Result<T>> {
    const cacheKey = `${this.o.provider}:${this.publicPath(path, req.query)}`;
    if (this.o.cache && req.cacheTtlMs) {
      return (await this.o.cache.getOrLoad(
        cacheKey,
        () => this.execute<unknown>(path, req),
        (r) => (r.ok ? req.cacheTtlMs! : 0),
      )) as Result<T>;
    }
    return this.execute<T>(path, req);
  }

  /** POST application/x-www-form-urlencoded (e.g. OAuth token requests). Never cached. */
  async postForm<T = unknown>(path: string, form: Record<string, string>, req: RequestOptions): Promise<Result<T>> {
    return this.execute<T>(path, req, { method: 'POST', body: new URLSearchParams(form).toString() });
  }

  private async execute<T>(path: string, req: RequestOptions, send: { method: 'GET' | 'POST'; body?: string } = { method: 'GET' }): Promise<Result<T>> {
    const { clock } = this.o;
    if (clock.now() < this.openUntil) {
      return fail('circuit_open', `${this.o.provider} is temporarily paused after repeated failures`, {
        retryAfterMs: this.openUntil - clock.now(),
      });
    }

    for (let attempt = 1; ; attempt++) {
      const granted = await this.o.limiter.acquire(this.o.limitKey ?? this.o.provider, this.o.maxWaitMs);
      if (!granted) {
        this.log(req, attempt, 'rate_limited', undefined, 0, { limiter: 'local' });
        return fail('rate_limited', 'local rate limit reached');
      }

      const url = new URL(path, this.o.baseUrl);
      for (const [k, v] of Object.entries(req.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
      for (const [k, v] of Object.entries(this.o.secretParams?.() ?? {})) url.searchParams.set(k, v);

      const started = clock.now();
      let outcome: { kind: 'response'; res: Response } | { kind: 'timeout' } | { kind: 'network'; error: unknown };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.o.timeoutMs);
      try {
        const res = await this.o.fetchImpl(url, {
          method: send.method,
          headers: {
            accept: 'application/json',
            ...(send.body !== undefined ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
            ...(this.o.headers?.() ?? {}),
            ...(req.headers ?? {}),
          },
          body: send.body,
          signal: controller.signal,
        });
        outcome = { kind: 'response', res };
      } catch (error) {
        outcome = controller.signal.aborted ? { kind: 'timeout' } : { kind: 'network', error };
      } finally {
        clearTimeout(timer);
      }
      const duration = clock.now() - started;

      // ---- classify -------------------------------------------------------
      let result: Result<T> | null = null;
      let retryAfterMs: number | undefined;
      if (outcome.kind === 'response') {
        const { res } = outcome;
        if (res.ok) {
          try {
            const body = (await res.json()) as T;
            this.log(req, attempt, 'success', res.status, duration);
            this.failures = 0;
            return ok(body);
          } catch {
            this.log(req, attempt, 'server_error', res.status, duration, { reason: 'invalid_json' });
            return this.recordFailure(fail('parse_error', `${this.o.provider} returned invalid JSON`, { status: res.status }));
          }
        }
        retryAfterMs = parseRetryAfter(res.headers.get('retry-after'), clock.now());
        if (RETRYABLE_STATUS.has(res.status)) {
          this.log(req, attempt, res.status === 429 ? 'rate_limited' : 'server_error', res.status, duration);
          result = res.status === 429
            ? fail('rate_limited', `${this.o.provider} asked us to slow down`, { status: 429, retryAfterMs })
            : fail('upstream_error', `${this.o.provider} is unavailable (${res.status})`, { status: res.status, retryAfterMs });
        } else {
          // 4xx other than 429, or other 5xx: not retryable.
          this.log(req, attempt, res.status >= 500 ? 'server_error' : 'client_error', res.status, duration);
          const kind = res.status === 404 ? 'not_found' : res.status === 401 || res.status === 403 ? 'not_authorized' : res.status >= 500 ? 'upstream_error' : 'invalid_input';
          const r = fail<T>(kind, `${this.o.provider} returned ${res.status}`, { status: res.status, retryable: false });
          return res.status >= 500 ? this.recordFailure(r) : r;
        }
      } else if (outcome.kind === 'timeout') {
        this.log(req, attempt, 'timeout', undefined, duration);
        result = fail('timeout', `${this.o.provider} did not respond within ${this.o.timeoutMs} ms`);
      } else {
        this.log(req, attempt, 'network_error', undefined, duration);
        result = fail('upstream_error', `could not reach ${this.o.provider}`);
      }

      // ---- retry or give up -----------------------------------------------
      if (attempt > this.o.maxRetries) return this.recordFailure(result);
      const backoff = this.o.backoffMs * 2 ** (attempt - 1) * (0.5 + this.o.random());
      const wait = Math.max(backoff, retryAfterMs ?? 0);
      if (wait > this.o.maxWaitMs) return this.recordFailure(result);
      await clock.sleep(wait);
    }
  }

  private recordFailure<T>(r: Result<T>): Result<T> {
    this.failures += 1;
    if (this.failures >= this.o.circuitThreshold) {
      this.openUntil = this.o.clock.now() + this.o.circuitCooldownMs;
      this.failures = 0;
    }
    return r;
  }

  private log(
    req: RequestOptions,
    attempt: number,
    result: IntegrationLogEntry['result'],
    httpStatus: number | undefined,
    durationMs: number,
    metadata: IntegrationLogEntry['metadata'] = {},
  ) {
    const entry = { provider: this.o.provider, operation: req.operation, result, httpStatus, durationMs, attempt, metadata };
    this.o.log?.(entry);
    req.log?.(entry);
  }
}

/** Retry-After as delta-seconds or HTTP date → milliseconds from now. */
export function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}
