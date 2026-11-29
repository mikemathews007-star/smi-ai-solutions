// Purchases → inventory ledger → sales → profit, with FX snapshots.
// All amounts and rates are synthetic test values.
import { describe, expect, it } from 'vitest';
import { addRates, createBusiness, createProduct, createUser, homeDepotId, tx } from './helpers.mjs';

async function setup(db, bizOverrides = {}) {
  const u = await createUser(db);
  const b = await createBusiness(db, u, bizOverrides);
  const p = await createProduct(db);
  const hd = await homeDepotId(db);
  return { u, b, p, hd };
}

describe('purchases', () => {
  it('computes totals and snapshots the base-currency amount', () =>
    tx(async (db) => {
      const { u, b, hd } = await setup(db);
      await db.asUser(u);
      const row = await db.one(
        `insert into purchases (business_id, retailer_id, country_code, purchased_at, currency_code,
                                subtotal_minor, tax_minor, shipping_minor, discount_minor, created_by)
         values ($1, $2, 'US', '2026-11-02T15:00:00Z', 'USD', 10000, 825, 0, 500, $3)
         returning total_minor, base_currency, fx_rate_to_base::float8 as rate, fx_source, total_base_minor`,
        [b, hd, u],
      );
      expect(row).toEqual({ total_minor: '10325', base_currency: 'USD', rate: 1, fx_source: 'identity', total_base_minor: '10325' });
    }));

  it('converts a foreign-currency purchase using the rate for the local business date', () =>
    tx(async (db) => {
      // Business reports in GBP; buys in USD in the US.
      const { u, b, hd } = await setup(db, { base_currency: 'GBP', home_country: 'GB', timezone: 'Europe/London' });
      await addRates(db, [
        ['2026-11-02', 'EUR', 'USD', '1.100000'],
        ['2026-11-02', 'EUR', 'GBP', '0.880000'],
        ['2026-11-03', 'EUR', 'USD', '1.000000'],
        ['2026-11-03', 'EUR', 'GBP', '0.800000'],
      ]);
      await db.asUser(u);
      // 23:30 UTC on 2 Nov is still 2 Nov in London (GMT in November).
      const row = await db.one(
        `insert into purchases (business_id, retailer_id, country_code, purchased_at, currency_code, subtotal_minor)
         values ($1, $2, 'US', '2026-11-02T23:30:00Z', 'USD', 11000)
         returning fx_rate_date::text, fx_source, total_base_minor`,
        [b, hd],
      );
      // $110.00 × (0.88 / 1.10) = £88.00
      expect(row).toEqual({ fx_rate_date: '2026-11-02', fx_source: 'test', total_base_minor: '8800' });
    }));

  it('keeps a user-supplied rate (e.g. the card statement rate) and leaves unknown rates unknown', () =>
    tx(async (db) => {
      const { u, b } = await setup(db);
      await db.asUser(u);
      const supplied = await db.one(
        `insert into purchases (business_id, country_code, purchased_at, currency_code, subtotal_minor, fx_rate_to_base)
         values ($1, 'CA', '2026-11-02T12:00:00Z', 'CAD', 10000, 0.7) returning fx_source, total_base_minor`,
        [b],
      );
      expect(supplied).toEqual({ fx_source: 'user_supplied', total_base_minor: '7000' });
      const unknown = await db.one(
        `insert into purchases (business_id, country_code, purchased_at, currency_code, subtotal_minor)
         values ($1, 'CA', '2026-11-02T12:00:00Z', 'CAD', 10000) returning fx_rate_to_base, total_base_minor`,
        [b],
      );
      expect(unknown).toEqual({ fx_rate_to_base: null, total_base_minor: null });
    }));

  it('ignores a client attempt to set a different base currency', () =>
    tx(async (db) => {
      const { u, b } = await setup(db);
      await db.asUser(u);
      const base = await db.val(
        `insert into purchases (business_id, country_code, purchased_at, currency_code, subtotal_minor, base_currency)
         values ($1, 'US', now(), 'USD', 100, 'EUR') returning base_currency`,
        [b],
      );
      expect(base).toBe('USD');
    }));
});

