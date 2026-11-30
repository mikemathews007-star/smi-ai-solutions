// Migration 0013: discoveries, verification evidence, community visibility, alerts.
import { describe, expect, it } from 'vitest';
import { addMember, createBusiness, createProduct, createUser, homeDepotId, tx } from './helpers.mjs';

async function observe(db, { business, user, product, retailer, price, at = 'now()', country = 'US', currency = 'USD' }) {
  await db.asUser(user);
  return db.val(
    `insert into product_prices (business_id, product_id, retailer_id, country_code, currency_code, price_minor, source_type,
       submitted_by, observed_at, stock_status, quantity_seen)
     values ($1, $2, $3, $4, $5, $6, 'user_submitted', $7, ${at}, 'in_stock', 3) returning id`,
    [business, product, retailer, country, currency, price, user],
  );
}

async function discover(db, { business, user, observation, visibility = 'community' }) {
  await db.asUser(user);
  return db.val(
    `insert into discoveries (business_id, submitted_by, price_observation_id, visibility, target_marketplace_id, category_slug)
     values ($1, $2, $3, $4, 'EBAY_US', 'tools_hardware') returning id`,
    [business, user, observation, visibility],
  );
}

async function setup(db) {
  const a = await createUser(db, 'a');
  const b = await createUser(db, 'b');
  const ba = await createBusiness(db, a);
  const bb = await createBusiness(db, b);
  const product = await createProduct(db);
  const hd = await homeDepotId(db);
  return { a, b, ba, bb, product, hd };
}

describe('discoveries', () => {
  it('copy their evidence from a real observation — submitters cannot set prices', () =>
    tx(async (db) => {
      const t = await setup(db);
      const obs = await observe(db, { business: t.ba, user: t.a, product: t.product, retailer: t.hd, price: 1999 });
      const id = await discover(db, { business: t.ba, user: t.a, observation: obs });
      expect(await db.one('select buy_price_minor::int as p, stock_status, quantity_seen, country_code from discoveries where id = $1', [id])).toEqual({
        p: 1999, stock_status: 'in_stock', quantity_seen: 3, country_code: 'US',
      });
      await db.fails(
        `insert into discoveries (business_id, submitted_by, price_observation_id, buy_price_minor) values ($1, $2, $3, 1)`,
        [t.ba, t.a, obs],
        /permission denied/,
      );
      await db.fails('update discoveries set buy_price_minor = 1 where id = $1', [id], /permission denied/);
    }));

  it('cannot be based on another business’s observation', () =>
    tx(async (db) => {
      const t = await setup(db);
      const obs = await observe(db, { business: t.ba, user: t.a, product: t.product, retailer: t.hd, price: 1999 });
      await db.asUser(t.b);
      await db.fails(
        `insert into discoveries (business_id, submitted_by, price_observation_id) values ($1, $2, $3)`,
        [t.bb, t.b, obs],
        /recorded/,
      );
    }));

  it('community discoveries are visible to other businesses without revealing the submitter', () =>
    tx(async (db) => {
      const t = await setup(db);
      const shared = await discover(db, { business: t.ba, user: t.a, observation: await observe(db, { business: t.ba, user: t.a, product: t.product, retailer: t.hd, price: 1999 }) });
      const p2 = await createProduct(db, '4006381333931');
      await discover(db, { business: t.ba, user: t.a, observation: await observe(db, { business: t.ba, user: t.a, product: p2, retailer: t.hd, price: 500 }), visibility: 'business' });
      await db.asUser(t.b);
      expect((await db.q('select id from discoveries')).map((r) => r.id)).toEqual([shared]);
      await db.fails('select business_id from discoveries', [], /permission denied/);
      await db.fails('select submitted_by from discoveries', [], /permission denied/);
      expect(await db.val('select app.discovery_is_mine($1)', [shared])).toBe(false);
      // The underlying observation stays private.
      expect(await db.val('select count(*)::int from product_prices')).toBe(0);
      await db.asUser(t.a);
      expect(await db.val('select app.discovery_is_mine($1)', [shared])).toBe(true);
      // Withdrawn community discoveries disappear for others.
      await db.q("update discoveries set status = 'withdrawn' where id = $1", [shared]);
      await db.asUser(t.b);
      expect(await db.val('select count(*)::int from discoveries')).toBe(0);
    }));
});

