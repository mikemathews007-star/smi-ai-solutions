// Migration 0015: entitlements, limit enforcement, billing_writer, invoices RLS.
// Plans here are synthetic test data, not the product catalogue.
import { describe, expect, it } from 'vitest';
import { addMember, createBusiness, createProduct, createUser, tx } from './helpers.mjs';

async function plans(db) {
  await db.asAdmin();
  await db.q('update plans set is_default = false');
  await db.q(
    `insert into plans (code, name, entitlements, is_default, trial_days, sort_order) values
       ('t_free', 'T Free', '{"limits":{"members":1,"watchlist_items":1},"features":{"community_sharing":false}}', true, 0, 1),
       ('t_pro',  'T Pro',  '{"limits":{"members":3,"watchlist_items":null},"features":{"community_sharing":true}}', false, 14, 2)`,
  );
}

async function subscribe(db, b, plan, status) {
  await db.asAdmin();
  await db.q('set local role billing_writer');
  const id = await db.val(
    `insert into subscriptions (business_id, plan_code, status, provider, currency_code, current_period_start, current_period_end)
     values ($1, $2, $3, 'simulated', 'USD', now(), now() + interval '1 month') returning id`,
    [b, plan, status],
  );
  await db.asAdmin();
  return id;
}

const INVITE = `insert into business_invitations (business_id, email, role, token_hash, invited_by, expires_at)
     values ($1, $2, 'viewer', sha256(gen_random_uuid()::text::bytea), $3, now() + interval '7 days')`;
const invite = (db, b, u, email) => db.q(INVITE, [b, email, u]);

describe('entitlements', () => {
  it('nothing is limited while no plans are configured', () =>
    tx(async (db) => {
      await db.asAdmin();
      await db.q('update plans set is_active = false, is_default = false');
      const u = await createUser(db);
      const b = await createBusiness(db, u);
      await db.asUser(u);
      expect(await db.val("select app.plan_limit($1, 'members')", [b])).toBeNull();
      expect(await db.val("select app.has_feature($1, 'community_sharing')", [b])).toBe(true);
    }));

  it('the default plan applies without a subscription; paid access follows the subscription status', () =>
    tx(async (db) => {
      await plans(db);
      const u = await createUser(db);
      const b = await createBusiness(db, u);
      await db.asUser(u);
      expect(await db.one("select plan_code, entitlements -> 'limits' ->> 'members' as members from public.business_entitlements($1)", [b])).toEqual({ plan_code: 't_free', members: '1' });
      expect(await db.val("select app.plan_limit($1, 'unknown_key')", [b])).toBe('0');

      const s = await subscribe(db, b, 't_pro', 'trialing');
      await db.asUser(u);
      expect(await db.val('select app.effective_plan($1)', [b])).toBe('t_pro');
      expect(await db.val("select app.plan_limit($1, 'watchlist_items')", [b])).toBeNull();
      for (const [status, plan] of [['past_due', 't_pro'], ['unpaid', 't_free'], ['canceled', 't_free'], ['active', 't_pro']]) {
        await db.asAdmin();
        await db.q('update subscriptions set status = $2 where id = $1', [s, status]);
        await db.asUser(u);
        expect(await db.val('select app.effective_plan($1)', [b]), status).toBe(plan);
      }
    }));
});

describe('limit enforcement', () => {
  it('blocks invitations and members beyond the plan, counting open invitations', () =>
    tx(async (db) => {
      await plans(db);
      const u = await createUser(db);
      const b = await createBusiness(db, u);
      await db.asUser(u);
      await db.fails(INVITE, [b, 'a@example.test', u], /plan limit reached: members/);
      await subscribe(db, b, 't_pro', 'active');
      await db.asUser(u);
      await invite(db, b, u, 'a@example.test');
      await invite(db, b, u, 'b@example.test');
      // owner + 2 open invitations = 3 = limit
      await db.fails(INVITE, [b, 'c@example.test', u], /plan limit reached: members/);
      expect(await db.val('select public.business_usage($1) ->> \'members\'', [b])).toBe('3');
    }));

  it('limits watchlist items and gates community sharing', () =>
    tx(async (db) => {
      await plans(db);
      const u = await createUser(db);
      const b = await createBusiness(db, u);
      const p1 = await createProduct(db);
      const p2 = await createProduct(db, '4006381333931');
      await db.asUser(u);
      const wl = await db.val("insert into watchlists (business_id, name, created_by) values ($1, 'W', $2) returning id", [b, u]);
      const ADD = 'insert into watchlist_items (watchlist_id, business_id, product_id, created_by) values ($1, $2, $3, $4)';
      await db.q(ADD, [wl, b, p1, u]);
      const err = await db.fails(ADD, [wl, b, p2, u], /plan limit reached: watchlist_items/);
      // The SQLSTATE lets the app show an upgrade message.
      expect(err.code).toBe('PLN01');

      const hd = await db.val("select id from retailers where slug = 'the-home-depot'");
      const obs = await db.val(
        `insert into product_prices (business_id, product_id, retailer_id, country_code, currency_code, price_minor, source_type, submitted_by, observed_at)
         values ($1, $2, $3, 'US', 'USD', 500, 'user_submitted', $4, now()) returning id`,
        [b, p1, hd, u],
      );
      await db.fails(
        "insert into discoveries (business_id, submitted_by, price_observation_id, visibility) values ($1, $2, $3, 'community')",
        [b, u, obs],
        /feature not in plan: community_sharing/,
      );
      await db.q("insert into discoveries (business_id, submitted_by, price_observation_id, visibility) values ($1, $2, $3, 'business')", [b, u, obs]);
    }));
});

describe('billing data access', () => {
  it('billing_writer writes billing tables only; members without billing.read see nothing', () =>
    tx(async (db) => {
      await plans(db);
      const u = await createUser(db);
      const b = await createBusiness(db, u);
      const s = await subscribe(db, b, 't_pro', 'active');
      const member = await createUser(db, 'member');
      await addMember(db, b, member, 'member');
      await db.asAdmin();
      await db.q('set local role billing_writer');
      await db.q(
        `insert into billing_invoices (business_id, subscription_id, provider, provider_invoice_id, status, currency_code, amount_due_minor, amount_paid_minor, issued_at)
         values ($1, $2, 'simulated', 'sim_inv_1', 'paid', 'USD', 4900, 4900, now())`,
        [b, s],
      );
      await db.fails('select count(*) from inventory_items', [], /permission denied/);
      await db.fails('select count(*) from business_memberships', [], /permission denied/);

      await db.asUser(u);
      expect(await db.val('select count(*)::int from billing_invoices')).toBe(1);
      await db.fails("update subscriptions set status = 'active'", [], /permission denied/);
      await db.asUser(member);
      expect(await db.val('select count(*)::int from billing_invoices')).toBe(0);
      expect(await db.val('select count(*)::int from subscriptions')).toBe(0);
      // Members can still read their effective plan and usage.
      expect(await db.val('select plan_code from public.business_entitlements($1)', [b])).toBe('t_pro');
      const stranger = await createUser(db, 'stranger');
      await db.asUser(stranger);
      await db.fails('select public.business_usage($1)', [b], /permission denied/);
    }));

  it('enables the five UI locales', () =>
    tx(async (db) => {
      await db.asAdmin();
      expect((await db.q("select tag from locales where is_ui_supported order by tag")).map((r) => r.tag)).toEqual(['de-DE', 'en-AU', 'en-CA', 'en-GB', 'en-US']);
    }));
});
