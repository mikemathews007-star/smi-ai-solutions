import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TtlCache } from '../src/cache';
import { ResilientHttpClient, parseRetryAfter } from '../src/http';
import { TokenBucketLimiter } from '../src/rate-limiter';
import type { IntegrationLogEntry, Result } from '../src/types';
import { FakeClock } from './helpers';

// A local test server with scripted responses (test double, never shipped).
let server: http.Server;
let base: string;
const script: Record<string, Array<{ status: number; body?: unknown; headers?: Record<string, string>; delayMs?: number }>> = {};
const seen: string[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen.push(req.url ?? '');
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    const next = script[path]?.shift() ?? { status: 200, body: { path } };
    setTimeout(() => {
      res.writeHead(next.status, { 'content-type': 'application/json', ...next.headers });
      res.end(next.body === undefined ? '' : typeof next.body === 'string' ? next.body : JSON.stringify(next.body));
    }, next.delayMs ?? 0);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

function client(extra: Partial<ConstructorParameters<typeof ResilientHttpClient>[0]> = {}) {
  const clock = new FakeClock();
  const logs: IntegrationLogEntry[] = [];
  const c = new ResilientHttpClient({
    provider: 'test_api',
    baseUrl: base,
    limiter: new TokenBucketLimiter({ requests: 100, intervalMs: 1000 }, clock),
    clock,
    log: (e) => logs.push(e),
    random: () => 0.5,
    backoffMs: 100,
    timeoutMs: 300,
    ...extra,
  });
  return { c, clock, logs };
}

describe('ResilientHttpClient', () => {
  it('returns parsed JSON on success', async () => {
    const { c, logs } = client();
    const r = await c.getJson<{ path: string }>('/ok', { operation: 'test.ok' });
    expect(r).toEqual({ ok: true, value: { path: '/ok' } });
    expect(logs).toMatchObject([{ provider: 'test_api', operation: 'test.ok', result: 'success', httpStatus: 200, attempt: 1 }]);
  });

  it('retries 503 with exponential backoff, then succeeds', async () => {
    script['/flaky'] = [{ status: 503 }, { status: 503 }, { status: 200, body: { done: true } }];
    const { c, clock, logs } = client();
    const r = await c.getJson('/flaky', { operation: 'test.flaky' });
    expect(r.ok).toBe(true);
    expect(clock.sleeps).toEqual([100, 200]); // 100·2^(n-1) with jitter factor 1.0
    expect(logs.map((l) => l.result)).toEqual(['server_error', 'server_error', 'success']);
  });

  it('honours Retry-After on 429', async () => {
    script['/limited'] = [{ status: 429, headers: { 'retry-after': '3' } }, { status: 200, body: {} }];
    const { c, clock } = client();
    expect((await c.getJson('/limited', { operation: 'x' })).ok).toBe(true);
    expect(clock.sleeps).toEqual([3000]);
  });

  it('gives up when Retry-After exceeds the maximum wait', async () => {
    script['/slowdown'] = [{ status: 429, headers: { 'retry-after': '120' } }];
    const { c } = client({ maxWaitMs: 10_000 });
    const r = await c.getJson('/slowdown', { operation: 'x' });
    expect(r).toMatchObject({ ok: false, error: { kind: 'rate_limited', retryable: true, retryAfterMs: 120_000 } });
  });

  it('does not retry client errors and maps them', async () => {
    script['/missing'] = [{ status: 404 }];
    script['/denied'] = [{ status: 403 }];
    const { c, clock } = client();
    expect(await c.getJson('/missing', { operation: 'x' })).toMatchObject({ ok: false, error: { kind: 'not_found', retryable: false } });
    expect(await c.getJson('/denied', { operation: 'x' })).toMatchObject({ ok: false, error: { kind: 'not_authorized' } });
    expect(clock.sleeps).toEqual([]);
  });

  it('times out slow responses', async () => {
    script['/slow'] = [{ status: 200, body: {}, delayMs: 1000 }];
    const { c, logs } = client({ maxRetries: 0, timeoutMs: 100 });
    const r = await c.getJson('/slow', { operation: 'x' });
    expect(r).toMatchObject({ ok: false, error: { kind: 'timeout' } });
    expect(logs[0]!.result).toBe('timeout');
  });

  it('reports invalid JSON as a parse error', async () => {
    script['/garbage'] = [{ status: 200, body: '<html>not json' }];
    const { c } = client();
    expect(await c.getJson('/garbage', { operation: 'x' })).toMatchObject({ ok: false, error: { kind: 'parse_error' } });
  });

  it('opens the circuit after repeated failures and closes after the cooldown', async () => {
    script['/down'] = Array.from({ length: 3 }, () => ({ status: 500 }));
    const { c, clock } = client({ circuitThreshold: 2, circuitCooldownMs: 60_000 });
    await c.getJson('/down', { operation: 'x' });
    await c.getJson('/down', { operation: 'x' });
    const before = seen.length;
    expect(await c.getJson('/down', { operation: 'x' })).toMatchObject({ ok: false, error: { kind: 'circuit_open' } });
    expect(seen.length).toBe(before); // no request was sent
    clock.advance(60_001);
    expect((await c.getJson('/ok', { operation: 'x' })).ok).toBe(true);
  });

  it('sends secret parameters but never logs them', async () => {
    const { c, logs } = client({ secretParams: () => ({ apiKey: 'SECRET123' }) });
    await c.getJson('/ok', { operation: 'x', query: { q: 'drill' } });
    expect(seen.at(-1)).toContain('apiKey=SECRET123');
    expect(JSON.stringify(logs)).not.toContain('SECRET123');
  });

  it('caches successful GETs only', async () => {
    const cache = new TtlCache<Result<unknown>>(100, new FakeClock());
    const { c } = client({ cache });
    const before = seen.length;
    await c.getJson('/ok', { operation: 'x', query: { id: 1 }, cacheTtlMs: 60_000 });
    await c.getJson('/ok', { operation: 'x', query: { id: 1 }, cacheTtlMs: 60_000 });
    expect(seen.length - before).toBe(1);
    script['/err'] = [{ status: 404 }, { status: 404 }];
    await c.getJson('/err', { operation: 'x', cacheTtlMs: 60_000 });
    await c.getJson('/err', { operation: 'x', cacheTtlMs: 60_000 });
    expect(seen.length - before).toBe(3);
  });

  it('stops when the local rate limit cannot be met in time', async () => {
    const clock = new FakeClock();
    const { c, logs } = client({ clock, limiter: new TokenBucketLimiter({ requests: 1, intervalMs: 60_000 }, clock), maxWaitMs: 1000 });
    expect((await c.getJson('/ok', { operation: 'x' })).ok).toBe(true);
    expect(await c.getJson('/ok', { operation: 'x' })).toMatchObject({ ok: false, error: { kind: 'rate_limited' } });
    expect(logs.at(-1)).toMatchObject({ result: 'rate_limited', metadata: { limiter: 'local' } });
  });
});

describe('parseRetryAfter', () => {
  it('supports seconds and HTTP dates', () => {
    expect(parseRetryAfter('5', 0)).toBe(5000);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4000)).toBe(6000);
    expect(parseRetryAfter('soon', 0)).toBeUndefined();
  });
});
