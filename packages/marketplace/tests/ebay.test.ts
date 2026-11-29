import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { TokenBucketLimiter } from '@platform/retail';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EbayAdapter } from '../src/ebay/adapter';
import { salesResponse, searchResponse } from './fixtures';

// Local server shaped like the eBay API (test double).
let server: http.Server;
let base = '';
const calls: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: string }> = [];
let searchStatus = 200;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      const path = new URL(req.url!, 'http://x').pathname;
      res.setHeader('content-type', 'application/json');
      if (path === '/identity/v1/oauth2/token') return res.end(JSON.stringify({ access_token: 'TEST-TOKEN', expires_in: 7200, token_type: 'Application Access Token' }));
      if (path === '/buy/browse/v1/item_summary/search') {
        res.statusCode = searchStatus;
        return res.end(searchStatus === 200 ? JSON.stringify(searchResponse) : '{}');
      }
      if (path === '/buy/marketplace_insights/v1_beta/item_sales/search') return res.end(JSON.stringify(salesResponse));
      res.statusCode = 404;
      res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  calls.length = 0;
  searchStatus = 200;
});

const adapter = () =>
  new EbayAdapter({
    clientId: 'test-client', clientSecret: 'test-secret', baseUrl: base, hashKey: 'test-key',
    limiter: new TokenBucketLimiter({ requests: 100, intervalMs: 1000 }),
  });

describe('eBay adapter — configuration', () => {
  it('without credentials, live capabilities are unavailable and calls are refused', async () => {
    const a = new EbayAdapter({ hashKey: 'k' });
    expect(a.configured).toBe(false);
    const caps = Object.fromEntries(a.capabilities({ credentialsConfigured: false, approved: [] }).map((c) => [c.capability, c]));
    expect(caps.active_listings!.available).toBe(false);
    expect(caps.completed_sales!.available).toBe(false);
    expect(caps.fee_estimates!.available).toBe(true);
    const r = await a.searchActive({ marketplaceId: 'EBAY_US', match: { by: 'gtin', gtin: '036000291452' } });
    expect(r).toMatchObject({ ok: false, error: { kind: 'capability_unavailable' } });
  });

  it('sold data stays unavailable without the Marketplace Insights approval', () => {
    const caps = Object.fromEntries(adapter().capabilities({ credentialsConfigured: true, approved: [] }).map((c) => [c.capability, c]));
    expect(caps.active_listings!.available).toBe(true);
    expect(caps.completed_sales!.available).toBe(false);
    expect(caps.completed_sales!.note).toMatch(/limited-release Marketplace Insights API/);
    const approved = Object.fromEntries(adapter().capabilities({ credentialsConfigured: true, approved: ['sold_data'] }).map((c) => [c.capability, c]));
    expect(approved.completed_sales!.available).toBe(true);
  });
});

