// Product identifiers: validation, normalization to GTIN-14, uniqueness rules.
// Reference values are the standard published examples, and their check digits
// were independently verified when the tests were written.
import { describe, expect, it } from 'vitest';
import { createBusiness, createProduct, createUser, homeDepotId, tx } from './helpers.mjs';

const gtin = (db, type, value) => db.val('select app.to_gtin14($1::identifier_type, $2)', [type, value]);

describe('GTIN normalization and validation', () => {
  it.each([
    ['UPC_A',   '036000291452',   '00036000291452'],
    ['GTIN_12', '036000291452',   '00036000291452'],
    ['EAN_13',  '0036000291452',  '00036000291452'],  // same item as the UPC-A above
    ['GTIN_13', '4006381333931',  '04006381333931'],
    ['EAN_8',   '96385074',       '00000096385074'],
    ['UPC_E',   '04252614',       '00042100005264'],  // UPC-E → UPC-A 042100005264
    ['UPC_E',   '01234565',       '00012345000065'],
    ['UPC_E',   '01234133',       '00012300000413'],
    ['ISBN_10', '0306406152',     '09780306406157'],
    ['ISBN_10', '080442957X',     '09780804429573'],  // X check character
    ['ISBN_13', '9780306406157',  '09780306406157'],
    ['GTIN_14', '10036000291459', '10036000291459'],  // case-pack indicator 1
  ])('%s %s → %s', (type, value, expected) =>
    tx(async (db) => {
      expect(await gtin(db, type, value)).toBe(expected);
    }));

  it.each([
    ['UPC_A',   '036000291453'],   // bad check digit
    ['UPC_A',   '36000291452'],    // wrong length
    ['EAN_13',  '4006381333932'],
    ['EAN_8',   '96385075'],
    ['UPC_E',   '24252614'],       // number system must be 0 or 1
    ['UPC_E',   '04252615'],       // bad check digit
    ['ISBN_10', '0306406153'],
    ['ISBN_13', '4006381333931'],  // valid EAN-13 but not an ISBN (no 978/979 prefix)
    ['GTIN_14', '10036000291458'],
    ['UPC_A',   '03600029145A'],
  ])('rejects %s %s', (type, value) =>
    tx(async (db) => {
      expect(await gtin(db, type, value)).toBeNull();
    }));

  it('returns NULL for non-GTIN identifier types', () =>
    tx(async (db) => {
      expect(await gtin(db, 'RETAILER_SKU', '1000123456')).toBeNull();
      expect(await gtin(db, 'MPN', 'ABC-123')).toBeNull();
    }));

  it('flags GS1 restricted-circulation numbers', () =>
    tx(async (db) => {
      const r = (g) => db.val('select app.is_restricted_gtin($1)', [g]);
      expect(await r('00212345678992')).toBe(true);  // UPC number system 2 (variable measure)
      expect(await r('02012345678904')).toBe(true);  // EAN-13 prefix 201
      expect(await r('00036000291452')).toBe(false);
      expect(await r('04006381333931')).toBe(false);
    }));
});

