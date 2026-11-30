/**
 * Development billing simulator: the same plan-change rules as the Stripe flow,
 * computed locally so the product can be built and tested with no payment
 * provider. Every record it produces is labelled provider='simulated'.
 * No money moves. Refused in production (see mode.ts).
 */
import { type Interval, type Plan, type Price, addInterval, changeKind } from './plans';

export interface SimSubscription {
  planCode: string;
  priceId: string;
  status: 'trialing' | 'active' | 'canceled';
  currency: string;
  interval: Interval;
  amountMinor: bigint;
  trialEndsAt: Date | null;
  periodStart: Date;
  periodEnd: Date;
  cancelAtPeriodEnd: boolean;
  canceledAt: Date | null;
  pendingPlanCode: string | null;
  pendingPriceId: string | null;
  pendingAmountMinor: bigint | null;
  pendingChangeAt: Date | null;
}

export interface SimInvoice {
  description: 'subscription_create' | 'subscription_cycle' | 'subscription_update' | 'trial';
  planCode: string;
  currency: string;
  amountMinor: bigint;
  periodStart: Date;
  periodEnd: Date;
  issuedAt: Date;
}

export class SimError extends Error {
  constructor(readonly code: 'currency_mismatch' | 'same_plan' | 'not_active' | 'trial_used', message: string) {
    super(message);
  }
}

const DAY = 86_400_000;

export function start(plan: Plan, price: Price, now: Date, withTrial: boolean): { sub: SimSubscription; invoices: SimInvoice[] } {
  if (withTrial && plan.trialDays > 0) {
    const end = new Date(now.getTime() + plan.trialDays * DAY);
    return {
      sub: base(plan, price, 'trialing', now, end, end),
      invoices: [{ description: 'trial', planCode: plan.code, currency: price.currency, amountMinor: 0n, periodStart: now, periodEnd: end, issuedAt: now }],
    };
  }
  const end = addInterval(now, price.interval);
  return {
    sub: base(plan, price, 'active', now, end, null),
    invoices: [{ description: 'subscription_create', planCode: plan.code, currency: price.currency, amountMinor: price.amountMinor, periodStart: now, periodEnd: end, issuedAt: now }],
  };
}

function base(plan: Plan, price: Price, status: SimSubscription['status'], from: Date, to: Date, trialEnd: Date | null): SimSubscription {
  return {
    planCode: plan.code, priceId: price.id, status, currency: price.currency, interval: price.interval, amountMinor: price.amountMinor,
    trialEndsAt: trialEnd, periodStart: from, periodEnd: to, cancelAtPeriodEnd: false, canceledAt: null,
    pendingPlanCode: null, pendingPriceId: null, pendingAmountMinor: null, pendingChangeAt: null,
  };
}

/**
 * Upgrades apply now with proration (charge for the new plan's remaining time,
 * minus credit for the unused time of the old plan). Downgrades are scheduled
 * for the end of the period. During a trial, a change simply switches the plan.
 */
export function change(sub: SimSubscription, current: Plan, target: Plan, price: Price, now: Date): { sub: SimSubscription; invoices: SimInvoice[] } {
  if (sub.status === 'canceled') throw new SimError('not_active', 'subscription is not active');
  const kind = changeKind(current, target);
  if (kind === 'same' && price.id === sub.priceId) throw new SimError('same_plan', 'already on this plan');
  if (price.currency !== sub.currency) throw new SimError('currency_mismatch', 'a plan change must keep the subscription currency');
  const cleared = { ...sub, cancelAtPeriodEnd: false, pendingPlanCode: null, pendingPriceId: null, pendingAmountMinor: null, pendingChangeAt: null };

  if (sub.status === 'trialing') {
    return { sub: { ...cleared, planCode: target.code, priceId: price.id, amountMinor: price.amountMinor, interval: price.interval }, invoices: [] };
  }
  if (kind === 'downgrade') {
    return {
      sub: { ...cleared, pendingPlanCode: target.code, pendingPriceId: price.id, pendingAmountMinor: price.amountMinor, pendingChangeAt: sub.periodEnd },
      invoices: [],
    };
  }
  const total = sub.periodEnd.getTime() - sub.periodStart.getTime();
  // Never more than the whole period (e.g. a change before the period has started).
  const remaining = Math.min(total, Math.max(0, sub.periodEnd.getTime() - now.getTime()));
  const share = (amount: bigint) => (amount * BigInt(remaining) * 2n + BigInt(total)) / (2n * BigInt(total));
  const due = share(price.amountMinor) - share(sub.amountMinor);
  return {
    sub: { ...cleared, planCode: target.code, priceId: price.id, amountMinor: price.amountMinor, interval: price.interval },
    invoices: [{ description: 'subscription_update', planCode: target.code, currency: price.currency, amountMinor: due > 0n ? due : 0n, periodStart: now, periodEnd: sub.periodEnd, issuedAt: now }],
  };
}

export function cancelAtPeriodEnd(sub: SimSubscription): SimSubscription {
  if (sub.status === 'canceled') throw new SimError('not_active', 'subscription is not active');
  return { ...sub, cancelAtPeriodEnd: true, pendingPlanCode: null, pendingPriceId: null, pendingAmountMinor: null, pendingChangeAt: null };
}

export function resume(sub: SimSubscription): SimSubscription {
  if (sub.status === 'canceled') throw new SimError('not_active', 'subscription is not active');
  return { ...sub, cancelAtPeriodEnd: false, pendingPlanCode: null, pendingPriceId: null, pendingAmountMinor: null, pendingChangeAt: null };
}

/** Moves the simulated subscription forward to `now`: trial end, renewals, scheduled downgrades, cancellation. */
export function advance(sub: SimSubscription, now: Date): { sub: SimSubscription; invoices: SimInvoice[] } {
  let s = { ...sub };
  const invoices: SimInvoice[] = [];
  for (let guard = 0; guard < 120 && s.status !== 'canceled' && now >= s.periodEnd; guard++) {
    const at = s.periodEnd;
    if (s.cancelAtPeriodEnd) {
      s = { ...s, status: 'canceled', canceledAt: at, cancelAtPeriodEnd: false };
      break;
    }
    if (s.pendingPlanCode && s.pendingPriceId && s.pendingAmountMinor !== null) {
      s = { ...s, planCode: s.pendingPlanCode, priceId: s.pendingPriceId, amountMinor: s.pendingAmountMinor, pendingPlanCode: null, pendingPriceId: null, pendingAmountMinor: null, pendingChangeAt: null };
    }
    const end = addInterval(at, s.interval);
    invoices.push({ description: 'subscription_cycle', planCode: s.planCode, currency: s.currency, amountMinor: s.amountMinor, periodStart: at, periodEnd: end, issuedAt: at });
    s = { ...s, status: 'active', trialEndsAt: s.status === 'trialing' ? s.trialEndsAt : s.trialEndsAt, periodStart: at, periodEnd: end };
  }
  return { sub: s, invoices };
}