describe('reports and verification evidence', () => {
  it('other businesses confirm with their own observation, once; owners cannot self-report', () =>
    tx(async (db) => {
      const t = await setup(db);
      const id = await discover(db, { business: t.ba, user: t.a, observation: await observe(db, { business: t.ba, user: t.a, product: t.product, retailer: t.hd, price: 1999 }) });
      const report = `insert into discovery_reports (discovery_id, business_id, user_id, kind, price_observation_id) values ($1, $2, $3, $4, $5)`;

      await db.asUser(t.a);
      await db.fails(report, [id, t.ba, t.a, 'dispute', null], /its own discovery/);

      await db.asUser(t.b);
      await db.fails(report, [id, t.bb, t.b, 'confirm', null], /a confirmation needs your own observation/);
      const other = await createProduct(db, '96385074');
      const wrong = await observe(db, { business: t.bb, user: t.b, product: other, retailer: t.hd, price: 1999 });
      await db.fails(report, [id, t.bb, t.b, 'confirm', wrong], /same product at the same retailer/);
      const mine = await observe(db, { business: t.bb, user: t.b, product: t.product, retailer: t.hd, price: 1989 });
      await db.q(report, [id, t.bb, t.b, 'confirm', mine]);
      await db.fails(report, [id, t.bb, t.b, 'dispute', null], /discovery_reports_discovery_id_business_id_key/);

      expect(await db.one('select confirms, disputes, sold_out, authorized_match from app.discovery_evidence($1)', [[id]])).toEqual({
        confirms: 1, disputes: 0, sold_out: 0, authorized_match: false,
      });
    }));

  it('only an approved licensed-feed price within 2 % and 48 h counts as an authorized match', () =>
    tx(async (db) => {
      const t = await setup(db);
      const id = await discover(db, { business: t.ba, user: t.a, observation: await observe(db, { business: t.ba, user: t.a, product: t.product, retailer: t.hd, price: 2000 }) });
      await db.asService();
      const auth = await db.val(
        `insert into integration_authorizations (provider, capability, retailer_id, status, agreement_ref, approved_at)
         values ('test_feed', 'retail_prices', $1, 'approved', 'TEST', now()) returning id`,
        [t.hd],
      );
      const feed = (price, at) =>
        db.q(
          `insert into product_prices (product_id, retailer_id, country_code, currency_code, price_minor, source_type,
             integration_authorization_id, source_ref, observed_at)
           values ($1, $2, 'US', 'USD', $3, 'partner_feed', $4, gen_random_uuid()::text, ${at})`,
          [t.product, t.hd, price, auth],
        );
      await feed(2100, 'now()');                      // 5 % off → no match
      await feed(2010, "now() - interval '5 days'"); // too old → no match
      await db.asUser(t.b);
      expect(await db.val('select authorized_match from app.discovery_evidence($1)', [[id]])).toBe(false);
      await db.asService();
      await feed(2030, "now() - interval '1 hour'"); // 1.5 %, 1 h → match
      await db.asUser(t.b);
      expect(await db.one('select authorized_match, authorized_provider from app.discovery_evidence($1)', [[id]])).toEqual({ authorized_match: true, authorized_provider: 'test_feed' });
    }));
});

describe('watchlist alerts', () => {
  it('alerts the watcher on a price drop and when the target is reached', () =>
    tx(async (db) => {
      const t = await setup(db);
      await db.asUser(t.a);
      const wl = await db.val("insert into watchlists (business_id, name, created_by) values ($1, 'Drills', $2) returning id", [t.ba, t.a]);
      await db.q(
        `insert into watchlist_items (watchlist_id, business_id, product_id, target_currency, target_buy_price_minor, created_by)
         values ($1, $2, $3, 'USD', 1500, $4)`,
        [wl, t.ba, t.product, t.a],
      );
      await observe(db, { business: t.ba, user: t.a, product: t.product, retailer: t.hd, price: 2500, at: "now() - interval '2 days'" });
      await observe(db, { business: t.ba, user: t.a, product: t.product, retailer: t.hd, price: 2200 });   // drop
      await observe(db, { business: t.ba, user: t.a, product: t.product, retailer: t.hd, price: 1499 });   // below target
      await db.asUser(t.a);
      expect((await db.q('select kind, price_minor::int as p, previous_price_minor::int as prev from price_alerts order by price_minor desc'))).toEqual([
        { kind: 'price_drop', p: 2200, prev: 2500 },
        { kind: 'below_target', p: 1499, prev: 2200 },
      ]);
      expect(await db.val("select count(*)::int from notifications where type like 'watchlist.%'")).toBe(2);

      // Another business's private observation never triggers this business's alerts.
      await observe(db, { business: t.bb, user: t.b, product: t.product, retailer: t.hd, price: 100 });
      await db.asUser(t.a);
      expect(await db.val('select count(*)::int from price_alerts')).toBe(2);
    }));

  it('community discoveries alert watchers who opted in', () =>
    tx(async (db) => {
      const t = await setup(db);
      await db.asUser(t.b);
      const wl = await db.val("insert into watchlists (business_id, name, created_by) values ($1, 'W', $2) returning id", [t.bb, t.b]);
      await db.q(
        `insert into watchlist_items (watchlist_id, business_id, product_id, include_community, created_by) values ($1, $2, $3, true, $4)`,
        [wl, t.bb, t.product, t.b],
      );
      await discover(db, { business: t.ba, user: t.a, observation: await observe(db, { business: t.ba, user: t.a, product: t.product, retailer: t.hd, price: 1999 }) });
      await db.asUser(t.b);
      expect(await db.one('select kind, price_minor::int as p from price_alerts')).toEqual({ kind: 'community_discovery', p: 1999 });
      expect(await db.val('select count(*)::int from notifications')).toBe(1);
    }));
});

describe('sourcing assumptions', () => {
  it('are private and editable only with business.update', () =>
    tx(async (db) => {
      const t = await setup(db);
      const viewer = await createUser(db, 'v');
      await addMember(db, t.ba, viewer, 'viewer');
      const up = `insert into business_sourcing_defaults (business_id, currency_code, sales_tax_bps, shipping_cost_minor, packaging_minor)
                  values ($1, 'USD', 825, 1200, 150) on conflict (business_id) do update set shipping_cost_minor = excluded.shipping_cost_minor`;
      await db.asUser(t.a);
      await db.q(up, [t.ba]);
      await db.asUser(viewer);
      expect(await db.val('select shipping_cost_minor::int from business_sourcing_defaults')).toBe(1200);
      await db.fails(up, [t.ba], /row-level security/);
      await db.asUser(t.b);
      expect(await db.val('select count(*)::int from business_sourcing_defaults')).toBe(0);
    }));
});