describe('eBay Browse search (active listings)', () => {
  it('requests an app token once, searches by GTIN with marketplace and location headers', async () => {
    const a = adapter();
    const logs: unknown[] = [];
    const r = await a.searchActive(
      { marketplaceId: 'EBAY_US', match: { by: 'gtin', gtin: '036000291452' }, limit: 50, delivery: { country: 'US', postalCode: '77070' } },
      { log: (e) => logs.push(e) },
    );
    expect(r.ok).toBe(true);
    await a.searchActive({ marketplaceId: 'EBAY_US', match: { by: 'gtin', gtin: '036000291452' } });

    const tokenCalls = calls.filter((c) => c.url.startsWith('/identity'));
    expect(tokenCalls).toHaveLength(1); // cached
    expect(tokenCalls[0]!.method).toBe('POST');
    expect(tokenCalls[0]!.headers.authorization).toBe(`Basic ${Buffer.from('test-client:test-secret').toString('base64')}`);
    expect(new URLSearchParams(tokenCalls[0]!.body).get('grant_type')).toBe('client_credentials');

    const search = calls.find((c) => c.url.startsWith('/buy/browse'))!;
    const url = new URL(search.url, 'http://x');
    expect(url.searchParams.get('gtin')).toBe('036000291452');
    expect(url.searchParams.get('q')).toBeNull();
    expect(search.headers.authorization).toBe('Bearer TEST-TOKEN');
    expect(search.headers['x-ebay-c-marketplace-id']).toBe('EBAY_US');
    expect(decodeURIComponent(String(search.headers['x-ebay-c-enduserctx']))).toBe('contextualLocation=country=US,zip=77070');
    expect(JSON.stringify(logs)).not.toContain('TEST-TOKEN');
  });

  it('parses price, condition, shipping and seller fields; skips converted prices', async () => {
    const r = await adapter().searchActive({ marketplaceId: 'EBAY_US', match: { by: 'gtin', gtin: '036000291452' } });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.total).toBe(37);
    expect(r.value.listings).toHaveLength(3); // the GBP listing is skipped
    const [a, b, c] = r.value.listings;
    expect(a).toMatchObject({ kind: 'active_asking', priceMinor: 12999n, condition: 'new', conditionId: '1000', shipping: { type: 'free', costMinor: 0n }, sellerFeedbackScore: 15000, sellerFeedbackPercentage: 99.8, sellerAccountType: 'BUSINESS', watchCount: 12, epid: '999001', matchMethod: 'gtin' });
    expect(b!.shipping).toEqual({ type: 'fixed', costMinor: 1250n });
    expect(c).toMatchObject({ condition: 'used', buyingOptions: ['AUCTION'], bidCount: 4, shipping: { type: 'calculated', costMinor: null }, itemCountry: 'CN' });
    // Seller ids are hashed, and the same seller hashes the same way.
    expect(a!.sellerRef).toMatch(/^[0-9a-f]{64}$/);
    expect(a!.sellerRef).toBe(c!.sellerRef);
    expect(JSON.stringify(r.value.listings, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))).not.toContain('synthetic_seller');
  });

  it('marks keyword searches as unverified matches', async () => {
    const r = await adapter().searchActive({ marketplaceId: 'EBAY_US', match: { by: 'keyword', keywords: 'cordless drill' } });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.listings.every((l) => l.matchMethod === 'keyword')).toBe(true);
    expect(new URL(calls.at(-1)!.url, 'http://x').searchParams.get('q')).toBe('cordless drill');
  });

  it('maps API errors', async () => {
    searchStatus = 401;
    expect(await adapter().searchActive({ marketplaceId: 'EBAY_US', match: { by: 'gtin', gtin: '1' } })).toMatchObject({ ok: false, error: { kind: 'not_authorized' } });
    expect(await adapter().searchActive({ marketplaceId: 'EBAY_XX', match: { by: 'gtin', gtin: '1' } })).toMatchObject({ ok: false, error: { kind: 'invalid_input' } });
  });
});

describe('eBay Marketplace Insights (sold data)', () => {
  it('refuses without approval and requires a category', async () => {
    const q = { marketplaceId: 'EBAY_US', match: { by: 'gtin' as const, gtin: '036000291452' }, categoryIds: ['20000'] };
    expect(await adapter().searchSold(q)).toMatchObject({ ok: false, error: { kind: 'not_authorized' } });
    expect(await adapter().searchSold({ ...q, categoryIds: [] }, { approved: true })).toMatchObject({ ok: false, error: { kind: 'invalid_input' } });
    expect(calls.filter((c) => c.url.includes('marketplace_insights'))).toHaveLength(0);
  });

  it('returns per-listing last sales, not individual transactions', async () => {
    const r = await adapter().searchSold(
      { marketplaceId: 'EBAY_US', match: { by: 'gtin', gtin: '036000291452' }, categoryIds: ['20000'] },
      { approved: true },
    );
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.windowDays).toBe(90);
    expect(r.value.observations[0]).toMatchObject({ kind: 'completed_sale', observation: 'listing_last_sale', priceMinor: 11800n, totalSoldQuantity: 6, source: 'ebay_marketplace_insights' });
    const token = calls.find((c) => c.url.startsWith('/identity'))!;
    expect(new URLSearchParams(token.body).get('scope')).toContain('buy.marketplace.insights');
  });
});
