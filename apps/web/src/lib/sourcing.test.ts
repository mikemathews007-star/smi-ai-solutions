import { HomeDepotAdapter } from '@platform/retail';
import { describe, expect, it } from 'vitest';
import { recordPriceSchema, resolveCode } from './sourcing';

const hd = new HomeDepotAdapter();

describe('resolveCode', () => {
  it('auto-detects links, Internet #, Store SKU and UPC', () => {
    expect(resolveCode(hd, 'US', 'https://www.homedepot.com/p/Thing/307960649', 'auto')).toMatchObject({ ok: true, match: { scheme: 'hd_internet_number', value: '307960649', via: 'url' } });
    expect(resolveCode(hd, 'US', '307960649', 'auto')).toMatchObject({ ok: true, match: { scheme: 'hd_internet_number' } });
    expect(resolveCode(hd, 'US', '036000291452', 'auto')).toMatchObject({ ok: true, match: { type: 'UPC_A' } });
  });

  it('asks the user when a number is unrecognised or ambiguous', () => {
    expect(resolveCode(hd, 'US', 'hello', 'auto')).toEqual({ ok: false, error: 'sourcing.errors.codeUnrecognised' });
    // 6 digits: valid as an observed Store SKU only → resolves; 12345 matches nothing
    expect(resolveCode(hd, 'US', '12345', 'auto')).toEqual({ ok: false, error: 'sourcing.errors.codeUnrecognised' });
  });

  it('honours an explicit type, even when the observed format does not match', () => {
    expect(resolveCode(hd, 'US', '12345', 'hd_store_sku')).toMatchObject({ ok: true, match: { type: 'RETAILER_SKU', scheme: 'hd_store_sku', value: '12345' } });
    expect(resolveCode(hd, 'US', '036000291453', 'GTIN')).toEqual({ ok: false, error: 'sourcing.errors.codeInvalid' });
    expect(resolveCode(hd, 'US', 'x'.repeat(70), 'hd_store_sku')).toEqual({ ok: false, error: 'sourcing.errors.codeInvalid' });
    expect(resolveCode(hd, 'US', '1', 'made_up_scheme')).toEqual({ ok: false, error: 'sourcing.errors.codeInvalid' });
  });
});

describe('recordPriceSchema', () => {
  const base = { market: 'the-home-depot:US', code: '307960649', price: '19.98', observedAt: '2026-11-29T14:30' };
  it('accepts a minimal submission with defaults', () => {
    const r = recordPriceSchema.parse(base);
    expect(r).toMatchObject({ codeType: 'auto', priceType: 'unknown', shelfStock: 'not_checked', storeId: '' });
  });
  it('rejects malformed prices and quantities with message keys', () => {
    const r = recordPriceSchema.safeParse({ ...base, price: '19,98', quantitySeen: '2.5' });
    expect(r.success).toBe(false);
    const issues = Object.fromEntries(r.error!.issues.map((i) => [i.path[0], i.message]));
    expect(issues).toEqual({ price: 'sourcing.errors.priceInvalid', quantitySeen: 'sourcing.errors.quantityInvalid' });
  });
});
