// Data-provenance gates, billing, notifications, integration secrets.
import { describe, expect, it } from 'vitest';
import { createBusiness, createProduct, createUser, homeDepotId, tx } from './helpers.mjs';

describe('retailer data provenance (decision D3)', () => {
  const vendorPrice = `insert into product_prices (product_id, retailer_id, country_code, currency_code, price_minor,
                         source_type, integration_authorization_id, observed_at)
                       values ($1, $2, 'US', 'USD', 1999, 'vendor_feed', $3, now())`;

  it('rejects automated retailer prices without an approved authorization', () =>
    tx(async (db) => {
      const p = await createProduct(db);
      const hd = await homeDepotId(db);
      await db.asService();
      const pending = await db.val(
        "insert into integration_authorizations (provider, capability, retailer_id, status) values ('vendor_x', 'retail_prices', $1, 'pending') returning id",
        [hd],
      );
      await db.fails(vendorPrice, [p, hd, pending], /approved retail_prices integration/);
    }));

  it('cannot mark an authorization approved without a recorded agreement', () =>
    tx(async (db) => {
      const hd = await homeDepotId(db);
      await db.asService();
      await db.fails(
        "insert into integration_authorizations (provider, capability, retailer_id, status, approved_at) values ('vendor_x', 'retail_prices', $1, 'approved', now())",
        [hd],
        /check constraint/,
      );
    }));

  it('accepts automated prices once an authorization is approved, and they are visible to all tenants', () =>
    tx(async (db) => {
      const p = await createProduct(db);
      const hd = await homeDepotId(db);
      await db.asService();
      const auth = await db.val(
        `insert into integration_authorizations (provider, capability, retailer_id, status, agreement_ref, approved_at, approved_by)
         values ('vendor_x', 'retail_prices', $1, 'approved', 'TEST-AGREEMENT', now(), 'owner') returning id`,
        [hd],
      );
      await db.q(vendorPrice, [p, hd, auth]);
      const u = await createUser(db);
      await db.asUser(u);
      expect(await db.val("select count(*)::int from product_prices where source_type = 'vendor_feed'")).toBe(1);
    }));

  it('does not let clients submit prices posing as a vendor feed', () =>
    tx(async (db) => {
      const u = await createUser(db);
      const b = await createBusiness(db, u);
      const p = await createProduct(db);
      const hd = await homeDepotId(db);
      await db.asService();
      const auth = await db.val(
        `insert into integration_authorizations (provider, capability, retailer_id, status, agreement_ref, approved_at)
         values ('vendor_x', 'retail_prices', $1, 'approved', 'TEST-AGREEMENT', now()) returning id`,
        [hd],
      );
      await db.asUser(u);
      const asClient = (businessId, authId) =>
        db.fails(
          `insert into product_prices (business_id, product_id, retailer_id, country_code, currency_code, price_minor,
                                       source_type, integration_authorization_id, submitted_by, observed_at)
           values ($1, $2, $3, 'US', 'USD', 1999, 'vendor_feed', $4, $5, now())`,
          [businessId, p, hd, authId, u],
          /approved retail_prices integration|product_prices_provenance|row-level security/,
        );
      await asClient(b, null);      // no authorization
      await asClient(b, auth);      // real approved authorization id, but tenant-scoped row
      await asClient(null, auth);   // global row: clients may not write global data
    }));

  it('defaults stock to unknown and validates currency and dates', () =>
    tx(async (db) => {
      const u = await createUser(db);
      const b = await createBusiness(db, u);
      const p = await createProduct(db);
      const hd = await homeDepotId(db);
      await db.asUser(u);
      const ins = `insert into product_prices (business_id, product_id, retailer_id, country_code, currency_code, price_minor,
                                               source_type, submitted_by, observed_at)
                   values ($1, $2, $3, $4, $5, 1999, 'user_submitted', $6, $7) returning stock_status`;
      expect((await db.one(ins, [b, p, hd, 'US', 'USD', u, new Date()])).stock_status).toBe('unknown');
      await db.fails(ins, [b, p, hd, 'CA', 'USD', u, new Date()], /does not match retailer market currency/);
      await db.fails(ins, [b, p, hd, 'US', 'USD', u, new Date(Date.now() + 86_400_000)], /future/);
      await db.fails(ins, [b, p, hd, 'GB', 'GBP', u, new Date()], /foreign key/); // no Home Depot GB market
    }));
});

