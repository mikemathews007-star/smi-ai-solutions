// Migration 0011: marketplace cache writer, listing detail, sold kinds, fee profiles.
import { describe, expect, it } from 'vitest';
import { addMember, createBusiness, createProduct, createUser, tx } from './helpers.mjs';

async function asWriter(db) {
  await db.asAdmin();
  await db.q('set local role marketplace_writer');
}

function listing(productId, extra = {}) {
  return {
    marketplace_id: 'EBAY_US',
    external_listing_id: `v1|${Math.random().toString().slice(2, 14)}|0`,
    product_id: productId,
    currency_code: 'USD',
    price_minor: 2499,
    source: 'ebay_browse',
    expires_at: new Date(Date.now() + 3600e3),
    match_method: 'gtin',
    ...extra,
  };
}

function insertListing(db, l) {
  const cols = Object.keys(l);
  const params = cols.map((_, i) => `$${i + 1}`).join(',');
  return db.q(`insert into marketplace_listings (${cols.join(',')}) values (${params})`, Object.values(l));
}

describe('marketplace_writer role', () => {
  it('can store listings and stats but cannot see tenant data', () =>
    tx(async (db) => {
      const u = await createUser(db);
      await createBusiness(db, u);
      const p = await createProduct(db);
      await asWriter(db);
      await insertListing(db, listing(p, { condition_id: '1000', buying_options: ['FIXED_PRICE'], seller_feedback_percentage: 99.5 }));
      await db.q(
        `insert into marketplace_listing_stats (product_id, marketplace_id, basis, currency_code, sample_size, price_median_minor,
           price_min_minor, price_max_minor, source, match_method, total_listings)
         values ($1, 'EBAY_US', 'active_listings', 'USD', 1, 2499, 2499, 2499, 'ebay_browse', 'gtin', 37)`,
        [p],
      );
      for (const t of ['businesses', 'users', 'product_prices', 'sales', 'business_fee_profiles']) {
        await db.fails(`select * from ${t}`, [], /permission denied/);
      }
    }));

  it('may only store sold data from an authorized source', () =>
    tx(async (db) => {
      const p = await createProduct(db);
      await asWriter(db);
      await db.fails(
        `insert into marketplace_sales_observations (marketplace_id, product_id, currency_code, sold_price_minor, sold_at, source)
         values ('EBAY_US', $1, 'USD', 100, now(), 'user_reported')`,
        [p],
        /row-level security|check constraint/,
      );
      await db.fails(
        `insert into marketplace_sales_observations (marketplace_id, product_id, currency_code, sold_price_minor, sold_at, source,
           observation_kind, total_sold_quantity, window_days)
         values ('EBAY_US', $1, 'USD', 100, now(), 'ebay_marketplace_insights', 'listing_last_sale', 4, 90)`,
        [p],
        /check constraint|approved sold_data/,
      );
    }));

  it('keyword hits are never tied to a product', () =>
    tx(async (db) => {
      const p = await createProduct(db);
      await asWriter(db);
      const l = listing(p, { match_method: 'keyword' });
      const cols = Object.keys(l);
      await db.fails(
        `insert into marketplace_listings (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')})`,
        Object.values(l),
        /marketplace_listings_keyword_unmatched/,
      );
    }));

  it('signed-in users still cannot write the shared marketplace cache', () =>
    tx(async (db) => {
      const u = await createUser(db);
      await db.asUser(u);
      await db.fails(
        `insert into marketplace_listings (marketplace_id, external_listing_id, currency_code, price_minor, source, expires_at)
         values ('EBAY_US', 'x', 'USD', 1, 'ebay_browse', now())`,
        [],
        /permission denied/,
      );
    }));
});

describe('business fee profiles', () => {
  it('owners set fees; viewers read; other businesses see nothing', () =>
    tx(async (db) => {
      const owner = await createUser(db);
      const viewer = await createUser(db);
      const stranger = await createUser(db);
      const b = await createBusiness(db, owner);
      await createBusiness(db, stranger);
      await addMember(db, b, viewer, 'viewer');
      const upsert = `insert into business_fee_profiles (business_id, marketplace_id, currency_code, final_value_fee_bps, per_order_fee_minor)
                      values ($1, 'EBAY_US', 'USD', $2, 40)
                      on conflict (business_id, marketplace_id) do update set final_value_fee_bps = excluded.final_value_fee_bps`;
      await db.asUser(owner);
      await db.q(upsert, [b, 1325]);
      await db.fails(upsert, [b, 6000], /check constraint/);
      await db.asUser(viewer);
      expect(await db.val('select final_value_fee_bps from business_fee_profiles')).toBe(1325);
      await db.fails(upsert, [b, 1000], /row-level security/);
      await db.asUser(stranger);
      expect(await db.val('select count(*)::int from business_fee_profiles')).toBe(0);
    }));
});

describe('0018: eBay account deletion and rate limits', () => {
  it('ebay_forget_user removes that seller’s cached listings, only for marketplace_writer', async () => {
    await tx(async (db) => {
      const hash = 'a'.repeat(64);
      const other = 'b'.repeat(64);
      await db.asAdmin();
      await db.allowSynthetic();
      const product = await db.val("insert into products (title, created_via) values ('x', 'manual') returning id");
      for (const [id, h] of [['L1', hash], ['L2', hash], ['L3', other]]) {
        await db.q(
          `insert into marketplace_listings (marketplace_id, external_listing_id, product_id, currency_code, price_minor, seller_ref_hash,
             last_seen_at, expires_at, listing_status, match_method, source, is_synthetic)
           values ('EBAY_US', $1, $2, 'USD', 1000, $3, now(), now() + interval '1 day', 'active', 'gtin', 'ebay_browse', true)`,
          [id, product, h],
        );
      }
      await db.asUser(await createUser(db, 'mkt'));
      await db.fails('select * from app.ebay_forget_user($1, $2)', [hash, []], /permission denied/);
      await db.asAdmin();
      await db.q('set local role marketplace_writer');
      expect(await db.one('select * from app.ebay_forget_user($1, $2)', [hash, ['someone']])).toEqual({ listings_removed: 2, connections_removed: 0 });
      await db.asAdmin();
      expect(await db.val("select count(*)::int from marketplace_listings where external_listing_id in ('L1','L2','L3')")).toBe(1);
    });
  });

  it('rate limits count per user and window', async () => {
    await tx(async (db) => {
      const a = await createUser(db, 'rl-a');
      const b = await createUser(db, 'rl-b');
      await db.asUser(a);
      const hits = [];
      for (let i = 0; i < 4; i++) hits.push(await db.val("select public.hit_rate_limit('test.action', 3, 3600)"));
      expect(hits).toEqual([true, true, true, false]);
      await db.asUser(b);
      expect(await db.val("select public.hit_rate_limit('test.action', 3, 3600)")).toBe(true);
      await db.asAnon();
      await db.fails("select public.hit_rate_limit('test.action', 3, 3600)", [], /permission denied/);
    });
  });
});