describe('product_identifiers constraints', () => {
  it('rejects an invalid GTIN on insert and strips separators from valid ones', () =>
    tx(async (db) => {
      const p = await createProduct(db, '036000291452');
      await db.fails(
        "insert into product_identifiers (product_id, id_type, value) values ($1, 'EAN_13', '4006381333932')",
        [p],
        /product_identifiers_gtin_valid/,
      );
      await db.q("insert into product_identifiers (product_id, id_type, value) values ($1, 'ISBN_13', '978-0-306-40615-7')", [p]);
      expect(await db.val("select value from product_identifiers where product_id = $1 and id_type = 'ISBN_13'", [p])).toBe('9780306406157');
    }));

  it('allows one product to hold equivalent forms (UPC-A + EAN-13) of the same GTIN', () =>
    tx(async (db) => {
      const p = await createProduct(db, '036000291452');
      await db.q("insert into product_identifiers (product_id, id_type, value) values ($1, 'EAN_13', '0036000291452')", [p]);
      expect(await db.val('select count(*)::int from product_identifiers where product_id = $1', [p])).toBe(2);
    }));

  it('prevents the same GTIN from being attached to two different products', () =>
    tx(async (db) => {
      await createProduct(db, '036000291452');
      const other = await db.val("insert into products (title, created_via) values ('other', 'manual') returning id");
      // EAN-13 form of the UPC-A already owned by the first product.
      await db.fails(
        "insert into product_identifiers (product_id, id_type, value) values ($1, 'EAN_13', '0036000291452')",
        [other],
        /product_identifiers_gtin_one_product/,
      );
    }));

  it('scopes restricted-circulation GTINs to a retailer', () =>
    tx(async (db) => {
      const hd = await homeDepotId(db);
      const p1 = await db.val("insert into products (created_via) values ('manual') returning id");
      await db.fails(
        "insert into product_identifiers (product_id, id_type, value) values ($1, 'UPC_A', '212345678992')",
        [p1],
        /product_identifiers_restricted_scope/,
      );
      await db.q(
        "insert into product_identifiers (product_id, id_type, value, retailer_id, country_code) values ($1, 'UPC_A', '212345678992', $2, 'US')",
        [p1, hd],
      );
    }));

  it('requires retailer scope for SKUs and keeps them unique per retailer market', () =>
    tx(async (db) => {
      const hd = await homeDepotId(db);
      const p1 = await createProduct(db, '036000291452');
      const p2 = await createProduct(db, '4006381333931');
      await db.fails(
        "insert into product_identifiers (product_id, id_type, value) values ($1, 'RETAILER_SKU', '1000123456')",
        [p1],
        /product_identifiers_sku_scope/,
      );
      await db.q(
        "insert into product_identifiers (product_id, id_type, value, retailer_id, country_code) values ($1, 'RETAILER_SKU', '1000123456', $2, 'US')",
        [p1, hd],
      );
      await db.fails(
        "insert into product_identifiers (product_id, id_type, value, retailer_id, country_code) values ($1, 'RETAILER_SKU', '1000123456', $2, 'US')",
        [p2, hd],
        /product_identifiers_sku_uniq/,
      );
      // Same SKU in another country market is a different identifier.
      await db.q(
        "insert into product_identifiers (product_id, id_type, value, retailer_id, country_code) values ($1, 'RETAILER_SKU', '1000123456', $2, 'CA')",
        [p2, hd],
      );
    }));
});

describe('register_product / find_product_by_code RPCs', () => {
  it('creates a product once and resolves any equivalent code to it', () =>
    tx(async (db) => {
      const u = await createUser(db);
      await createBusiness(db, u);
      await db.asUser(u);
      const p = await db.val("select register_product('UPC_A', '0360 0029 1452')");
      expect(await db.val("select register_product('EAN_13', '0036000291452')")).toBe(p);
      expect(await db.val("select find_product_by_code('GTIN_14', '00036000291452')")).toBe(p);
      expect(await db.val("select find_product_by_code('UPC_A', '012345678905')")).toBeNull();
      // The catalog row carries no title unless one was provided — nothing is guessed.
      expect(await db.val('select title from products where id = $1', [p])).toBeNull();
    }));

  it('rejects invalid codes and anonymous callers', () =>
    tx(async (db) => {
      const u = await createUser(db);
      await db.asUser(u);
      await db.fails("select register_product('UPC_A', '036000291453')", [], /invalid UPC_A/);
      await db.asAnon();
      await db.fails("select register_product('UPC_A', '036000291452')", [], /permission denied/);
    }));

  it('does not allow clients to write the shared catalog directly', () =>
    tx(async (db) => {
      const u = await createUser(db);
      await db.asUser(u);
      await db.fails("insert into products (title, created_via) values ('x', 'manual')", [], /permission denied/);
    }));
});
