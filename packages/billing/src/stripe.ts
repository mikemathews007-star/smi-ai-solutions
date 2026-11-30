/**
 * Stripe Billing adapter (API version pinned by the stripe SDK, verified against
 * its types: 2026-10-28.endive). Stripe is the source of truth: our tables are
 * updated from signed webhooks, never from client input.
 *
 * Workflows:
 *  - first paid plan  → Checkout Session (mode=subscription); trial via subscription_data.trial_period_days.
 *                       During a trial no card is required (payment_method_collection=if_required) and a
 *                       trial that ends without a card cancels (trial_settings.end_behavior).
 *  - upgrade          → subscriptions.update: swap the item's price, prorate and invoice immediately.
 *  - downgrade        → subscription schedule: current price until the period ends, then the lower price.
 *  - cancel           → cancel_at_period_end=true (access continues until the period ends); resume undoes it.
 *  - payment methods, invoices → Stripe customer portal.
 */
import Stripe from 'stripe';
import type { Interval, SubscriptionStatus } from './plans';

export { Stripe };

/** The subset of the Stripe client this adapter uses (lets tests pass a fake). */
export interface StripeLike {
  checkout: { sessions: { create(params: Stripe.Checkout.SessionCreateParams): Promise<{ url: string | null; id: string }> } };
  subscriptions: {
    retrieve(id: string): Promise<Stripe.Subscription>;
    update(id: string, params: Stripe.SubscriptionUpdateParams): Promise<Stripe.Subscription>;
  };
  subscriptionSchedules: {
    create(params: Stripe.SubscriptionScheduleCreateParams): Promise<Stripe.SubscriptionSchedule>;
    update(id: string, params: Stripe.SubscriptionScheduleUpdateParams): Promise<Stripe.SubscriptionSchedule>;
    release(id: string): Promise<Stripe.SubscriptionSchedule>;
  };
  billingPortal: { sessions: { create(params: Stripe.BillingPortal.SessionCreateParams): Promise<{ url: string }> } };
  webhooks: { constructEvent(payload: string | Buffer, header: string, secret: string): Stripe.Event };
}

export function createStripeClient(secretKey: string): Stripe {
  return new Stripe(secretKey, { maxNetworkRetries: 2, timeout: 20_000, appInfo: { name: 'arbitrage-platform-billing' } });
}

export class StripeBilling {
  constructor(private readonly stripe: StripeLike) {}

  async checkout(o: {
    businessId: string;
    customerId: string | null;
    email: string;
    stripePriceId: string;
    trialDays: number;
    successUrl: string;
    cancelUrl: string;
    locale?: Stripe.Checkout.SessionCreateParams.Locale;
  }): Promise<string> {
    const trial = o.trialDays > 0;
    const session = await this.stripe.checkout.sessions.create({
      mode: 'subscription',
      line_items: [{ price: o.stripePriceId, quantity: 1 }],
      ...(o.customerId ? { customer: o.customerId } : { customer_email: o.email }),
      client_reference_id: o.businessId,
      metadata: { business_id: o.businessId },
      subscription_data: {
        metadata: { business_id: o.businessId },
        ...(trial ? { trial_period_days: o.trialDays, trial_settings: { end_behavior: { missing_payment_method: 'cancel' } } } : {}),
      },
      payment_method_collection: trial ? 'if_required' : 'always',
      success_url: o.successUrl,
      cancel_url: o.cancelUrl,
      ...(o.locale ? { locale: o.locale } : {}),
    });
    if (!session.url) throw new Error('Stripe did not return a checkout URL');
    return session.url;
  }

  async upgrade(subscriptionId: string, stripePriceId: string): Promise<void> {
    const sub = await this.stripe.subscriptions.retrieve(subscriptionId);
    const item = sub.items.data[0];
    if (!item) throw new Error('subscription has no items');
    if (sub.schedule) await this.stripe.subscriptionSchedules.release(typeof sub.schedule === 'string' ? sub.schedule : sub.schedule.id);
    await this.stripe.subscriptions.update(subscriptionId, {
      items: [{ id: item.id, price: stripePriceId }],
      proration_behavior: 'always_invoice',
      cancel_at_period_end: false,
    });
  }

  /** Keeps the current price until the period ends, then switches (Stripe subscription schedule). */
  async scheduleDowngrade(subscriptionId: string, currentStripePriceId: string, stripePriceId: string, interval: Interval): Promise<string> {
    const sub = await this.stripe.subscriptions.retrieve(subscriptionId);
    const existing = sub.schedule ? (typeof sub.schedule === 'string' ? sub.schedule : sub.schedule.id) : null;
    const schedule = existing
      ? { id: existing, current_phase: null as Stripe.SubscriptionSchedule.CurrentPhase | null }
      : await this.stripe.subscriptionSchedules.create({ from_subscription: subscriptionId });
    const item = sub.items.data[0];
    const start = schedule.current_phase?.start_date ?? item?.current_period_start;
    const end = schedule.current_phase?.end_date ?? item?.current_period_end;
    if (!start || !end) throw new Error('subscription period unknown');
    await this.stripe.subscriptionSchedules.update(schedule.id, {
      end_behavior: 'release',
      phases: [
        { items: [{ price: currentStripePriceId, quantity: 1 }], start_date: start, end_date: end },
        { items: [{ price: stripePriceId, quantity: 1 }], duration: { interval, interval_count: 1 } },
      ],
    });
    return schedule.id;
  }

