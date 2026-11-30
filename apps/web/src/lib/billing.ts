import 'server-only';
import {
  type BillingMode,
  type Entitlements,
  type Plan,
  type SimInvoice,
  type SimSubscription,
  type SubscriptionStatus,
  type Usage,
  parseEntitlements,
  resolveBillingMode,
  simulate,
} from '@platform/billing';
import type pg from 'pg';
import { type Sql, withServerClient } from '@/lib/db';

export function billingMode(): { mode: BillingMode; problems: string[] } {
  return resolveBillingMode(process.env);
}

/** Active plans and prices, ordered by the catalogue's sort order. */
export type Run = (text: string) => Promise<unknown[]>;
export const runSql = (sql: Sql): Run => (t) => sql.query(t);
export const runClient = (c: pg.PoolClient): Run => async (t) => (await c.query(t)).rows;

export async function loadPlans(run: Run): Promise<Plan[]> {
  const q = async <T,>(text: string) => (await run(text)) as T[];
  const plans = await q<{ code: string; name: string; description: string | null; sortOrder: number; trialDays: number; isDefault: boolean; entitlements: unknown }>(
    `select code, name, description, sort_order as "sortOrder", trial_days as "trialDays", is_default as "isDefault", entitlements
     from plans where is_active order by sort_order, code`,
  );
  const prices = await q<{ id: string; plan: string; currency: string; interval: 'month' | 'year'; amount: string; stripePriceId: string | null; approvedAt: Date | null }>(
    `select id, plan_code as plan, currency_code as currency, billing_interval as interval, unit_amount_minor::text as amount,
            stripe_price_id as "stripePriceId", approved_at as "approvedAt"
     from plan_prices where is_active order by currency_code`,
  );
  return plans.map((p) => ({
    ...p,
    entitlements: parseEntitlements(p.entitlements),
    prices: prices.filter((x) => x.plan === p.code).map((x) => ({ id: x.id, currency: x.currency, interval: x.interval, amountMinor: BigInt(x.amount), stripePriceId: x.stripePriceId, approvedAt: x.approvedAt })),
  }));
}

export interface BusinessEntitlements {
  planCode: string | null;
  entitlements: Entitlements;
  /** No plans configured at all: nothing is limited (mirrors the database). */
  unconfigured: boolean;
  usage: Usage;
}

export async function loadEntitlements(sql: Sql, businessId: string): Promise<BusinessEntitlements> {
  const row = await sql.one<{ planCode: string | null; entitlements: unknown }>(
    'select plan_code as "planCode", entitlements from public.business_entitlements($1)',
    [businessId],
  );
  const usage = (await sql.one<{ u: Usage }>('select public.business_usage($1) as u', [businessId]))?.u ?? {};
  const unconfigured = !row?.planCode;
  const ent = parseEntitlements(row?.entitlements);
  if (unconfigured) {
    for (const k of Object.keys(ent.limits) as Array<keyof Entitlements['limits']>) ent.limits[k] = null;
    for (const k of Object.keys(ent.features) as Array<keyof Entitlements['features']>) ent.features[k] = true;
  }
  return { planCode: row?.planCode ?? null, entitlements: ent, unconfigured, usage };
}

/** Runs fn as billing_writer (billing tables only; no tenant data). */
export async function withBillingWriter<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  return withServerClient(async (c) => {
    await c.query('begin');
    try {
      await c.query('set local role billing_writer');
      const out = await fn(c);
      await c.query('commit');
      return out;
    } catch (err) {
      await c.query('rollback').catch(() => {});
      throw err;
    }
  });
}

export interface SubscriptionRecord {
  id: string;
  provider: 'stripe' | 'simulated';
  planCode: string;
  planPriceId: string | null;
  status: SubscriptionStatus;
  currency: string | null;
  trialEndsAt: Date | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  canceledAt: Date | null;
  pendingPlanCode: string | null;
  pendingPlanPriceId: string | null;
  pendingChangeAt: Date | null;
  stripeSubscriptionId: string | null;
  stripeScheduleId: string | null;
}

const SUB_COLS = `id, provider, plan_code as "planCode", plan_price_id as "planPriceId", status, currency_code as currency,
  trial_ends_at as "trialEndsAt", current_period_start as "currentPeriodStart", current_period_end as "currentPeriodEnd",
  cancel_at_period_end as "cancelAtPeriodEnd", canceled_at as "canceledAt", pending_plan_code as "pendingPlanCode",
  pending_plan_price_id as "pendingPlanPriceId", pending_change_at as "pendingChangeAt",
  stripe_subscription_id as "stripeSubscriptionId", stripe_schedule_id as "stripeScheduleId"`;

export async function liveSubscription(c: pg.PoolClient, businessId: string): Promise<SubscriptionRecord | null> {
  const { rows } = await c.query<SubscriptionRecord>(
    `select ${SUB_COLS} from subscriptions
     where business_id = $1 and status in ('incomplete', 'trialing', 'active', 'past_due', 'unpaid', 'paused')
     order by created_at desc limit 1`,
    [businessId],
  );
  return rows[0] ?? null;
}

