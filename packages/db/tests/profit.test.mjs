// Migration 0012: saved profit calculations are tenant-private, immutable estimates.
import { describe, expect, it } from 'vitest';
import { addMember, createBusiness, createUser, tx } from './helpers.mjs';

const insert = `insert into profit_calculations (business_id, name, calc_version, result_currency, inputs, fx_snapshot, outputs,
                  revenue_minor, net_profit_minor, margin_bps, roi_bps, created_by, kind)
                values ($1, 'Test calc', 'profit-1.0.0', 'USD', '{"purchasePrice":{"amount":"50.00","currency":"USD"}}',
                        '[{"from":"GBP","to":"USD","rate":"1.2700","source":"user_supplied"}]', '{"netProfit":"27.39"}',
                        11000, 2739, 2490, 5060, $2, $3) returning id`;

describe('profit_calculations', () => {
  it('stores estimates only, privately per business, and cannot be edited', () =>
    tx(async (db) => {
      const owner = await createUser(db);
      const viewer = await createUser(db);
      const stranger = await createUser(db);
      const b = await createBusiness(db, owner);
      await createBusiness(db, stranger);
      await addMember(db, b, viewer, 'viewer');

      await db.asUser(owner);
      const id = await db.val(insert, [b, owner, 'estimate']);
      await db.fails(insert, [b, owner, 'actual'], /check constraint/);
      await db.fails('update profit_calculations set name = $2 where id = $1', [id, 'changed'], /permission denied|cannot be changed/);

      await db.asUser(viewer);
      expect(await db.val('select count(*)::int from profit_calculations')).toBe(1);
      await db.fails(insert, [b, viewer, 'estimate'], /row-level security/);

      await db.asUser(stranger);
      expect(await db.val('select count(*)::int from profit_calculations')).toBe(0);

      await db.asAdmin();
      await db.fails('update profit_calculations set name = $2 where id = $1', [id, 'changed'], /cannot be changed/);
    }));

  it('a user cannot save a calculation attributed to someone else', () =>
    tx(async (db) => {
      const owner = await createUser(db);
      const other = await createUser(db);
      const b = await createBusiness(db, owner);
      await addMember(db, b, other, 'member');
      await db.asUser(owner);
      await db.fails(insert, [b, other, 'estimate'], /row-level security/);
    }));
});
