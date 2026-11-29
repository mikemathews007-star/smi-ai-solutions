// Migration 0010: retailer SKU schemes, identifier RPCs, feed quantities, store numbers.
import { describe, expect, it } from 'vitest';
import { createBusiness, createProduct, createUser, homeDepotId, tx } from './helpers.mjs';

describe('retailer SKU schemes', () => {
  it('treats the same number in different schemes as different identifiers', () =>
    tx(async (db) => {
      const hd = await homeDepotId(db);
      const p1 = await createProduct(db, '036000291452');
      const p2 = await createProduct(db, '4006381333931');
      const ins = `insert into product_identifiers (product_id, id_type, value, retailer_id, country_code, scheme)
                   values ($1, 'RETAILER_SKU', '123456', $2, 'US', $3)`;
      await db.q(ins, [p1, hd, 'hd_store_sku']);
      await db.q(ins, [p2, hd, 'hd_internet_number']);
      const p3 = await createProduct(db, '96385074');
      await db.fails(ins, [p3, hd, 'hd_store_sku'], /product_identifiers_sku_uniq/);
      await db.fails(
        "insert into product_identifiers (product_id, id_type, value, scheme) values ($1, 'UPC_A', '012345678905', 'hd_store_sku')",
        [p1],
        /product_identifiers_scheme_scope/,
      );
    }));
});

describe('identifier RPCs', () => {
  it('register_product finds by scheme and fills a missing title only', () =>
    tx(async (db) => {
      const u = await createUser(db);
      const hd = await homeDepotId(db);
      await db.asUser(u);
      const reg = (title) =>
        db.val("select register_product('RETAILER_SKU', '205784953', $1, null, $2, 'US', 'manual', 'hd_internet_number')", [title, hd]);
      const p = await reg(null);
      expect(await reg('Cordless Drill (test)')).toBe(p);
      expect(await db.val('select title from products where id = $1', [p])).toBe('Cordless Drill (test)');
      await reg('Other title');
      expect(await db.val('select title from products where id = $1', [p])).toBe('Cordless Drill (test)');
      await db.fails("select register_product('RETAILER_SKU', '1', null, null, null, null)", [], /retailer and country/);
    }));

  it('add_product_identifier attaches, is idempotent, and refuses conflicts', () =>
    tx(async (db) => {
      const u = await createUser(db);
      const hd = await homeDepotId(db);
      const other = await createProduct(db, '4006381333931');
      await db.asUser(u);
      const p = await db.val("select register_product('RETAILER_SKU', '205784953', 'Test', null, $1, 'US', 'manual', 'hd_internet_number')", [hd]);
      const a = await db.val("select add_product_identifier($1, 'UPC_A', '0360-0029-1452')", [p]);
      expect(await db.val("select add_product_identifier($1, 'UPC_A', '036000291452')", [p])).toBe(a);
      expect(await db.val("select find_product_by_code('UPC_A', '036000291452')")).toBe(p);
      await db.fails("select add_product_identifier($1, 'EAN_13', '4006381333931')", [p], /product_identifiers_gtin_one_product/);
      await db.fails("select add_product_identifier($1, 'MARKETPLACE_PRODUCT_ID', 'x')", [other], /unsupported identifier type/);
      await db.asAnon();
      await db.fails("select add_product_identifier($1, 'MPN', 'X-1')", [p], /permission denied/);
    }));
});

describe('price observations vs reported inventory', () => {
  it('only feeds may carry reported quantities; people record quantity seen', () =>
    tx(async (db) => {
      const u = await createUser(db);
      const b = await createBusiness(db, u);
      const p = await createProduct(db);
      const hd = await homeDepotId(db);
      await db.asUser(u);
      const ins = `insert into product_prices (business_id, product_id, retailer_id, country_code, currency_code, price_minor,
                     source_type, submitted_by, observed_at, quantity_seen, quantity_reported)
                   values ($1, $2, $3, 'US', 'USD', 999, 'user_submitted', $4, now(), $5, $6)`;
      await db.q(ins, [b, p, hd, u, 4, null]);
      await db.fails(ins, [b, p, hd, u, null, 4], /product_prices_reported_only_from_feeds|permission denied/);
    }));
});

describe('business stores', () => {
  it('allows one store number per business per retailer market, private to the business', () =>
    tx(async (db) => {
      const a = await createUser(db);
      const c = await createUser(db);
      const ba = await createBusiness(db, a);
      const bc = await createBusiness(db, c);
      const hd = await homeDepotId(db);
      const ins = `insert into retail_locations (business_id, retailer_id, country_code, external_store_id, name, timezone)
                   values ($1, $2, 'US', '0589', 'My store', 'America/Chicago')`;
      await db.asUser(a);
      await db.q(ins, [ba, hd]);
      await db.fails(ins, [ba, hd], /retail_locations_business_store_uniq/);
      await db.asUser(c);
      await db.q(ins, [bc, hd]); // another business may save the same store
      expect(await db.val('select count(*)::int from retail_locations')).toBe(1);
    }));
});