  async cancelAtPeriodEnd(subscriptionId: string): Promise<void> {
    await this.stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: true });
  }

  async resume(subscriptionId: string, scheduleId: string | null): Promise<void> {
    if (scheduleId) await this.stripe.subscriptionSchedules.release(scheduleId);
    await this.stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: false });
  }

  async portal(customerId: string, returnUrl: string): Promise<string> {
    return (await this.stripe.billingPortal.sessions.create({ customer: customerId, return_url: returnUrl })).url;
  }

  verify(payload: string | Buffer, signature: string, secret: string): Stripe.Event {
    return this.stripe.webhooks.constructEvent(payload, signature, secret);
  }
}

// ---------------------------------------------------------------------------
// Mapping Stripe objects to our rows (pure)
// ---------------------------------------------------------------------------
const ts = (s: number | null | undefined) => (s ? new Date(s * 1000) : null);
const KNOWN: SubscriptionStatus[] = ['incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused'];

export interface SubscriptionRow {
  stripeSubscriptionId: string;
  stripeCustomerId: string;
  businessId: string | null;
  stripePriceId: string | null;
  status: SubscriptionStatus;
  currency: string;
  trialEndsAt: Date | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  canceledAt: Date | null;
  scheduleId: string | null;
  livemode: boolean;
}

export function mapSubscription(sub: Stripe.Subscription): SubscriptionRow {
  const item = sub.items.data[0];
  const status = (KNOWN as string[]).includes(sub.status) ? (sub.status as SubscriptionStatus) : 'incomplete';
  return {
    stripeSubscriptionId: sub.id,
    stripeCustomerId: typeof sub.customer === 'string' ? sub.customer : sub.customer.id,
    businessId: sub.metadata?.business_id ?? null,
    stripePriceId: item?.price?.id ?? null,
    status,
    currency: sub.currency.toUpperCase(),
    trialEndsAt: ts(sub.trial_end),
    // Since API version 2025-03-31 the billing period lives on the subscription item.
    currentPeriodStart: ts(item?.current_period_start),
    currentPeriodEnd: ts(item?.current_period_end),
    cancelAtPeriodEnd: sub.cancel_at_period_end || Boolean(sub.cancel_at),
    canceledAt: ts(sub.canceled_at),
    scheduleId: sub.schedule ? (typeof sub.schedule === 'string' ? sub.schedule : sub.schedule.id) : null,
    livemode: sub.livemode,
  };
}

export interface InvoiceRow {
  providerInvoiceId: string;
  stripeSubscriptionId: string | null;
  stripeCustomerId: string | null;
  number: string | null;
  status: 'draft' | 'open' | 'paid' | 'void' | 'uncollectible';
  currency: string;
  amountDueMinor: bigint;
  amountPaidMinor: bigint;
  taxMinor: bigint | null;
  periodStart: Date | null;
  periodEnd: Date | null;
  hostedInvoiceUrl: string | null;
  invoicePdfUrl: string | null;
  issuedAt: Date;
  paidAt: Date | null;
  livemode: boolean;
}

export function mapInvoice(inv: Stripe.Invoice): InvoiceRow {
  const sub = inv.parent?.subscription_details?.subscription ?? null;
  const tax = inv.total_taxes?.reduce((a, t) => a + BigInt(t.amount), 0n) ?? null;
  const lines = inv.lines?.data ?? [];
  const periodStart = lines.length ? Math.min(...lines.map((l) => l.period.start)) : inv.period_start;
  const periodEnd = lines.length ? Math.max(...lines.map((l) => l.period.end)) : inv.period_end;
  return {
    providerInvoiceId: inv.id ?? '',
    stripeSubscriptionId: sub ? (typeof sub === 'string' ? sub : sub.id) : null,
    stripeCustomerId: inv.customer ? (typeof inv.customer === 'string' ? inv.customer : inv.customer.id) : null,
    number: inv.number ?? null,
    status: (['draft', 'open', 'paid', 'void', 'uncollectible'].includes(inv.status ?? '') ? inv.status : 'open') as InvoiceRow['status'],
    currency: inv.currency.toUpperCase(),
    amountDueMinor: BigInt(inv.amount_due),
    amountPaidMinor: BigInt(inv.amount_paid),
    taxMinor: tax,
    periodStart: ts(periodStart),
    periodEnd: ts(periodEnd),
    hostedInvoiceUrl: inv.hosted_invoice_url ?? null,
    invoicePdfUrl: inv.invoice_pdf ?? null,
    issuedAt: ts(inv.status_transitions?.finalized_at ?? inv.created)!,
    paidAt: ts(inv.status_transitions?.paid_at),
    livemode: inv.livemode,
  };
}

/** Webhook events this platform handles; everything else is acknowledged and ignored. */
export const HANDLED_EVENTS = [
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.trial_will_end',
  'invoice.finalized',
  'invoice.paid',
  'invoice.payment_failed',
  'invoice.voided',
  'invoice.marked_uncollectible',
] as const;
