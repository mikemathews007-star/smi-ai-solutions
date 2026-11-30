// Migration 0014: receiving purchases, landed cost, listings following stock,
// realized profit completeness, private products, invitations.
import { describe, expect, it } from 'vitest';
import { addMember, createBusiness, createProduct, createUser, homeDepotId, tx } from './helpers.mjs';

async function purchase(db, { b, u, currency = 'USD', tax = 330, shipping = 0, discount = 0, rate = null, lines }) {
  await db.asUser(u);
  const id = await db.val(
    `insert into purchases (business_id, country_code, purchased_at, currency_code, subtotal_minor, tax_minor, shipping_minor,
       discount_minor, fx_rate_to_base, created_by)
     values ($1, 'US', '2026-11-02T15:00:00Z', $2, $3, $4, $5, $6, $7, $8) returning id`,
    [b, currency, lines.reduce((a, l) => a + l.qty * l.unit, 0), tax, shipping, discount, rate, u],
  );
  const ids = [];
  for (const l of lines) {
    ids.push(await db.val(
      `insert into purchase_lines (purchase_id, business_id, product_id, quantity, unit_cost_minor, condition)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [id, b, l.product, l.qty, l.unit, l.condition ?? 'new'],
    ));
  }
  return { id, lines: ids };
}

async function setup(db) {
  const u = await createUser(db, 'owner');
  const b = await createBusiness(db, u);
  const pA = await createProduct(db, '036000291452', 'Product A');
  const pB = await createProduct(db, '4006381333931', 'Product B');
  return { u, b, pA, pB };
}

describe('receiving a purchase', () => {
  it('allocates tax, shipping and discounts exactly and posts received movements', () =>
    tx(async (db) => {
      const t = await setup(db);
      // Lines 3 × 10.00 and 1 × 10.01 (subtotal 40.01), tax 3.30.
      // Exact shares 2.4744 / 0.8256 → floors 2.47 + 0.82, the last cent goes to the larger fraction (B) → 2.47 / 0.83.
      const p = await purchase(db, { ...t, lines: [{ product: t.pA, qty: 3, unit: 1000 }, { product: t.pB, qty: 1, unit: 1001, condition: 'used' }] });
      expect(await db.val("select public.receive_purchase($1, jsonb_build_object($2::text, 'Shelf A1'))", [p.id, p.lines[0]])).toBe(2);
      const items = await db.q(
        `select product_id = $2 as is_a, unit_cost_minor::int as unit, quantity_on_hand as qty, condition, storage_location as loc, unit_cost_base_minor::int as base
         from inventory_items where business_id = $1 order by unit_cost_minor`,
        [t.b, t.pA],
      );
      // A: (30.00 + 2.47) / 3 = 10.8233 → 10.82; B: 10.01 + 0.83 = 10.84
      expect(items).toEqual([
        { is_a: true, unit: 1082, qty: 3, condition: 'new', loc: 'Shelf A1', base: 1082 },
        { is_a: false, unit: 1084, qty: 1, condition: 'used', loc: null, base: 1084 },
      ]);
      expect(await db.val("select count(*)::int from inventory_movements where reason = 'received'")).toBe(2);
      // Idempotent: lines already received are skipped.
      expect(await db.val('select public.receive_purchase($1)', [p.id])).toBe(0);
    }));

  it('applies discounts and carries the purchase exchange rate to the lots', () =>
    tx(async (db) => {
      const t = await setup(db);
      // EUR purchase, user-supplied rate 1.1; discount 1.00 on 2 × 20.00 → landed 19.50 each → base 21.45
      const p = await purchase(db, { ...t, currency: 'EUR', tax: 0, discount: 100, rate: 1.1, lines: [{ product: t.pA, qty: 2, unit: 2000 }] });
      await db.q('select public.receive_purchase($1)', [p.id]);
      expect(await db.one('select unit_cost_minor::int as unit, currency_code as cur, unit_cost_base_minor::int as base, fx_source from inventory_items')).toEqual({
        unit: 1950, cur: 'EUR', base: 2145, fx_source: 'user_supplied',
      });
    }));

  it('requires purchase and inventory permissions', () =>
    tx(async (db) => {
      const t = await setup(db);
      const p = await purchase(db, { ...t, lines: [{ product: t.pA, qty: 1, unit: 500 }] });
      const viewer = await createUser(db, 'viewer');
      await addMember(db, t.b, viewer, 'viewer');
      await db.asUser(viewer);
      await db.fails('select public.receive_purchase($1)', [p.id], /permission denied/);
    }));
});

describe('sales and realized profit', () => {
  it('snapshots cost of goods, reduces stock and marks the listing sold out at zero', () =>
    tx(async (db) => {
      const t = await setup(db);
      const p = await purchase(db, { ...t, tax: 0, lines: [{ product: t.pA, qty: 2, unit: 1000 }] });
      await db.q('select public.receive_purchase($1)', [p.id]);
      const item = await db.val('select id from inventory_items');
      const listing = await db.val(
        `insert into business_listings (business_id, inventory_item_id, marketplace_id, currency_code, list_price_minor, quantity_listed, status, listed_at)
         values ($1, $2, 'EBAY_US', 'USD', 2500, 2, 'active', now()) returning id`,
        [t.b, item],
      );
      const sell = async (qty) => {
        const sale = await db.val(
          `insert into sales (business_id, channel, marketplace_id, sold_at, currency_code, item_subtotal_minor, marketplace_fees_minor, shipping_cost_minor, created_by)
           values ($1, 'marketplace', 'EBAY_US', now(), 'USD', $2, 300, 500, $3) returning id`,
          [t.b, 2000 * qty, t.u],
        );
        await db.q(
          'insert into sale_lines (sale_id, business_id, product_id, inventory_item_id, quantity, unit_price_minor) values ($1, $2, $3, $4, $5, 2000)',
          [sale, t.b, t.pA, item, qty],
        );
        return sale;
      };
      const s1 = await sell(1);
      // net = 20.00 − 3.00 − 5.00 = 12.00; COGS 10.00 → profit 2.00
      expect(await db.one('select cogs_base_minor::int as cogs, profit_base_minor::int as profit, cogs_incomplete as inc from sale_profit where sale_id = $1', [s1])).toEqual({ cogs: 1000, profit: 200, inc: false });
      expect(await db.val('select status from business_listings where id = $1', [listing])).toBe('active');
      await sell(1);
      expect(await db.val('select quantity_on_hand from inventory_items where id = $1', [item])).toBe(0);
      expect(await db.val('select status from business_listings where id = $1', [listing])).toBe('sold_out');
      // Selling more than on hand fails.
      await db.fails(
        `with s as (insert into sales (business_id, channel, marketplace_id, sold_at, currency_code, item_subtotal_minor)
                    values ($1, 'marketplace', 'EBAY_US', now(), 'USD', 100) returning id)
         insert into sale_lines (sale_id, business_id, product_id, inventory_item_id, quantity, unit_price_minor)
         select id, $1, $2, $3, 1, 100 from s`,
        [t.b, t.pA, item],
        /negative/,
      );
    }));

  it('a sale without a cost basis is incomplete, not 100 % profit', () =>
    tx(async (db) => {
      const t = await setup(db);
      await db.asUser(t.u);
      const sale = await db.val(
        `insert into sales (business_id, channel, marketplace_id, sold_at, currency_code, item_subtotal_minor, created_by)
         values ($1, 'marketplace', 'EBAY_US', now(), 'USD', 5000, $2) returning id`,
        [t.b, t.u],
      );
      await db.q('insert into sale_lines (sale_id, business_id, product_id, quantity, unit_price_minor) values ($1, $2, $3, 1, 5000)', [sale, t.b, t.pA]);
      expect(await db.val('select cogs_incomplete from sale_profit where sale_id = $1', [sale])).toBe(true);
    }));
});

describe('private products', () => {
  it('are visible only to their business and cannot be shared', () =>
    tx(async (db) => {
      const t = await setup(db);
      const other = await createUser(db, 'other');
      await createBusiness(db, other);
      await db.asUser(t.u);
      const id = await db.val("select public.register_private_product($1, 'Vintage lamp (thrift)')", [t.b]);
      expect(await db.val('select title from products where id = $1', [id])).toBe('Vintage lamp (thrift)');
      await db.asUser(other);
      expect(await db.val('select count(*)::int from products where id = $1', [id])).toBe(0);
      await db.fails("select public.register_private_product($1, 'x')", [t.b], /permission denied/);

      await db.asUser(t.u);
      const obs = await db.val(
        `insert into product_prices (business_id, product_id, retailer_id, country_code, currency_code, price_minor, source_type, submitted_by, observed_at)
         values ($1, $2, $3, 'US', 'USD', 500, 'user_submitted', $4, now()) returning id`,
        [t.b, id, await homeDepotId(db), t.u],
      );
      await db.fails(
        "insert into discoveries (business_id, submitted_by, price_observation_id, visibility) values ($1, $2, $3, 'community')",
        [t.b, t.u, obs],
        /private products cannot be shared/,
      );
    }));
});

describe('invitations', () => {
  it('the invited email can accept once; others cannot', () =>
    tx(async (db) => {
      const t = await setup(db);
      const guest = await createUser(db, 'guest');
      const email = await db.val('select email::text from users where id = $1', [guest]);
      const stranger = await createUser(db, 'stranger');
      await db.asUser(t.u);
      const inv = await db.val(
        `insert into business_invitations (business_id, email, role, token_hash, invited_by, expires_at)
         values ($1, $2, 'viewer', sha256(gen_random_uuid()::text::bytea), $3, now() + interval '14 days') returning id`,
        [t.b, email.toUpperCase(), t.u],
      );
      await db.asUser(stranger, 'stranger@example.test');
      expect(await db.val('select count(*)::int from public.my_invitations()')).toBe(0);
      await db.fails('select public.respond_to_invitation($1, true)', [inv], /not available/);

      await db.asUser(guest, email);
      expect(await db.one('select business_name, role from public.my_invitations()')).toEqual({ business_name: 'Test Business', role: 'viewer' });
      expect(await db.val('select public.respond_to_invitation($1, true)', [inv])).toBe(t.b);
      expect(await db.val("select app.has_permission($1, 'inventory.read')", [t.b])).toBe(true);
      expect(await db.val("select app.has_permission($1, 'inventory.write')", [t.b])).toBe(false);
      await db.fails('select public.respond_to_invitation($1, true)', [inv], /not available/);
      expect(await db.val('select count(*)::int from public.my_invitations()')).toBe(0);
    }));

  it('declined and expired invitations cannot be used; admins cannot invite owners', () =>
    tx(async (db) => {
      const t = await setup(db);
      const guest = await createUser(db, 'guest');
      const email = await db.val('select email::text from users where id = $1', [guest]);
      await db.asUser(t.u);
      const ins = (expires) =>
        db.val(
          `insert into business_invitations (business_id, email, role, token_hash, invited_by, expires_at)
           values ($1, $2, 'member', sha256(gen_random_uuid()::text::bytea), $3, ${expires}) returning id`,
          [t.b, email, t.u],
        );
      const expired = await ins("now() - interval '1 minute'");
      await db.asUser(guest, email);
      await db.fails('select public.respond_to_invitation($1, true)', [expired], /not available/);
      await db.asUser(t.u);
      await db.q('update business_invitations set revoked_at = now() where id = $1', [expired]);
      const open = await ins("now() + interval '1 day'");
      await db.asUser(guest, email);
      expect(await db.val('select public.respond_to_invitation($1, false)', [open])).toBeNull();
      await db.fails('select public.respond_to_invitation($1, true)', [open], /not available/);
      await db.asUser(t.u);
      await db.fails(
        `insert into business_invitations (business_id, email, role, token_hash, invited_by, expires_at)
         values ($1, 'x@example.test', 'owner', sha256('x'::bytea), $2, now() + interval '1 day')`,
        [t.b, t.u],
        /check constraint/,
      );
    }));
});

describe('QA-01 reporting currency', () => {
  it('can change before records exist, not after', () =>
    tx(async (db) => {
      const u = await createUser(db);
      const b = await createBusiness(db, u);
      await db.asUser(u);
      await db.q("update businesses set base_currency = 'CAD' where id = $1", [b]);
      await db.q(
        `insert into purchases (business_id, country_code, purchased_at, currency_code, subtotal_minor, created_by)
         values ($1, 'CA', now(), 'CAD', 1000, $2)`,
        [b, u],
      );
      await db.fails("update businesses set base_currency = 'USD' where id = $1", [b], /reporting currency cannot change/);
      await db.q("update businesses set name = 'Renamed' where id = $1", [b]);
    }));
});
