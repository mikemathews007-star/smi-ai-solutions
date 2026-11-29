// Countries, currencies, postal codes, addresses, time zones, historical FX.
// FX rates below are synthetic test values, not real market rates.
import { describe, expect, it } from 'vitest';
import { addRates, createBusiness, createUser, tx } from './helpers.mjs';

describe('reference data', () => {
  it('seeds ISO currencies with correct minor units', () =>
    tx(async (db) => {
      const rows = await db.q("select code, minor_unit from currencies where code in ('USD','JPY','EUR') order by code");
      expect(rows).toEqual([
        { code: 'EUR', minor_unit: 2 },
        { code: 'JPY', minor_unit: 0 },
        { code: 'USD', minor_unit: 2 },
      ]);
    }));

  it('links every seeded marketplace to a seeded country and currency; only EBAY_US is active', () =>
    tx(async (db) => {
      expect(await db.val('select count(*)::int from marketplaces where is_active')).toBe(1);
      expect(await db.val("select is_active from marketplaces where id = 'EBAY_US'")).toBe(true);
      expect(await db.val("select currency_code from marketplaces where id = 'EBAY_GB'")).toBe('GBP');
    }));

  it('is readable without signing in', () =>
    tx(async (db) => {
      await db.asAnon();
      expect(await db.val('select count(*)::int from countries')).toBeGreaterThan(10);
    }));
});

describe('postal codes and addresses', () => {
  it.each([
    ['US', '77064', true], ['US', '77064-1234', true], ['US', '7706', false],
    ['CA', 'K1A 0B1', true], ['CA', 'k1a0b1', true], ['CA', 'D1A 0B1', false],
    ['GB', 'SW1A 1AA', true], ['GB', 'sw1a1aa', true], ['GB', '12345', false],
    ['DE', '10115', true], ['NL', '1012 JS', true], ['PL', '00-950', true], ['PL', '00950', false],
    ['JP', '100-0001', true], ['JP', '1000001', true],
    ['IE', 'D02 X285', true], ['IE', null, true],   // Ireland: Eircode optional
    ['US', null, false],                             // required in the US
    ['ZZ', '12345', false],                          // unknown country
  ])('%s %s → %s', (country, code, ok) =>
    tx(async (db) => {
      expect(await db.val('select app.is_valid_postal_code($1, $2)', [country, code])).toBe(ok);
    }));

  it('requires a postal code where the country does, and normalizes it', () =>
    tx(async (db) => {
      const u = await createUser(db);
      const b = await createBusiness(db, u);
      await db.asUser(u);
      await db.fails(
        "insert into addresses (business_id, country_code, address_line1, locality) values ($1, 'US', '1 Main St', 'Houston')",
        [b],
        /postal code is required/,
      );
      const id = await db.val(
        "insert into addresses (business_id, country_code, address_line1, locality, postal_code) values ($1, 'GB', '10 Downing St', 'London', ' sw1a   2aa ') returning id",
        [b],
      );
      expect(await db.val('select postal_code_normalized from addresses where id = $1', [id])).toBe('SW1A 2AA');
      // Ireland does not require one.
      await db.q("insert into addresses (business_id, country_code, address_line1, locality) values ($1, 'IE', '1 Main St', 'Cork')", [b]);
    }));

  it('rejects a subdivision code that belongs to another country', () =>
    tx(async (db) => {
      await db.asAdmin();
      await db.q("insert into country_subdivisions (country_code, code, name) values ('US', 'US-TX', 'Texas')");
      await db.fails(
        "insert into addresses (country_code, subdivision_code, address_line1, postal_code) values ('CA', 'US-TX', 'x', 'K1A 0B1')",
        [],
        /foreign key/,
      );
      await db.q("insert into addresses (country_code, subdivision_code, address_line1, postal_code) values ('US', 'US-TX', 'x', '77064')");
    }));
});

