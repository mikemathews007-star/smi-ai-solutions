// Integration: licensed feed import against a real, freshly migrated database.
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error — plain ESM helper from the db package
import { createDatabase, dropDatabase } from '../../db/tests/global-setup.mjs';
// @ts-expect-error — plain ESM helper from the db package
import { migrate } from '../../db/scripts/migrate.mjs';
import { HD_INTERNET, HomeDepotAdapter } from '../src/adapters/home-depot';
import { FeedNotAuthorizedError, importPriceFeed, importStoreFeed } from '../src/feeds/import';
import { PgFeedSink } from '../src/feeds/pg-sink';

const NAME = `arb_retail_${process.pid}_${Date.now()}`;
let client: pg.Client;
const hd = new HomeDepotAdapter();
const PROVIDER = 'homedepot_affiliate_feed';

async function authorize(capability: string, status = 'approved'): Promise<string> {
  const r = await client.query<{ id: string }>(
    `insert into integration_authorizations (provider, capability, retailer_id, status, agreement_ref, approved_at)
     select $1, $2, id, $3::authorization_status, case when $3 = 'approved' then 'TEST-AGREEMENT' end,
            case when $3 = 'approved' then now() end
     from retailers where slug = 'the-home-depot' returning id`,
    [PROVIDER, capability, status],
  );
  return r.rows[0]!.id;
}

const rec = (id: string, over: Record<string, unknown> = {}) => ({
  recordId: id,
  retailerSku: { scheme: HD_INTERNET, value: '205784953' },
  gtin: '036000291452',
  title: 'Synthetic feed item',
  currency: 'USD',
  price: '19.98',
  observedAt: '2026-11-28T15:00:00-06:00',
  ...over,
});

beforeAll(async () => {
  const url = await createDatabase(NAME);
  await migrate(url);
  client = new pg.Client({ connectionString: url });
  await client.connect();
}, 60_000);

afterAll(async () => {
  await client?.end();
  await dropDatabase(NAME);
});

beforeEach(async () => {
  await client.query('delete from product_prices; delete from product_identifiers; delete from products; delete from retail_locations; delete from integration_authorizations; delete from integration_logs');
});

