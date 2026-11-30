// Plans, prices and Stripe objects here are SYNTHETIC test data.
import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { addInterval, changeKind, displayState, downgradeViolations, parseEntitlements, type Plan, selectPrice, trialEligible } from '../src/plans';
import { priceSellable, resolveBillingMode } from '../src/mode';
import * as sim from '../src/simulate';
import { type StripeLike, StripeBilling, mapInvoice, mapSubscription } from '../src/stripe';

const plan = (code: string, sortOrder: number, prices: Array<[string, number]>, extra: Partial<Plan> = {}): Plan => ({
  code, name: code, description: null, sortOrder, trialDays: 14, isDefault: false,
  entitlements: parseEntitlements({ limits: { members: sortOrder, active_lots: null }, features: { advanced_reports: sortOrder > 1 } }),
  prices: prices.map(([currency, amount], i) => ({ id: `${code}-${i}`, currency, interval: 'month', amountMinor: BigInt(amount), stripePriceId: `price_${code}${i}`, approvedAt: null })),
  ...extra,
});
const free = plan('free', 0, [['USD', 0]], { trialDays: 0, isDefault: true });
const starter = plan('starter', 1, [['USD', 1900], ['EUR', 1800]]);
const pro = plan('pro', 2, [['USD', 4900]]);
const NOW = new Date('2026-11-10T12:00:00Z');

describe('entitlements', () => {
  it('missing or malformed values are closed, null means unlimited', () => {
    const e = parseEntitlements({ limits: { members: 3, active_lots: null, watchlist_items: -1, saved_calculations: '5' }, features: { advanced_reports: 'yes', community_sharing: true } });
    expect(e.limits).toEqual({ members: 3, active_lots: null, watchlist_items: 0, saved_calculations: 0, market_refreshes_per_day: 0 });
    expect(e.features).toEqual({ community_sharing: true, advanced_reports: false });
    expect(parseEntitlements(null).limits.members).toBe(0);
  });

  it('downgrades list what must be reduced first', () => {
    expect(downgradeViolations({ members: 3, active_lots: 900 }, starter.entitlements)).toEqual([{ key: 'members', used: 3, limit: 1 }]);
    expect(downgradeViolations({ members: 1 }, starter.entitlements)).toEqual([]);
  });
});

describe('prices and plan changes', () => {
  it('uses the preferred currency when priced, otherwise a stable fallback — never a conversion', () => {
    expect(selectPrice(starter, 'month', ['EUR'])).toMatchObject({ price: { currency: 'EUR', amountMinor: 1800n }, exactCurrency: true });
    expect(selectPrice(pro, 'month', ['GBP', 'EUR'])).toMatchObject({ price: { currency: 'USD' }, exactCurrency: false });
    expect(selectPrice(pro, 'year', ['USD'])).toBeNull();
  });

  it('orders plans by configured sort order; trials once on paid plans', () => {
    expect(changeKind(starter, pro)).toBe('upgrade');
    expect(changeKind(pro, starter)).toBe('downgrade');
    expect(changeKind(pro, pro)).toBe('same');
    expect(trialEligible(pro, false)).toBe(true);
    expect(trialEligible(pro, true)).toBe(false);
    expect(trialEligible(free, false)).toBe(false);
  });

  it('month arithmetic clamps to month end', () => {
    expect(addInterval(new Date('2026-01-31T00:00:00Z'), 'month').toISOString()).toBe('2026-02-28T00:00:00.000Z');
    expect(addInterval(new Date('2028-02-29T00:00:00Z'), 'year').toISOString()).toBe('2029-03-01T00:00:00.000Z');
  });

  it('display state', () => {
    const v = { planCode: 'pro', trialEndsAt: null, currentPeriodEnd: NOW, cancelAtPeriodEnd: false, pendingPlanCode: null, pendingChangeAt: null };
    expect(displayState(null)).toEqual({ kind: 'free' });
    expect(displayState({ ...v, status: 'active' })).toEqual({ kind: 'active', renewsAt: NOW });
    expect(displayState({ ...v, status: 'active', cancelAtPeriodEnd: true })).toEqual({ kind: 'canceling', endsAt: NOW });
    expect(displayState({ ...v, status: 'past_due' })).toEqual({ kind: 'past_due' });
    expect(displayState({ ...v, status: 'canceled' })).toEqual({ kind: 'inactive', status: 'canceled' });
  });
});

