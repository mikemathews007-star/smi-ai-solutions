// Migration 0009: profile creation bound to the verified email, market preferences.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { addMember, createBusiness, createUser, tx } from './helpers.mjs';

describe('profile creation', () => {
  it('lets a user create their own profile only with the email in their verified token', () =>
    tx(async (db) => {
      const id = randomUUID();
      await db.asUser(id, 'Real@Example.test');
      await db.fails('insert into users (id, email) values ($1, $2)', [id, 'someone-else@example.test'], /row-level security/);
      await db.fails('insert into users (id, email) values ($1, $2)', [randomUUID(), 'real@example.test'], /row-level security/);
      await db.q('insert into users (id, email) values ($1, $2)', [id, 'real@example.test']);
      await db.q('update users set onboarding_completed_at = now() where id = $1', [id]);
      expect(await db.val('select onboarding_completed_at is not null from users where id = $1', [id])).toBe(true);
    }));

  it('rejects profile creation when the token carries no email', () =>
    tx(async (db) => {
      const id = randomUUID();
      await db.asUser(id);
      await db.fails('insert into users (id, email) values ($1, $2)', [id, 'x@example.test'], /row-level security/);
    }));
});

describe('business market preferences', () => {
  it('stores sourcing countries and supported marketplaces for the business', () =>
    tx(async (db) => {
      const u = await createUser(db);
      const b = await createBusiness(db, u);
      await db.asUser(u);
      await db.q("insert into business_sourcing_countries (business_id, country_code) values ($1, 'US'), ($1, 'CA')", [b]);
      await db.q("insert into business_marketplaces (business_id, marketplace_id, is_primary) values ($1, 'EBAY_US', true)", [b]);
      expect(await db.val('select count(*)::int from business_sourcing_countries where business_id = $1', [b])).toBe(2);
    }));

  it('refuses marketplaces that are not available yet', () =>
    tx(async (db) => {
      const u = await createUser(db);
      const b = await createBusiness(db, u);
      await db.asUser(u);
      await db.fails("insert into business_marketplaces (business_id, marketplace_id) values ($1, 'EBAY_GB')", [b], /not available yet/);
    }));

  it('requires business.update to change preferences and hides them from other tenants', () =>
    tx(async (db) => {
      const owner = await createUser(db);
      const viewer = await createUser(db);
      const stranger = await createUser(db);
      const b = await createBusiness(db, owner);
      await createBusiness(db, stranger);
      await addMember(db, b, viewer, 'viewer');
      await db.asUser(owner);
      await db.q("insert into business_sourcing_countries (business_id, country_code) values ($1, 'US')", [b]);

      await db.asUser(viewer);
      expect(await db.val('select count(*)::int from business_sourcing_countries')).toBe(1);
      await db.fails("insert into business_sourcing_countries (business_id, country_code) values ($1, 'CA')", [b], /row-level security/);

      await db.asUser(stranger);
      expect(await db.val('select count(*)::int from business_sourcing_countries')).toBe(0);
    }));
});