export async function trialUsed(c: pg.PoolClient, businessId: string): Promise<boolean> {
  const { rows } = await c.query('select 1 from subscriptions where business_id = $1 and trial_ends_at is not null limit 1', [businessId]);
  return rows.length > 0;
}

// ---------------------------------------------------------------------------
// Simulated provider persistence
// ---------------------------------------------------------------------------
async function priceInfo(c: pg.PoolClient, id: string) {
  const { rows } = await c.query<{ interval: 'month' | 'year'; amount: string; currency: string }>(
    'select billing_interval as interval, unit_amount_minor::text as amount, currency_code as currency from plan_prices where id = $1',
    [id],
  );
  if (!rows[0]) throw new Error('price not found');
  return rows[0];
}

export async function toSim(c: pg.PoolClient, r: SubscriptionRecord): Promise<SimSubscription> {
  const p = await priceInfo(c, r.planPriceId!);
  const pending = r.pendingPlanPriceId ? await priceInfo(c, r.pendingPlanPriceId) : null;
  return {
    planCode: r.planCode, priceId: r.planPriceId!, status: r.status === 'trialing' ? 'trialing' : r.status === 'canceled' ? 'canceled' : 'active',
    currency: p.currency, interval: p.interval, amountMinor: BigInt(p.amount), trialEndsAt: r.trialEndsAt,
    periodStart: r.currentPeriodStart!, periodEnd: r.currentPeriodEnd!, cancelAtPeriodEnd: r.cancelAtPeriodEnd, canceledAt: r.canceledAt,
    pendingPlanCode: r.pendingPlanCode, pendingPriceId: r.pendingPlanPriceId, pendingAmountMinor: pending ? BigInt(pending.amount) : null,
    pendingChangeAt: r.pendingChangeAt,
  };
}

export async function saveSim(c: pg.PoolClient, businessId: string, sub: SimSubscription, invoices: SimInvoice[], existingId: string | null): Promise<string> {
  const vals = [
    businessId, sub.planCode, sub.priceId, sub.status, sub.currency, sub.trialEndsAt, sub.periodStart, sub.periodEnd,
    sub.cancelAtPeriodEnd, sub.canceledAt, sub.pendingPlanCode, sub.pendingPriceId, sub.pendingChangeAt,
  ];
  let id = existingId;
  if (id) {
    await c.query(
      `update subscriptions set plan_code = $2, plan_price_id = $3, status = $4, currency_code = $5, trial_ends_at = $6,
         current_period_start = $7, current_period_end = $8, cancel_at_period_end = $9, canceled_at = $10,
         pending_plan_code = $11, pending_plan_price_id = $12, pending_change_at = $13
       where id = $14 and business_id = $1 and provider = 'simulated'`,
      [...vals, id],
    );
  } else {
    id = (await c.query<{ id: string }>(
      `insert into subscriptions (business_id, plan_code, plan_price_id, status, currency_code, trial_ends_at, current_period_start,
         current_period_end, cancel_at_period_end, canceled_at, pending_plan_code, pending_plan_price_id, pending_change_at, provider)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'simulated') returning id`,
      vals,
    )).rows[0]!.id;
  }
  for (const inv of invoices) {
    const n = (await c.query<{ n: number }>("select count(*)::int + 1 as n from billing_invoices where business_id = $1 and provider = 'simulated'", [businessId])).rows[0]!.n;
    await c.query(
      `insert into billing_invoices (business_id, subscription_id, provider, provider_invoice_id, number, status, currency_code,
         amount_due_minor, amount_paid_minor, period_start, period_end, description, issued_at, paid_at)
       values ($1, $2, 'simulated', $3, $4, 'paid', $5, $6, $6, $7, $8, $9, $10, $10)`,
      [businessId, id, `sim_${id}_${n}`, `SIM-${String(n).padStart(4, '0')}`, inv.currency, inv.amountMinor.toString(), inv.periodStart, inv.periodEnd, `${inv.description}:${inv.planCode}`, inv.issuedAt],
    );
  }
  return id;
}

/** Brings a simulated subscription up to date (renewals, trial end, scheduled changes). */
export async function advanceSimulated(businessId: string, now = new Date()): Promise<void> {
  if (billingMode().mode !== 'simulated') return;
  await withBillingWriter(async (c) => {
    const r = await liveSubscription(c, businessId);
    if (!r || r.provider !== 'simulated' || !r.currentPeriodEnd || r.currentPeriodEnd > now) return;
    const { sub, invoices } = simulate.advance(await toSim(c, r), now);
    await saveSim(c, businessId, sub, invoices, r.id);
  });
}

/** Daily market-data lookups: the platform's eBay quota share, further limited by the plan. */
export async function marketLookupCap(sql: Sql, businessId: string, platformCap: number): Promise<number> {
  const row = await sql.one<{ l: string | null }>("select app.plan_limit($1, 'market_refreshes_per_day')::text as l", [businessId]);
  return row?.l === null || row?.l === undefined ? platformCap : Math.min(platformCap, Number(row.l));
}