describe('billing mode — live billing needs explicit approval', () => {
  it('defaults to disabled and refuses unsafe combinations', () => {
    expect(resolveBillingMode({}).mode).toBe('disabled');
    expect(resolveBillingMode({ BILLING_MODE: 'simulated', NODE_ENV: 'production' })).toMatchObject({ mode: 'disabled' });
    expect(resolveBillingMode({ BILLING_MODE: 'simulated', NODE_ENV: 'development' }).mode).toBe('simulated');
    expect(resolveBillingMode({ BILLING_MODE: 'stripe_test', STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' }).mode).toBe('disabled');
    expect(resolveBillingMode({ BILLING_MODE: 'stripe_test', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' }).mode).toBe('stripe_test');
    const live = { BILLING_MODE: 'stripe_live', STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' };
    expect(resolveBillingMode(live)).toMatchObject({ mode: 'disabled', problems: ['live billing has not been approved (BILLING_LIVE_APPROVED=yes)'] });
    expect(resolveBillingMode({ ...live, BILLING_LIVE_APPROVED: 'yes' }).mode).toBe('stripe_live');
  });

  it('live mode only sells approved prices', () => {
    const p = { approvedAt: null, stripePriceId: 'price_1' };
    expect(priceSellable('disabled', p)).toBe(false);
    expect(priceSellable('stripe_test', p)).toBe(true);
    expect(priceSellable('stripe_live', p)).toBe(false);
    expect(priceSellable('stripe_live', { ...p, approvedAt: NOW })).toBe(true);
  });
});

describe('simulator', () => {
  const usd = (p: Plan) => selectPrice(p, 'month', ['USD'])!.price;

  it('trial → first renewal → upgrade with proration → scheduled downgrade → cancellation', () => {
    let { sub, invoices } = sim.start(starter, usd(starter), NOW, true);
    expect(sub).toMatchObject({ status: 'trialing', planCode: 'starter' });
    expect(invoices[0]).toMatchObject({ description: 'trial', amountMinor: 0n });
    expect(sub.trialEndsAt!.toISOString()).toBe('2026-11-24T12:00:00.000Z');

    ({ sub, invoices } = sim.advance(sub, new Date('2026-11-25T00:00:00Z')));
    expect(sub).toMatchObject({ status: 'active' });
    expect(invoices).toEqual([expect.objectContaining({ description: 'subscription_cycle', amountMinor: 1900n })]);
    expect(sub.periodEnd.toISOString()).toBe('2026-12-24T12:00:00.000Z');

    // Halfway through: pro 49.00 × ½ − starter 19.00 × ½ = 15.00
    const mid = new Date((sub.periodStart.getTime() + sub.periodEnd.getTime()) / 2);
    ({ sub, invoices } = sim.change(sub, starter, pro, usd(pro), mid));
    expect(sub.planCode).toBe('pro');
    expect(invoices[0]).toMatchObject({ description: 'subscription_update', amountMinor: 1500n });

    ({ sub, invoices } = sim.change(sub, pro, starter, usd(starter), mid));
    expect(sub).toMatchObject({ planCode: 'pro', pendingPlanCode: 'starter', pendingChangeAt: sub.periodEnd });
    expect(invoices).toEqual([]);
    ({ sub } = sim.advance(sub, new Date('2026-12-25T00:00:00Z')));
    expect(sub).toMatchObject({ planCode: 'starter', pendingPlanCode: null, amountMinor: 1900n });

    sub = sim.cancelAtPeriodEnd(sub);
    expect(sim.resume(sub).cancelAtPeriodEnd).toBe(false);
    ({ sub } = sim.advance(sub, new Date('2027-02-01T00:00:00Z')));
    expect(sub.status).toBe('canceled');
  });

  it('proration never exceeds the full price difference', () => {
    const { sub } = sim.start(starter, usd(starter), new Date('2026-12-01T00:00:00Z'), false);
    const early = sim.change(sub, starter, pro, usd(pro), new Date('2026-11-20T00:00:00Z'));
    expect(early.invoices[0]!.amountMinor).toBe(3000n);
  });

  it('refuses a change into another currency', () => {
    const { sub } = sim.start(starter, usd(starter), NOW, false);
    const eur = selectPrice(starter, 'month', ['EUR'])!.price;
    expect(() => sim.change(sub, starter, starter, eur, NOW)).toThrow(/currency/);
  });
});

describe('Stripe adapter', () => {
  function fake() {
    const calls: Array<[string, unknown]> = [];
    const sub = {
      id: 'sub_123', schedule: null, items: { data: [{ id: 'si_1', current_period_start: 1_763_000_000, current_period_end: 1_765_600_000, price: { id: 'price_starter0' } }] },
    } as unknown as Stripe.Subscription;
    const client: StripeLike = {
      checkout: { sessions: { create: async (p) => (calls.push(['checkout', p]), { url: 'https://checkout.stripe.test/s', id: 'cs_1' }) } },
      subscriptions: {
        retrieve: async () => sub,
        update: async (id, p) => (calls.push(['update', { id, ...p }]), sub),
      },
      subscriptionSchedules: {
        create: async (p) => (calls.push(['schedule.create', p]), { id: 'sub_sched_1', current_phase: { start_date: 1_763_000_000, end_date: 1_765_600_000 } } as Stripe.SubscriptionSchedule),
        update: async (id, p) => (calls.push(['schedule.update', { id, ...p }]), {} as Stripe.SubscriptionSchedule),
        release: async (id) => (calls.push(['schedule.release', id]), {} as Stripe.SubscriptionSchedule),
      },
      billingPortal: { sessions: { create: async () => ({ url: 'https://billing.stripe.test/p' }) } },
      webhooks: new Stripe('sk_test_dummy').webhooks,
    };
    return { client, calls };
  }

  it('checkout with a trial needs no card and cancels if none is added', async () => {
    const { client, calls } = fake();
    await new StripeBilling(client).checkout({ businessId: 'b1', customerId: null, email: 'a@example.test', stripePriceId: 'price_pro', trialDays: 14, successUrl: 'https://app/s', cancelUrl: 'https://app/c' });
    expect(calls[0]![1]).toMatchObject({
      mode: 'subscription', customer_email: 'a@example.test', client_reference_id: 'b1', payment_method_collection: 'if_required',
      subscription_data: { metadata: { business_id: 'b1' }, trial_period_days: 14, trial_settings: { end_behavior: { missing_payment_method: 'cancel' } } },
    });
  });

  it('upgrades prorate immediately; downgrades are scheduled for period end', async () => {
    const { client, calls } = fake();
    const b = new StripeBilling(client);
    await b.upgrade('sub_123', 'price_pro');
    expect(calls[0]).toEqual(['update', { id: 'sub_123', items: [{ id: 'si_1', price: 'price_pro' }], proration_behavior: 'always_invoice', cancel_at_period_end: false }]);
    await b.scheduleDowngrade('sub_123', 'price_pro', 'price_starter', 'month');
    expect(calls[1]).toEqual(['schedule.create', { from_subscription: 'sub_123' }]);
    expect(calls[2]![1]).toMatchObject({
      id: 'sub_sched_1', end_behavior: 'release',
      phases: [{ items: [{ price: 'price_pro' }], start_date: 1_763_000_000, end_date: 1_765_600_000 }, { items: [{ price: 'price_starter' }], duration: { interval: 'month' } }],
    });
  });

  it('verifies webhook signatures and rejects tampering', () => {
    const { client } = fake();
    const secret = 'whsec_test_secret';
    const payload = JSON.stringify({ id: 'evt_1', object: 'event', type: 'invoice.paid', data: { object: {} } });
    const header = new Stripe('sk_test_dummy').webhooks.generateTestHeaderString({ payload, secret });
    expect(new StripeBilling(client).verify(payload, header, secret).id).toBe('evt_1');
    expect(() => new StripeBilling(client).verify(payload.replace('evt_1', 'evt_2'), header, secret)).toThrow();
  });

  it('maps subscriptions (period from the item) and invoices', () => {
    const s = mapSubscription({
      id: 'sub_1', customer: 'cus_1', metadata: { business_id: 'b1' }, status: 'trialing', currency: 'eur', trial_end: 1_764_000_000,
      cancel_at_period_end: false, cancel_at: null, canceled_at: null, schedule: null, livemode: false,
      items: { data: [{ current_period_start: 1_763_000_000, current_period_end: 1_764_000_000, price: { id: 'price_x' } }] },
    } as unknown as Stripe.Subscription);
    expect(s).toMatchObject({ businessId: 'b1', status: 'trialing', currency: 'EUR', stripePriceId: 'price_x', stripeCustomerId: 'cus_1' });
    expect(s.currentPeriodEnd!.getTime()).toBe(1_764_000_000_000);
    const i = mapInvoice({
      id: 'in_1', customer: 'cus_1', number: 'A-0001', status: 'paid', currency: 'usd', amount_due: 4900, amount_paid: 4900,
      total_taxes: [{ amount: 392 }], period_start: 1, period_end: 2, hosted_invoice_url: 'https://invoice.stripe.test/i', invoice_pdf: null,
      created: 1_763_000_000, status_transitions: { finalized_at: 1_763_000_100, paid_at: 1_763_000_200 }, livemode: false,
      parent: { subscription_details: { subscription: 'sub_1' } }, lines: { data: [{ period: { start: 1_763_000_000, end: 1_765_600_000 } }] },
    } as unknown as Stripe.Invoice);
    expect(i).toMatchObject({ stripeSubscriptionId: 'sub_1', status: 'paid', currency: 'USD', amountPaidMinor: 4900n, taxMinor: 392n });
    expect(i.periodEnd!.getTime()).toBe(1_765_600_000_000);
  });
});