describe('sold data provenance', () => {
  it('requires an approved sold_data authorization for Marketplace Insights rows', () =>
    tx(async (db) => {
      const p = await createProduct(db);
      await db.asService();
      const pending = await db.val(
        "insert into integration_authorizations (provider, capability, marketplace_id, status) values ('ebay', 'sold_data', 'EBAY_US', 'pending') returning id",
      );
      const ins = `insert into marketplace_sales_observations (marketplace_id, product_id, currency_code, sold_price_minor,
                     sold_at, source, source_ref, integration_authorization_id)
                   values ('EBAY_US', $1, 'USD', 2500, now(), 'ebay_marketplace_insights', $2, $3)`;
      await db.fails(ins, [p, 'ref-1', pending], /approved sold_data authorization/);
      await db.q(
        "update integration_authorizations set status = 'approved', agreement_ref = 'TEST', approved_at = now() where id = $1",
        [pending],
      );
      await db.q(ins, [p, 'ref-1', pending]);
    }));

  it('keeps user-reported sold prices private to the business', () =>
    tx(async (db) => {
      const a = await createUser(db);
      const other = await createUser(db);
      const b = await createBusiness(db, a);
      await createBusiness(db, other);
      const p = await createProduct(db);
      await db.asUser(a);
      await db.q(
        `insert into marketplace_sales_observations (business_id, marketplace_id, product_id, currency_code, sold_price_minor,
           sold_at, source, reported_by) values ($1, 'EBAY_US', $2, 'USD', 2500, now(), 'user_reported', $3)`,
        [b, p, a],
      );
      await db.asUser(other);
      expect(await db.val('select count(*)::int from marketplace_sales_observations')).toBe(0);
    }));
});

describe('synthetic data guard', () => {
  it('rejects synthetic rows unless the session opts in', () =>
    tx(async (db) => {
      const u = await createUser(db);
      const b = await createBusiness(db, u);
      const p = await createProduct(db);
      const hd = await homeDepotId(db);
      await db.asUser(u);
      const ins = `insert into product_prices (business_id, product_id, retailer_id, country_code, currency_code, price_minor,
                     source_type, submitted_by, observed_at, is_synthetic)
                   values ($1, $2, $3, 'US', 'USD', 1, 'user_submitted', $4, now(), true)`;
      await db.fails(ins, [b, p, hd, u], /synthetic data is not allowed/);
      await db.allowSynthetic();
      await db.q(ins, [b, p, hd, u]);
    }));
});

describe('subscriptions and billing', () => {
  it('is read-only for clients and visible only to billing roles', () =>
    tx(async (db) => {
      const owner = await createUser(db);
      const viewer = await createUser(db);
      const b = await createBusiness(db, owner);
      await db.asAdmin();
      await db.q("insert into business_memberships (business_id, user_id, role) values ($1, $2, 'viewer')", [b, viewer]);
      await db.asService();
      await db.q("insert into plans (code, name) values ('test_plan', 'Test plan')");
      await db.q("insert into subscriptions (business_id, plan_code, status, stripe_subscription_id) values ($1, 'test_plan', 'active', 'sub_TEST1')", [b]);

      await db.asUser(owner);
      expect(await db.val('select count(*)::int from subscriptions')).toBe(1);
      await db.fails("update subscriptions set status = 'canceled'", [], /permission denied/);
      await db.asUser(viewer);
      expect(await db.val('select count(*)::int from subscriptions')).toBe(0);
    }));

  it('allows only one live subscription per business', () =>
    tx(async (db) => {
      const owner = await createUser(db);
      const b = await createBusiness(db, owner);
      await db.asService();
      await db.q("insert into plans (code, name) values ('test_plan', 'Test plan')");
      const ins = "insert into subscriptions (business_id, plan_code, status, stripe_subscription_id) values ($1, 'test_plan', $2, $3)";
      await db.q(ins, [b, 'canceled', 'sub_OLD']);
      await db.q(ins, [b, 'active', 'sub_NEW']);
      await db.fails(ins, [b, 'trialing', 'sub_THIRD'], /subscriptions_one_live_per_business/);
    }));
});