describe('inventory ledger and sales', () => {
  async function stocked(db) {
    const s = await setup(db);
    await db.asUser(s.u);
    const purchase = await db.val(
      `insert into purchases (business_id, retailer_id, country_code, purchased_at, currency_code, subtotal_minor)
       values ($1, $2, 'US', now(), 'USD', 3000) returning id`,
      [s.b, s.hd],
    );
    const line = await db.val(
      'insert into purchase_lines (purchase_id, business_id, product_id, quantity, unit_cost_minor) values ($1, $2, $3, 3, 1000) returning id',
      [purchase, s.b, s.p],
    );
    const item = await db.val(
      `insert into inventory_items (business_id, product_id, purchase_line_id, currency_code, unit_cost_minor)
       values ($1, $2, $3, 'USD', 1000) returning id`,
      [s.b, s.p, line],
    );
    await db.q(
      "insert into inventory_movements (business_id, inventory_item_id, quantity_delta, reason, purchase_line_id) values ($1, $2, 3, 'received', $3)",
      [s.b, item, line],
    );
    return { ...s, purchase, line, item };
  }

  const onHand = (db, item) => db.val('select quantity_on_hand from inventory_items where id = $1', [item]);

  it('maintains quantity on hand only through movements', () =>
    tx(async (db) => {
      const s = await stocked(db);
      expect(await onHand(db, s.item)).toBe(3);
      await db.fails('update inventory_items set quantity_on_hand = 99 where id = $1', [s.item], /permission denied/);
      await db.fails(
        "insert into inventory_movements (business_id, inventory_item_id, quantity_delta, reason) values ($1, $2, -5, 'adjusted')",
        [s.b, s.item],
        /negative/,
      );
      await db.fails('update inventory_movements set quantity_delta = 10', [], /permission denied/);
      await db.fails("insert into inventory_movements (business_id, inventory_item_id, quantity_delta, reason) values ($1, $2, 1, 'sold')", [s.b, s.item], /check constraint/);
    }));

  it('records a sale: net proceeds, COGS snapshot, stock decrement, profit view', () =>
    tx(async (db) => {
      const s = await stocked(db);
      const sale = await db.one(
        `insert into sales (business_id, channel, marketplace_id, external_order_id, sold_at, destination_country,
                            currency_code, item_subtotal_minor, shipping_charged_minor, tax_collected_minor,
                            marketplace_fees_minor, payment_fees_minor, shipping_cost_minor)
         values ($1, 'marketplace', 'EBAY_US', 'TEST-ORDER-1', now(), 'US', 'USD', 5000, 800, 412, 700, 30, 650)
         returning id, net_proceeds_minor, net_proceeds_base_minor`,
        [s.b],
      );
      // 5000 + 800 − 700 − 30 − 650 = 4420 (tax collected is excluded)
      expect(sale.net_proceeds_minor).toBe('4420');
      expect(sale.net_proceeds_base_minor).toBe('4420');

      await db.q(
        'insert into sale_lines (sale_id, business_id, product_id, inventory_item_id, quantity, unit_price_minor) values ($1, $2, $3, $4, 2, 2500)',
        [sale.id, s.b, s.p, s.item],
      );
      expect(await onHand(db, s.item)).toBe(1);
      expect(await db.one('select cogs_base_minor, profit_base_minor, cogs_incomplete from sale_profit where sale_id = $1', [sale.id])).toEqual({
        cogs_base_minor: '2000',
        profit_base_minor: '2420',
        cogs_incomplete: false,
      });

      // Selling more than on hand fails.
      await db.fails(
        'insert into sale_lines (sale_id, business_id, product_id, inventory_item_id, quantity, unit_price_minor) values ($1, $2, $3, $4, 2, 2500)',
        [sale.id, s.b, s.p, s.item],
        /negative/,
      );
      // Deleting the sale restores stock through a reversal movement.
      await db.q('delete from sales where id = $1', [sale.id]);
      expect(await onHand(db, s.item)).toBe(3);
    }));

  it('enforces one external order id per marketplace per business and channel consistency', () =>
    tx(async (db) => {
      const s = await stocked(db);
      const ins = `insert into sales (business_id, channel, marketplace_id, external_order_id, sold_at, currency_code, item_subtotal_minor)
                   values ($1, $2, $3, $4, now(), 'USD', 100)`;
      await db.q(ins, [s.b, 'marketplace', 'EBAY_US', 'DUP-1']);
      await db.fails(ins, [s.b, 'marketplace', 'EBAY_US', 'DUP-1'], /sales_external_order_uniq/);
      await db.fails(ins, [s.b, 'local', 'EBAY_US', null], /check constraint/);
      await db.q(ins, [s.b, 'local', null, null]);
    }));

  it('rejects a sale line whose inventory item is for another product', () =>
    tx(async (db) => {
      const s = await stocked(db);
      const other = await createProduct(db, '4006381333931');
      await db.asUser(s.u);
      const sale = await db.val("insert into sales (business_id, channel, sold_at, currency_code, item_subtotal_minor) values ($1, 'local', now(), 'USD', 100) returning id", [s.b]);
      await db.fails(
        'insert into sale_lines (sale_id, business_id, product_id, inventory_item_id, quantity, unit_price_minor) values ($1, $2, $3, $4, 1, 100)',
        [sale, s.b, other, s.item],
        /different product/,
      );
    }));
});