describe('time zones', () => {
  it('accepts IANA zone names and rejects invalid ones', () =>
    tx(async (db) => {
      const u = await createUser(db);
      await db.asUser(u);
      await db.q("update users set timezone = 'Asia/Kolkata' where id = $1", [u]);
      await db.q("update users set timezone = 'America/Argentina/Buenos_Aires' where id = $1", [u]);
      await db.fails("update users set timezone = 'Mars/Olympus_Mons' where id = $1", [u], /iana_timezone/);
      await db.fails("update users set timezone = '+05' where id = $1", [u], /iana_timezone/);
    }));
});

describe('historical FX', () => {
  const rates = [
    ['2026-11-02', 'EUR', 'USD', '1.100000'],
    ['2026-11-02', 'EUR', 'GBP', '0.850000'],
    ['2026-11-02', 'EUR', 'JPY', '160.000000'],
    ['2026-11-03', 'EUR', 'USD', '1.200000'],
  ];

  it('returns identity, direct, inverse and cross rates as of a date', () =>
    tx(async (db) => {
      await addRates(db, rates);
      const look = (f, t, d) => db.one('select rate::float8 as rate, rate_date::text, method from app.fx_lookup($1, $2, $3)', [f, t, d]);
      expect(await look('USD', 'USD', '2026-11-02')).toEqual({ rate: 1, rate_date: '2026-11-02', method: 'identity' });
      expect(await look('EUR', 'USD', '2026-11-02')).toEqual({ rate: 1.1, rate_date: '2026-11-02', method: 'direct' });
      expect(await look('EUR', 'USD', '2026-11-03')).toEqual({ rate: 1.2, rate_date: '2026-11-03', method: 'direct' });
      const inv = await look('USD', 'EUR', '2026-11-02');
      expect(inv.method).toBe('inverse');
      expect(inv.rate).toBeCloseTo(1 / 1.1, 10);
      const cross = await look('GBP', 'USD', '2026-11-02');
      expect(cross.method).toBe('cross:EUR');
      expect(cross.rate).toBeCloseTo(1.1 / 0.85, 10);
    }));

  it('uses the latest earlier rate (weekends/holidays) within the staleness window, else unknown', () =>
    tx(async (db) => {
      await addRates(db, rates);
      // Saturday 2026-11-07 → most recent rate (2026-11-03).
      expect(await db.val("select rate_date::text from app.fx_lookup('EUR', 'USD', '2026-11-07')")).toBe('2026-11-03');
      // More than 7 days later → no rate rather than a stale guess.
      expect(await db.val("select count(*)::int from app.fx_lookup('EUR', 'USD', '2026-11-20')")).toBe(0);
      // Before any rate exists → unknown.
      expect(await db.val("select app.fx_rate('EUR', 'USD', '2026-10-01')")).toBeNull();
    }));

  it('converts minor units across currencies with different decimals', () =>
    tx(async (db) => {
      await addRates(db, rates);
      // €12.34 → ¥ at 160 = ¥1974.4 → 1974 (JPY has 0 decimals)
      expect(await db.val("select app.convert_minor(1234, 'EUR', 'JPY', '2026-11-02')")).toBe('1974');
      // ¥1000 → € at 1/160 = €6.25 → 625 cents
      expect(await db.val("select app.convert_minor(1000, 'JPY', 'EUR', '2026-11-02')")).toBe('625');
      expect(await db.val("select app.convert_minor(1000, 'USD', 'CHF', '2026-11-02')")).toBeNull();
    }));

  it('rejects synthetic rates unless the session opts in', () =>
    tx(async (db) => {
      await db.asAdmin();
      await db.fails(
        "insert into fx_rates (source, rate_date, base_currency, quote_currency, rate, is_synthetic) values ('test', '2026-11-02', 'EUR', 'USD', 1.1, true)",
        [],
        /synthetic data is not allowed/,
      );
    }));
});
