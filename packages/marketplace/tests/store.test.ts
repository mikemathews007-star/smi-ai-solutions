// Integration: storing marketplace results as marketplace_writer in a fresh database.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error — plain ESM helper from the db package
import { createDatabase, dropDatabase } from '../../db/tests/global-setup.mjs';
// @ts-expect-error — plain ESM helper from the db package
import { migrate } from '../../db/scripts/migrate.mjs';
import { summarizeActive } from '../src/analytics';
import { callsToday, logMarketplaceCall, saveActiveSearch, saveSoldObservations } from '../src/store';
import type { ActiveSearchResult, ListingObservation } from '../src/types';

const NAME = `arb_mkt_${process.pid}_${Date.now()}`;
let client: pg.Client;
let productId: string;
let businessId: string;

const L = (id: string, o: Partial<ListingObservation> = {}): ListingObservation => ({
  kind: 'active_asking', marketplaceId: 'EBAY_US', externalId: id, title: 'SYNTHETIC', matchMethod: 'gtin', epid: null,
  condition: 'new', conditionId: '1000', conditionLabel: 'New', buyingOptions: ['FIXED_PRICE'], currency: 'USD', priceMinor: 12999n,
  shipping: { type: 'free', costMinor: 0n }, sellerRef: 'a'.repeat(64), sellerFeedbackScore: 10, sellerFeedbackPercentage: 99.5,
  sellerAccountType: 'INDIVIDUAL', bidCount: null, watchCount: 3, itemCountry: 'CN', url: 'https://www.ebay.com/itm/1',
  createdAt: null, endsAt: null, categoryIds: [], ...o,
});

beforeAll(async () => {
  const url = await createDatabase(NAME);
  await migrate(url);
  client = new pg.Client({ connectionString: url });
  await client.connect();
  productId = (await client.query("insert into products (title, created_via) values ('SYNTHETIC', 'manual') returning id")).rows[0].id;
  const user = (await client.query("insert into users (id, email) values (gen_random_uuid(), 'x@example.test') returning id")).rows[0].id;
  businessId = (await client.query("insert into businesses (name, base_currency, home_country, created_by) values ('B', 'USD', 'US', $1) returning id", [user])).rows[0].id;
}, 60_000);

afterAll(async () => {
  await client?.end();
  await dropDatabase(NAME);
});

describe('marketplace store', () => {
  it('saves listings and a stats snapshot; re-fetch updates instead of duplicating', async () => {
    const result: ActiveSearchResult = { total: 37, listings: [L('v1|1|0'), L('v1|2|0', { priceMinor: 13900n, itemCountry: 'US' })], fetchedAt: new Date(), match: { by: 'gtin', gtin: '036000291452' }, deliveryContext: 'US' };
    await saveActiveSearch(client, { productId, result, summary: summarizeActive(result.listings, 37, 'USD'), marketplaceId: 'EBAY_US', ttlMs: 3600e3 });
    await saveActiveSearch(client, { productId, result: { ...result, total: 30, listings: [L('v1|1|0', { priceMinor: 11999n })] }, summary: summarizeActive([L('v1|1|0', { priceMinor: 11999n })], 30, 'USD'), marketplaceId: 'EBAY_US', ttlMs: 3600e3 });

    const listings = (await client.query('select external_listing_id, price_minor::int as p, product_id = $1 as tied, item_country_code, match_method from marketplace_listings order by 1', [productId])).rows;
    expect(listings).toEqual([
      { external_listing_id: 'v1|1|0', p: 11999, tied: true, item_country_code: null, match_method: 'gtin' }, // CN not seeded → unknown, not an error
      { external_listing_id: 'v1|2|0', p: 13900, tied: true, item_country_code: 'US', match_method: 'gtin' },
    ]);
    const stats = (await client.query('select total_listings, sample_size, price_median_minor::int as med from marketplace_listing_stats order by computed_at')).rows;
    expect(stats).toEqual([
      { total_listings: 37, sample_size: 2, med: (12999 + 13900) / 2 | 0 },
      { total_listings: 30, sample_size: 1, med: 11999 },
    ]);
  });

  it('a keyword hit never re-ties or creates statistics', async () => {
    const result: ActiveSearchResult = { total: 5, listings: [L('v1|1|0', { matchMethod: 'keyword' }), L('v1|9|0', { matchMethod: 'keyword' })], fetchedAt: new Date(), match: { by: 'keyword', keywords: 'drill' }, deliveryContext: null };
    const before = (await client.query('select count(*)::int n from marketplace_listing_stats')).rows[0].n;
    await saveActiveSearch(client, { productId, result, summary: summarizeActive(result.listings, 5, 'USD'), marketplaceId: 'EBAY_US', ttlMs: 3600e3 });
    const rows = (await client.query("select external_listing_id, product_id is not null as tied, match_method from marketplace_listings where external_listing_id in ('v1|1|0','v1|9|0') order by 1")).rows;
    expect(rows).toEqual([
      { external_listing_id: 'v1|1|0', tied: true, match_method: 'gtin' },   // earlier barcode match kept
      { external_listing_id: 'v1|9|0', tied: false, match_method: 'keyword' },
    ]);
    expect((await client.query('select count(*)::int n from marketplace_listing_stats')).rows[0].n).toBe(before);
  });

  it('refuses sold data without an approved authorization', async () => {
    const pending = (await client.query(
      "insert into integration_authorizations (provider, capability, marketplace_id, status) values ('ebay', 'sold_data', 'EBAY_US', 'pending') returning id",
    )).rows[0].id;
    await expect(
      saveSoldObservations(client, {
        productId, authorizationId: pending,
        observations: [{ kind: 'completed_sale', observation: 'listing_last_sale', marketplaceId: 'EBAY_US', externalId: 'v1|5|0', title: null, condition: 'new', currency: 'USD', priceMinor: 11800n, soldAt: new Date('2026-11-20T00:00:00Z'), totalSoldQuantity: 6, windowDays: 90, source: 'ebay_marketplace_insights' }],
      }),
    ).rejects.toThrow(/approved sold_data authorization/);
  });

  it('logs calls per business for quotas', async () => {
    expect(await callsToday(client, businessId, 'ebay')).toBe(0);
    await logMarketplaceCall(client, businessId, { provider: 'ebay', operation: 'browse.item_summary.search', result: 'success', httpStatus: 200, durationMs: 120 });
    await logMarketplaceCall(client, null, { provider: 'ebay', operation: 'oauth.app_token', result: 'success' });
    expect(await callsToday(client, businessId, 'ebay')).toBe(1);
  });
});
