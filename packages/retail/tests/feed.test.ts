import { describe, expect, it } from 'vitest';
import { HD_INTERNET, HomeDepotAdapter } from '../src/adapters/home-depot';
import { type FeedSink, FeedNotAuthorizedError, type NormalizedPrice, importPriceFeed, normalizeRecord } from '../src/feeds/import';

const hd = new HomeDepotAdapter();
const opts = { provider: 'homedepot_affiliate_feed', authorizationId: 'auth-1', country: 'US', sourceType: 'partner_feed' as const };
const record = (over: Record<string, unknown> = {}) => ({
  recordId: 'r1',
  retailerSku: { scheme: HD_INTERNET, value: '205784953' },
  gtin: '036000291452',
  title: 'Synthetic test item',
  currency: 'USD',
  price: '19.98',
  observedAt: '2026-11-28T15:00:00-06:00',
  ...over,
});

class MemorySink implements FeedSink {
  written: NormalizedPrice[] = [];
  logs: unknown[] = [];
  constructor(private auth = { prices: true, inventory: false, stores: false }) {}
  async checkAuthorization() {
    return this.auth;
  }
  async writePrices(_s: string, rows: NormalizedPrice[]) {
    return rows.map((r) => {
      const dup = this.written.some((w) => w.recordId === r.recordId);
      if (!dup) this.written.push(r);
      return dup ? ('duplicate' as const) : ('inserted' as const);
    });
  }
  async writeStores() {
    return 0;
  }
  async logRun(e: unknown) {
    this.logs.push(e);
  }
}

describe('normalizeRecord', () => {
  it('normalizes a valid record exactly', () => {
    const r = normalizeRecord(record({ availability: { status: 'in_stock', quantity: 4 } }), hd, opts, 2);
    expect(r).toMatchObject({
      ok: true,
      row: { priceMinor: 1998n, gtin: { type: 'UPC_A', gtin14: '00036000291452' }, storeNumber: null, observedAt: new Date('2026-11-28T21:00:00Z') },
    });
  });

  it.each([
    [{ currency: 'CAD' }, /does not match market currency USD/],
    [{ price: '19.999' }, /more decimals/],
    [{ price: 'free' }, /decimal string/],
    [{ gtin: '036000291453' }, /invalid GTIN/],
    [{ retailerSku: { scheme: 'made_up', value: '1' } }, /unknown SKU scheme/],
    [{ storeNumber: '12' }, /invalid store number/],
    [{ observedAt: '2999-01-01T00:00:00Z' }, /future/],
    [{ observedAt: '2026-11-28 15:00' }, /observedAt/],
    [{ retailerSku: undefined, gtin: undefined }, /retailer SKU or GTIN is required/],
  ])('rejects %o', (over, reason) => {
    const r = normalizeRecord(record(over), hd, opts, 2);
    expect(r.ok).toBe(false);
    expect((r as { reason: string }).reason).toMatch(reason);
  });
});

describe('importPriceFeed', () => {
  it('refuses to run without an approved authorization', async () => {
    const sink = new MemorySink({ prices: false, inventory: false, stores: false });
    await expect(importPriceFeed([record()], hd, opts, sink, 2)).rejects.toBeInstanceOf(FeedNotAuthorizedError);
    expect(sink.written).toEqual([]);
    expect(sink.logs).toMatchObject([{ ok: false, metadata: { reason: 'not_authorized' } }]);
  });

  it('imports valid rows, reports rejects and duplicates, drops unlicensed stock levels', async () => {
    const sink = new MemorySink();
    const s = await importPriceFeed(
      [record({ availability: { status: 'in_stock', quantity: 3 } }), record(), record({ recordId: 'r2', price: 'x' })],
      hd,
      opts,
      sink,
      2,
    );
    expect(s).toMatchObject({ received: 3, inserted: 1, duplicates: 1, availabilityDropped: 1 });
    expect(s.rejected).toHaveLength(1);
    expect(sink.written[0]!.availability).toBeNull();
  });

  it('keeps stock levels when inventory is authorized', async () => {
    const sink = new MemorySink({ prices: true, inventory: true, stores: false });
    await importPriceFeed([record({ availability: { status: 'limited', quantity: 2 } })], hd, opts, sink, 2);
    expect(sink.written[0]!.availability).toEqual({ status: 'limited', quantity: 2 });
  });
});
