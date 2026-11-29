import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, expect, inject } from 'vitest';

const pool = new pg.Pool({ connectionString: inject('databaseUrl'), max: 4 });
afterAll(() => pool.end());

/**
 * Runs fn inside a transaction that is always rolled back, so tests never see
 * each other's data. The connection starts as the migration owner ("admin").
 */
export async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await fn(new Db(client));
  } finally {
    await client.query('rollback').catch(() => {});
    client.release();
  }
}

export class Db {
  constructor(client) {
    this.client = client;
    this.n = 0;
  }

  async q(sql, params = []) {
    return (await this.client.query(sql, params)).rows;
  }

  async one(sql, params = []) {
    const rows = await this.q(sql, params);
    return rows[0];
  }

  async val(sql, params = []) {
    const row = await this.one(sql, params);
    return row ? Object.values(row)[0] : undefined;
  }

  /** Act as a signed-in user (Supabase 'authenticated' role + JWT subject). */
  async asUser(userId, email) {
    await this.client.query('reset role');
    await this.client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: 'authenticated', ...(email ? { email } : {}) }),
    ]);
    await this.client.query('set local role authenticated');
    return this;
  }

  async asAnon() {
    await this.client.query('reset role');
    await this.client.query("select set_config('request.jwt.claims', '', true)");
    await this.client.query('set local role anon');
    return this;
  }

  async asService() {
    await this.client.query('reset role');
    await this.client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: 'service_role' })]);
    await this.client.query('set local role service_role');
    return this;
  }

  /** Back to the migration owner (bypasses RLS) for fixture setup. */
  async asAdmin() {
    await this.client.query('reset role');
    await this.client.query("select set_config('request.jwt.claims', '', true)");
    return this;
  }

  /** Expects the statement to fail; isolates the failure with a savepoint. */
  async fails(sql, params = [], pattern) {
    const sp = `sp_${++this.n}`;
    await this.client.query(`savepoint ${sp}`);
    try {
      await this.client.query(sql, params);
    } catch (err) {
      await this.client.query(`rollback to savepoint ${sp}`);
      if (pattern) expect(err.message).toMatch(pattern);
      return err;
    }
    await this.client.query(`release savepoint ${sp}`);
    throw new Error(`expected statement to fail: ${sql}`);
  }

  async allowSynthetic() {
    await this.client.query("select set_config('app.allow_synthetic', 'on', true)");
  }
}

// ---------------------------------------------------------------------------
// Fixtures (all values are synthetic test data)
// ---------------------------------------------------------------------------

export async function createUser(db, label = 'user') {
  const id = randomUUID();
  await db.asAdmin();
  await db.q('insert into users (id, email, display_name) values ($1, $2, $3)', [
    id,
    `${label}-${id.slice(0, 8)}@example.test`,
    label,
  ]);
  return id;
}

/** Creates a business the way the app will: as the signed-in user. */
export async function createBusiness(db, ownerId, overrides = {}) {
  const b = {
    name: 'Test Business',
    kind: 'individual',
    base_currency: 'USD',
    home_country: 'US',
    timezone: 'America/Chicago',
    ...overrides,
  };
  await db.asUser(ownerId);
  const id = await db.val(
    `insert into businesses (name, kind, base_currency, home_country, timezone, created_by)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [b.name, b.kind, b.base_currency, b.home_country, b.timezone, ownerId],
  );
  await db.asAdmin();
  return id;
}

export async function addMember(db, businessId, userId, role) {
  await db.asAdmin();
  await db.q(
    `insert into business_memberships (business_id, user_id, role, status, joined_at)
     values ($1, $2, $3, 'active', now())`,
    [businessId, userId, role],
  );
}

export async function homeDepotId(db) {
  return db.val("select id from retailers where slug = 'the-home-depot'");
}

export async function createProduct(db, code = '036000291452', title = 'Synthetic test product') {
  const type = code.length === 13 ? 'EAN_13' : code.length === 8 ? 'EAN_8' : 'UPC_A';
  await db.asAdmin();
  const id = await db.val("insert into products (title, created_via) values ($1, 'manual') returning id", [title]);
  await db.q('insert into product_identifiers (product_id, id_type, value, is_primary) values ($1, $2, $3, true)', [id, type, code]);
  return id;
}

/** Inserts synthetic FX rates (allowed only because the test opts in). */
export async function addRates(db, rows, source = 'test') {
  await db.asAdmin();
  await db.allowSynthetic();
  for (const [date, base, quote, rate] of rows) {
    await db.q(
      `insert into fx_rates (source, rate_date, base_currency, quote_currency, rate, is_synthetic)
       values ($1, $2, $3, $4, $5, true)`,
      [source, date, base, quote, rate],
    );
  }
}
