// Migration 0017: account deletion (anonymisation) and auth-provider hooks.
import { describe, expect, it } from 'vitest';
import { addMember, createBusiness, createUser, tx } from './helpers.mjs';

const emailOf = (db, id) => db.val('select email::text from users where id = $1', [id]);

describe('delete my account', () => {
  it('deletes sole-member businesses, leaves shared ones, anonymises the person', () =>
    tx(async (db) => {
      const u = await createUser(db, 'leaver');
      const other = await createUser(db, 'other');
      const solo = await createBusiness(db, u, { name: 'Solo Shop' });
      const shared = await createBusiness(db, other, { name: 'Shared Shop' });
      await addMember(db, shared, u, 'manager');
      await db.asUser(u);
      await db.q("insert into purchases (business_id, country_code, purchased_at, currency_code, subtotal_minor, created_by) values ($1, 'US', now(), 'USD', 100, $2)", [solo, u]);
      await db.q("insert into purchases (business_id, country_code, purchased_at, currency_code, subtotal_minor, created_by) values ($1, 'US', now(), 'USD', 200, $2)", [shared, u]);
      expect(await db.q('select business_name, outcome from public.account_deletion_preview()')).toEqual([
        { business_name: 'Shared Shop', outcome: 'leave' },
        { business_name: 'Solo Shop', outcome: 'delete' },
      ]);
      const email = await emailOf(db, u);
      await db.fails('select public.delete_my_account($1)', ['wrong@example.test'], /confirmation email does not match/);
      await db.q('select public.delete_my_account($1)', [email.toUpperCase()]);

      await db.asAdmin();
      expect(await db.val('select count(*)::int from businesses where id = $1', [solo])).toBe(0);
      expect(await db.val('select count(*)::int from purchases where business_id = $1', [solo])).toBe(0);
      // The shared business keeps its records, attributed to an anonymised user.
      expect(await db.val('select count(*)::int from purchases where business_id = $1 and created_by = $2', [shared, u])).toBe(1);
      expect(await db.val('select count(*)::int from business_memberships where user_id = $1', [u])).toBe(0);
      expect(await db.one('select email::text, display_name, deleted_at is not null as gone from users where id = $1', [u])).toEqual({
        email: `deleted-${u}@deleted.invalid`, display_name: null, gone: true,
      });
    }));

  it('refuses while the person is the sole owner of a business with other members', () =>
    tx(async (db) => {
      const u = await createUser(db, 'owner');
      const b = await createBusiness(db, u);
      await addMember(db, b, await createUser(db, 'member'), 'viewer');
      await db.asUser(u);
      expect(await db.val('select outcome from public.account_deletion_preview()')).toBe('transfer_required');
      await db.fails('select public.delete_my_account($1)', [await emailOf(db, u)], /transfer ownership/);
    }));

  it('a co-owner can leave without deleting the business', () =>
    tx(async (db) => {
      const u = await createUser(db, 'coowner');
      const other = await createUser(db, 'owner2');
      const b = await createBusiness(db, other);
      await addMember(db, b, u, 'owner');
      await db.asUser(u);
      await db.q('select public.delete_my_account($1)', [await emailOf(db, u)]);
      await db.asAdmin();
      expect(await db.val('select count(*)::int from businesses where id = $1', [b])).toBe(1);
    }));
});

describe('auth provider hooks', () => {
  it('a login deleted in the auth system anonymises the user; email changes are mirrored', () =>
    tx(async (db) => {
      await db.asAdmin();
      await db.q('create schema if not exists auth');
      await db.q('create table if not exists auth.users (id uuid primary key, email text)');
      expect(await db.val('select app.install_auth_hooks()')).toBe(true);
      const u = await createUser(db, 'authuser');
      await createBusiness(db, u);
      await db.asAdmin();
      await db.q('insert into auth.users (id, email) values ($1, $2)', [u, await emailOf(db, u)]);
      await db.q("update auth.users set email = 'new-address@example.test' where id = $1", [u]);
      expect(await emailOf(db, u)).toBe('new-address@example.test');
      await db.q('delete from auth.users where id = $1', [u]);
      expect(await emailOf(db, u)).toBe(`deleted-${u}@deleted.invalid`);
      expect(await db.val('select count(*)::int from business_memberships where user_id = $1', [u])).toBe(0);
    }));

  it('self-service deletion also removes the login', () =>
    tx(async (db) => {
      await db.asAdmin();
      await db.q('create schema if not exists auth');
      await db.q('create table if not exists auth.users (id uuid primary key, email text)');
      await db.q('select app.install_auth_hooks()');
      const u = await createUser(db, 'selfdelete');
      await db.asAdmin();
      await db.q('insert into auth.users (id, email) values ($1, $2)', [u, await emailOf(db, u)]);
      await db.asUser(u);
      await db.q('select public.delete_my_account($1)', [await emailOf(db, u)]);
      await db.asAdmin();
      expect(await db.val('select count(*)::int from auth.users where id = $1', [u])).toBe(0);
    }));
});