describe('sourcing opportunities and expenses', () => {
  it('derives profit, margin and ROI from the stored estimates', () =>
    tx(async (db) => {
      const { u, b, p, hd } = await setup(db);
      await db.asUser(u);
      const row = await db.one(
        `insert into sourcing_opportunities (business_id, product_id, source_country, source_retailer_id, buy_currency,
            buy_price_minor, destination_marketplace_id, destination_country, sale_currency, expected_sale_price_minor,
            sale_price_basis, est_marketplace_fees_minor, base_currency, fx_buy_to_base, fx_sale_to_base, fx_rate_date,
            est_total_cost_base_minor, est_net_proceeds_base_minor, calc_version)
         values ($1, $2, 'US', $3, 'USD', 2000, 'EBAY_US', 'US', 'USD', 5000, 'active_listings_median', 700,
                 'USD', 1, 1, current_date, 2000, 4300, 'test')
         returning est_profit_base_minor, margin_bps, roi_bps`,
        [b, p, hd],
      );
      // profit 2300; margin 2300/4300 = 53.48% → 5348 bps; ROI 2300/2000 = 115% → 11500 bps
      expect(row).toEqual({ est_profit_base_minor: '2300', margin_bps: 5348, roi_bps: 11500 });
    }));

  it('stores expenses by local date and converts to base currency', () =>
    tx(async (db) => {
      const { u, b } = await setup(db);
      await addRates(db, [['2026-11-02', 'EUR', 'USD', '1.100000']]);
      await db.asUser(u);
      const row = await db.one(
        `insert into expenses (business_id, category, description, incurred_on, currency_code, amount_minor)
         values ($1, 'shipping_supplies', 'Boxes', '2026-11-02', 'EUR', 2000) returning amount_base_minor`,
        [b],
      );
      expect(row.amount_base_minor).toBe('2200');
      // Members (sourcers) cannot see expenses.
      const member = await createUser(db, 'member');
      await db.asAdmin();
      await db.q("insert into business_memberships (business_id, user_id, role) values ($1, $2, 'member')", [b, member]);
      await db.asUser(member);
      expect(await db.val('select count(*)::int from expenses')).toBe(0);
    }));
});