describe('PgFeedSink', () => {
  it('refuses a pending authorization and logs the refusal', async () => {
    const id = await authorize('retail_prices', 'pending');
    const opts = { provider: PROVIDER, authorizationId: id, country: 'US', sourceType: 'partner_feed' as const };
    await expect(importPriceFeed([rec('a')], hd, opts, new PgFeedSink(client), 2)).rejects.toBeInstanceOf(FeedNotAuthorizedError);
    expect((await client.query('select count(*)::int n from product_prices')).rows[0].n).toBe(0);
    expect((await client.query("select result from integration_logs")).rows).toEqual([{ result: 'rejected' }]);
  });

  it('imports prices idempotently with product matching and attribution', async () => {
    const id = await authorize('retail_prices');
    const opts = { provider: PROVIDER, authorizationId: id, country: 'US', sourceType: 'partner_feed' as const };
    const sink = new PgFeedSink(client);
    const first = await importPriceFeed([rec('a'), rec('b', { price: '17.50', priceType: 'sale' })], hd, opts, sink, 2);
    expect(first).toMatchObject({ inserted: 2, duplicates: 0, rejected: [] });
    const again = await importPriceFeed([rec('a')], hd, opts, sink, 2);
    expect(again).toMatchObject({ inserted: 0, duplicates: 1 });

    const rows = (await client.query(
      `select p.price_minor::int as price, p.source_type, p.source_ref, p.business_id, p.stock_status, p.quantity_reported,
              p.integration_authorization_id = $1 as attributed
       from product_prices p order by source_ref`, [id])).rows;
    expect(rows).toEqual([
      { price: 1998, source_type: 'partner_feed', source_ref: 'a', business_id: null, stock_status: 'unknown', quantity_reported: null, attributed: true },
      { price: 1750, source_type: 'partner_feed', source_ref: 'b', business_id: null, stock_status: 'unknown', quantity_reported: null, attributed: true },
    ]);
    // One product, holding both the UPC and the Internet #.
    const ids = (await client.query('select id_type, scheme from product_identifiers')).rows;
    expect(ids).toHaveLength(2);
    expect(ids).toEqual(expect.arrayContaining([{ id_type: 'UPC_A', scheme: null }, { id_type: 'RETAILER_SKU', scheme: HD_INTERNET }]));
    expect((await client.query('select count(*)::int n from products')).rows[0].n).toBe(1);
  });

  it('drops stock levels without an inventory authorization, keeps them with one', async () => {
    const id = await authorize('retail_prices');
    const opts = { provider: PROVIDER, authorizationId: id, country: 'US', sourceType: 'partner_feed' as const };
    const sink = new PgFeedSink(client);
    const s1 = await importPriceFeed([rec('a', { availability: { status: 'in_stock', quantity: 5 } })], hd, opts, sink, 2);
    expect(s1.availabilityDropped).toBe(1);
    await authorize('inventory');
    await importPriceFeed([rec('b', { availability: { status: 'in_stock', quantity: 5 } })], hd, opts, sink, 2);
    const rows = (await client.query('select source_ref, stock_status, quantity_reported from product_prices order by source_ref')).rows;
    expect(rows).toEqual([
      { source_ref: 'a', stock_status: 'unknown', quantity_reported: null },
      { source_ref: 'b', stock_status: 'in_stock', quantity_reported: 5 },
    ]);
  });

  it('the database itself refuses feed stock levels without inventory authorization', async () => {
    const id = await authorize('retail_prices');
    await client.query('begin');
    await client.query('set local role service_role');
    const product = (await client.query("insert into products (created_via) values ('vendor_feed') returning id")).rows[0].id;
    await expect(
      client.query(
        `insert into product_prices (product_id, retailer_id, country_code, currency_code, price_minor, source_type,
           integration_authorization_id, observed_at, stock_status, quantity_reported)
         select $1, id, 'US', 'USD', 100, 'partner_feed', $2, now(), 'in_stock', 9 from retailers where slug = 'the-home-depot'`,
        [product, id],
      ),
    ).rejects.toThrow(/require an approved inventory authorization/);
    await client.query('rollback');
  });

  it('imports a store directory, then store-level prices; unknown stores are rejected', async () => {
    const storesAuth = await authorize('store_locations');
    const pricesAuth = await authorize('retail_prices');
    const sink = new PgFeedSink(client);
    const stores = await importStoreFeed(
      [
        { storeNumber: '0589', name: 'Test Store', timezone: 'America/Chicago', address: { line1: '1 Test Rd', locality: 'Houston', region: 'TX', postalCode: '77070' } },
        { storeNumber: '12', name: 'Bad', timezone: 'UTC', address: { line1: 'x', locality: 'y' } },
      ],
      hd,
      { provider: PROVIDER, authorizationId: storesAuth, country: 'US', sourceType: 'partner_feed' },
      sink,
    );
    expect(stores).toMatchObject({ written: 1, rejected: [{ index: 1 }] });

    const s = await importPriceFeed(
      [rec('x', { storeNumber: '0589' }), rec('y', { storeNumber: '9999' })],
      hd,
      { provider: PROVIDER, authorizationId: pricesAuth, country: 'US', sourceType: 'partner_feed' },
      sink,
      2,
    );
    expect(s.inserted).toBe(1);
    expect(s.rejected[0]!.reason).toMatch(/unknown store 9999/);
    const loc = (await client.query(
      `select l.external_store_id from product_prices p join retail_locations l on l.id = p.retail_location_id`)).rows;
    expect(loc).toEqual([{ external_store_id: '0589' }]);
  });
});