describe('notifications', () => {
  it('shows users only their own notifications, and only read_at is editable', () =>
    tx(async (db) => {
      const a = await createUser(db);
      const c = await createUser(db);
      const b = await createBusiness(db, a);
      await db.asService();
      const n = await db.val(
        "insert into notifications (user_id, business_id, type, title) values ($1, $2, 'watchlist.margin_reached', 't') returning id",
        [a, b],
      );
      await db.asUser(c);
      expect(await db.val('select count(*)::int from notifications')).toBe(0);
      await db.asUser(a);
      await db.q('update notifications set read_at = now() where id = $1', [n]);
      await db.fails("update notifications set title = 'x' where id = $1", [n], /permission denied/);
      await db.fails("insert into notifications (user_id, type, title) values ($1, 'x.y', 'spoof')", [a], /permission denied/);
    }));

  it('hides business notifications after the user leaves that business', () =>
    tx(async (db) => {
      const owner = await createUser(db);
      const m = await createUser(db);
      const b = await createBusiness(db, owner);
      await db.asAdmin();
      await db.q("insert into business_memberships (business_id, user_id, role) values ($1, $2, 'member')", [b, m]);
      await db.asService();
      await db.q("insert into notifications (user_id, business_id, type, title) values ($1, $2, 'watchlist.margin_reached', 't')", [m, b]);
      await db.asUser(m);
      expect(await db.val('select count(*)::int from notifications')).toBe(1);
      await db.q('delete from business_memberships where business_id = $1 and user_id = $2', [b, m]);
      expect(await db.val('select count(*)::int from notifications')).toBe(0);
    }));
});

describe('integrations', () => {
  it('never exposes token ciphertext to clients', () =>
    tx(async (db) => {
      const owner = await createUser(db);
      const b = await createBusiness(db, owner);
      await db.asService();
      await db.q(
        `insert into integration_connections (business_id, provider, marketplace_id, external_account_id,
           access_token_ciphertext, token_key_id) values ($1, 'ebay', 'EBAY_US', 'test-seller', '\\x00', 'k1')`,
        [b],
      );
      await db.asUser(owner);
      expect(await db.val('select external_account_id from integration_connections')).toBe('test-seller');
      await db.fails('select access_token_ciphertext from integration_connections', [], /permission denied/);
      await db.fails('select * from integration_connections', [], /permission denied/);
    }));

  it('rejects logs that contain secret-looking keys and scopes logs to the business', () =>
    tx(async (db) => {
      const owner = await createUser(db);
      const stranger = await createUser(db);
      const b = await createBusiness(db, owner);
      await createBusiness(db, stranger);
      await db.asService();
      await db.fails(
        `insert into integration_logs (business_id, provider, operation, direction, result, metadata)
         values ($1, 'ebay', 'browse.search', 'outbound', 'success', '{"access_token":"abc"}')`,
        [b],
        /integration_logs_no_secrets/,
      );
      await db.q(
        `insert into integration_logs (business_id, provider, operation, direction, result, http_status, metadata)
         values ($1, 'ebay', 'browse.search', 'outbound', 'rate_limited', 429, '{"quota_remaining":0}')`,
        [b],
      );
      await db.asUser(owner);
      expect(await db.val('select count(*)::int from integration_logs')).toBe(1);
      await db.asUser(stranger);
      expect(await db.val('select count(*)::int from integration_logs')).toBe(0);
    }));
});
