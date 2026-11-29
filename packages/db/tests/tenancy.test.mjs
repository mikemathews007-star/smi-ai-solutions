// Multi-tenancy, memberships, role permissions and cross-tenant isolation.
import { describe, expect, it } from 'vitest';
import { addMember, createBusiness, createProduct, createUser, homeDepotId, tx } from './helpers.mjs';

describe('businesses and memberships', () => {
  it('makes the creator the owner of a new business', () =>
    tx(async (db) => {
      const u = await createUser(db);
      const b = await createBusiness(db, u);
      await db.asUser(u);
      expect(await db.one('select role, status from business_memberships where business_id = $1', [b])).toEqual({
        role: 'owner',
        status: 'active',
      });
      expect(await db.val("select count(*)::int from audit_log where business_id = $1 and action = 'insert'", [b])).toBe(1);
    }));

  it('cannot create a business on behalf of someone else', () =>
    tx(async (db) => {
      const a = await createUser(db);
      const b = await createUser(db);
      await db.asUser(a);
      await db.fails(
        "insert into businesses (name, base_currency, home_country, created_by) values ('x', 'USD', 'US', $1)",
        [b],
        /row-level security/,
      );
    }));

  it('keeps at least one active owner', () =>
    tx(async (db) => {
      const owner = await createUser(db);
      const b = await createBusiness(db, owner);
      await db.asUser(owner);
      await db.fails('delete from business_memberships where business_id = $1 and user_id = $2', [b, owner], /at least one active owner/);
      await db.fails("update business_memberships set role = 'admin' where business_id = $1 and user_id = $2", [b, owner], /at least one active owner/);
      await db.fails("update business_memberships set status = 'suspended' where business_id = $1 and user_id = $2", [b, owner], /at least one active owner/);
    }));

  it('only lets owners grant or change the owner role', () =>
    tx(async (db) => {
      const owner = await createUser(db);
      const admin = await createUser(db, 'admin');
      const member = await createUser(db, 'member');
      const b = await createBusiness(db, owner);
      await addMember(db, b, admin, 'admin');
      await addMember(db, b, member, 'member');

      await db.asUser(admin);
      // Admin may manage ordinary roles...
      await db.q("update business_memberships set role = 'viewer' where business_id = $1 and user_id = $2", [b, member]);
      // ...but cannot promote anyone (including themselves) to owner, or demote the owner.
      await db.fails("update business_memberships set role = 'owner' where business_id = $1 and user_id = $2", [b, admin], /only an owner/);
      await db.fails("update business_memberships set role = 'admin' where business_id = $1 and user_id = $2", [b, owner], /only an owner/);

      await db.asUser(owner);
      await db.q("update business_memberships set role = 'owner' where business_id = $1 and user_id = $2", [b, admin]);
      // With two owners, the original owner can step down.
      await db.q("update business_memberships set role = 'admin' where business_id = $1 and user_id = $2", [b, owner]);
    }));

  it('prevents members without members.manage from adding people', () =>
    tx(async (db) => {
      const owner = await createUser(db);
      const member = await createUser(db, 'member');
      const outsider = await createUser(db, 'outsider');
      const b = await createBusiness(db, owner);
      await addMember(db, b, member, 'member');
      await db.asUser(member);
      await db.fails(
        "insert into business_memberships (business_id, user_id, role) values ($1, $2, 'viewer')",
        [b, outsider],
        /row-level security/,
      );
      // But anyone may leave a business.
      await db.q('delete from business_memberships where business_id = $1 and user_id = $2', [b, member]);
    }));

  it('allows deleting a whole business (cascade bypasses the last-owner rule)', () =>
    tx(async (db) => {
      const owner = await createUser(db);
      const b = await createBusiness(db, owner);
      await db.asUser(owner);
      await db.q('delete from businesses where id = $1', [b]);
      await db.asAdmin();
      expect(await db.val('select count(*)::int from business_memberships where business_id = $1', [b])).toBe(0);
    }));
});

describe('users', () => {
  it('shows a user themselves and teammates, but nobody else', () =>
    tx(async (db) => {
      const a = await createUser(db, 'a');
      const teammate = await createUser(db, 'teammate');
      const stranger = await createUser(db, 'stranger');
      const b = await createBusiness(db, a);
      await addMember(db, b, teammate, 'viewer');
      await db.asUser(a);
      const ids = (await db.q('select id from users')).map((r) => r.id).sort();
      expect(ids).toEqual([a, teammate].sort());
      expect(ids).not.toContain(stranger);
    }));

  it('lets a user edit profile fields but not their email or id', () =>
    tx(async (db) => {
      const a = await createUser(db);
      const other = await createUser(db);
      await db.asUser(a);
      await db.q("update users set display_name = 'New', locale = 'fr-CA' where id = $1", [a]);
      await db.fails("update users set email = 'x@example.test' where id = $1", [a], /permission denied/);
      // Updating someone else silently affects 0 rows under RLS.
      const res = await db.client.query("update users set display_name = 'hacked' where id = $1", [other]);
      expect(res.rowCount).toBe(0);
    }));
});

