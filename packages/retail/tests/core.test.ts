import { describe, expect, it, vi } from 'vitest';
import { TtlCache } from '../src/cache';
import { recognizeGtin, toGtin14 } from '../src/gtin';
import { TokenBucketLimiter } from '../src/rate-limiter';
import { decimalToMinor } from '../src/feeds/money';
import { FakeClock } from './helpers';

describe('GTIN recognition (mirrors database rules)', () => {
  it.each([
    ['UPC_A', '036000291452', '00036000291452'],
    ['EAN_13', '4006381333931', '04006381333931'],
    ['UPC_E', '04252614', '00042100005264'],
    ['ISBN_10', '080442957X', '09780804429573'],
    ['GTIN_14', '10036000291459', '10036000291459'],
  ] as const)('%s %s', (type, value, expected) => {
    expect(toGtin14(type, value)).toBe(expected);
  });

  it('rejects bad check digits and recognises bare codes', () => {
    expect(toGtin14('UPC_A', '036000291453')).toBeNull();
    expect(recognizeGtin('0360 0029 1452')).toEqual([
      { type: 'UPC_A', value: '036000291452', gtin14: '00036000291452', confidence: 'certain', via: 'check_digit' },
    ]);
    expect(recognizeGtin('123456789')).toEqual([]);
  });
});

describe('TokenBucketLimiter', () => {
  it('allows a burst then refills at the sustained rate', async () => {
    const clock = new FakeClock();
    const l = new TokenBucketLimiter({ requests: 2, intervalMs: 1000 }, clock);
    expect(l.tryAcquire('k').granted).toBe(true);
    expect(l.tryAcquire('k').granted).toBe(true);
    const denied = l.tryAcquire('k');
    expect(denied).toEqual({ granted: false, retryAfterMs: 500 });
    expect(l.tryAcquire('other').granted).toBe(true); // keys are independent
    expect(await l.acquire('k', 1000)).toBe(true);    // waits 500 ms
    expect(clock.sleeps).toEqual([500]);
    expect(await l.acquire('k', 100)).toBe(false);    // would need 500 ms more
  });
});

describe('TtlCache', () => {
  it('expires entries and evicts least recently used', () => {
    const clock = new FakeClock();
    const c = new TtlCache<number>(2, clock);
    c.set('a', 1, 1000);
    c.set('b', 2, 1000);
    c.get('a'); // a is now most recent
    c.set('c', 3, 1000);
    expect(c.get('b')).toBeUndefined();
    expect(c.get('a')).toBe(1);
    clock.advance(1001);
    expect(c.get('a')).toBeUndefined();
  });

  it('shares one in-flight load and does not cache failures', async () => {
    const c = new TtlCache<{ ok: boolean }>(10, new FakeClock());
    const load = vi.fn(async () => ({ ok: false }));
    const ttl = (v: { ok: boolean }) => (v.ok ? 1000 : 0);
    await Promise.all([c.getOrLoad('k', load, ttl), c.getOrLoad('k', load, ttl)]);
    expect(load).toHaveBeenCalledTimes(1);
    await c.getOrLoad('k', load, ttl);
    expect(load).toHaveBeenCalledTimes(2); // failure was not cached
  });
});

describe('decimalToMinor', () => {
  it('converts exactly and refuses silent rounding', () => {
    expect(decimalToMinor('19.98', 2)).toBe(1998n);
    expect(decimalToMinor('19.9', 2)).toBe(1990n);
    expect(decimalToMinor('20', 2)).toBe(2000n);
    expect(decimalToMinor('1500', 0)).toBe(1500n);
    expect(decimalToMinor('19.999', 2)).toBeNull();
    expect(decimalToMinor('-1.00', 2)).toBeNull();
    expect(decimalToMinor('1e3', 2)).toBeNull();
    expect(decimalToMinor('123456789012345.67', 2)).toBe(12345678901234567n);
  });
});