describe('cross-tenant isolation', () => {
  async function twoTenants(db) {
    const alice = await createUser(db, 'alice');
    const bob = await createUser(db, 'bob');
    const ba = await createBusiness(db, alice, { name: 'Alice Resale' });
    const bb = await createBusiness(db, bob, { name: 'Bob Resale', kind: 'business' });
    const product = await createProduct(db);
    const hd = await homeDepotId(db);
    await db.asUser(alice);
    const price = await db.val(
      `insert into product_prices (business_id, product_id, retailer_id, country_code, currency_code, price_minor,
                                   price_type, source_type, submitted_by, observed_at)
       values ($1, $2, $3, 'US', 'USD', 1999, 'clearance', 'user_submitted', $4, now()) returning id`,
      [ba, product, hd, alice],
    );
    const wl = await db.val("insert into watchlists (business_id, name) values ($1, 'Tools') returning id", [ba]);
    return { alice, bob, ba, bb, product, hd, price, wl };
  }

  it("hides one business's data from another business", () =>
    tx(async (db) => {
      const t = await twoTenants(db);
      await db.asUser(t.bob);
      expect(await db.val('select count(*)::int from businesses where id = $1', [t.ba])).toBe(0);
      expect(await db.val('select count(*)::int from product_prices')).toBe(0);
      expect(await db.val('select count(*)::int from watchlists')).toBe(0);
      expect(await db.val('select count(*)::int from business_memberships where business_id = $1', [t.ba])).toBe(0);
      // Bob still sees the shared catalog.
      expect(await db.val('select count(*)::int from products where id = $1', [t.product])).toBe(1);
    }));

  it('rejects writes into another business', () =>
    tx(async (db) => {
      const t = await twoTenants(db);
      await db.asUser(t.bob);
      await db.fails("insert into watchlists (business_id, name) values ($1, 'x')", [t.ba], /row-level security/);
      await db.fails(
        `insert into product_prices (business_id, product_id, retailer_id, country_code, currency_code, price_minor,
                                     source_type, submitted_by, observed_at)
         values ($1, $2, $3, 'US', 'USD', 1, 'user_submitted', $4, now())`,
        [t.ba, t.product, t.hd, t.bob],
        /row-level security/,
      );
      const del = await db.client.query('delete from product_prices where id = $1', [t.price]);
      expect(del.rowCount).toBe(0);
    }));

  it("blocks references to another tenant's rows even when the id is known", () =>
    tx(async (db) => {
      const t = await twoTenants(db);
      await db.asUser(t.bob);
      // Composite FK (watchlist_id, business_id) prevents attaching items to Alice's list.
      await db.fails(
        'insert into watchlist_items (watchlist_id, business_id, product_id) values ($1, $2, $3)',
        [t.wl, t.bb, t.product],
        /foreign key/,
      );
      // Opportunity pointing at Alice's private price observation.
      await db.fails(
        `insert into sourcing_opportunities (business_id, product_id, source_country, source_price_id, buy_currency,
            buy_price_minor, destination_country, sale_currency, expected_sale_price_minor, sale_price_basis,
            base_currency, fx_buy_to_base, fx_sale_to_base, fx_rate_date, est_total_cost_base_minor,
            est_net_proceeds_base_minor, calc_version)
         values ($1, $2, 'US', $3, 'USD', 1999, 'US', 'USD', 4999, 'user_estimate', 'USD', 1, 1, current_date, 1999, 4000, 'test')`,
        [t.bb, t.product, t.price],
        /belongs to another business/,
      );
    }));

  it('applies role permissions inside a business', () =>
    tx(async (db) => {
      const t = await twoTenants(db);
      const viewer = await createUser(db, 'viewer');
      const member = await createUser(db, 'member');
      await addMember(db, t.ba, viewer, 'viewer');
      await addMember(db, t.ba, member, 'member');

      await db.asUser(viewer);
      expect(await db.val('select count(*)::int from product_prices')).toBe(1);   // can read sourcing
      await db.fails("insert into watchlists (business_id, name) values ($1, 'v')", [t.ba], /row-level security/);
      expect(await db.val('select count(*)::int from purchases')).toBe(0);
      expect(await db.val("select app.has_permission($1, 'purchases.read')", [t.ba])).toBe(false);

      await db.asUser(member);
      await db.q("insert into watchlists (business_id, name) values ($1, 'm')", [t.ba]);
      expect(await db.val("select app.has_permission($1, 'expenses.read')", [t.ba])).toBe(false);
      expect(await db.val("select app.has_permission($1, 'billing.read')", [t.ba])).toBe(false);
    }));

  it('revokes access immediately when a membership is suspended', () =>
    tx(async (db) => {
      const t = await twoTenants(db);
      const m = await createUser(db, 'm');
      await addMember(db, t.ba, m, 'manager');
      await db.asUser(m);
      expect(await db.val('select count(*)::int from product_prices')).toBe(1);
      await db.asAdmin();
      await db.q("update business_memberships set status = 'suspended' where business_id = $1 and user_id = $2", [t.ba, m]);
      await db.asUser(m);
      expect(await db.val('select count(*)::int from product_prices')).toBe(0);
    }));

  it('gives anonymous callers nothing tenant-owned', () =>
    tx(async (db) => {
      await twoTenants(db);
      await db.asAnon();
      await db.fails('select * from businesses', [], /permission denied/);
      await db.fails('select * from product_prices', [], /permission denied/);
    }));
});
