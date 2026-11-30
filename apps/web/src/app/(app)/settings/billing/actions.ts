'use server';

import { allowAction } from '@/lib/rate-limit';
import { type Interval, downgradeViolations, priceSellable, selectPrice, simulate, trialEligible, changeKind } from '@platform/billing';
import { StripeBilling, createStripeClient } from '@platform/billing/stripe';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { advanceSimulated, billingMode, liveSubscription, loadEntitlements, loadPlans, runClient, saveSim, toSim, trialUsed, withBillingWriter } from '@/lib/billing';
import { can, getAppContext } from '@/lib/context';
import { withUser } from '@/lib/db';
import { getEnv } from '@/lib/env';

const back = (notice: string, extra = '') => redirect(`/settings/billing?notice=${notice}${extra}`);

async function owner(form: FormData) {
  const ctx = await getAppContext();
  if (!ctx.active || String(form.get('businessId')) !== ctx.active.businessId || !can(ctx, 'billing.manage')) back('billing-failed');
  return { ctx, active: ctx.active! };
}

function stripe() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error('STRIPE_SECRET_KEY missing');
  return new StripeBilling(createStripeClient(key));
}

/** Choose, start a trial of, upgrade to or downgrade to a plan. */
export async function choosePlan(form: FormData): Promise<void> {
  const { ctx, active } = await owner(form);
  const { mode } = billingMode();
  if (mode === 'disabled') back('billing-unavailable');
  if (!(await allowAction(ctx.user, 'billing.change'))) back('rate-limited');
  const planCode = String(form.get('plan') ?? '');
  const interval = (form.get('interval') === 'year' ? 'year' : 'month') as Interval;
  const wantsTrial = form.get('trial') === '1';
  await advanceSimulated(active.businessId);

  const ent = await withUser(ctx.user, (sql) => loadEntitlements(sql, active.businessId));
  let notice = 'billing-changed';
  let extra = '';
  let checkoutUrl: string | null = null;
  try {
    await withBillingWriter(async (c) => {
      const plans = await loadPlans(runClient(c));
      const target = plans.find((p) => p.code === planCode);
      if (!target) throw Object.assign(new Error('plan'), { notice: 'billing-failed' });
      const current = await liveSubscription(c, active.businessId);
      const currentPlan = plans.find((p) => p.code === (current?.planCode ?? plans.find((x) => x.isDefault)?.code));

      // Downgrades never delete data: usage must fit the target plan first.
      if (currentPlan && changeKind(currentPlan, target) === 'downgrade' && downgradeViolations(ent.usage, target.entitlements).length) {
        throw Object.assign(new Error('usage'), { notice: 'billing-too-much', extra: `&plan=${encodeURIComponent(target.code)}` });
      }

      // Moving to the default (free) plan = cancel at period end.
      if (target.isDefault) {
        if (!current) return;
        if (current.provider === 'simulated') {
          await saveSim(c, active.businessId, simulate.cancelAtPeriodEnd(await toSim(c, current)), [], current.id);
        } else {
          await stripe().cancelAtPeriodEnd(current.stripeSubscriptionId!);
        }
        notice = 'billing-canceled';
        return;
      }

      const preferred = current?.currency ? [current.currency] : [active.baseCurrency];
      const sel = selectPrice(target, interval, preferred);
      if (!sel || !priceSellable(mode, sel.price)) throw Object.assign(new Error('price'), { notice: 'billing-not-sellable' });
      if (current?.currency && sel.price.currency !== current.currency) throw Object.assign(new Error('currency'), { notice: 'billing-failed' });

      if (!current) {
        const trial = wantsTrial && trialEligible(target, await trialUsed(c, active.businessId));
        if (mode === 'simulated') {
          const { sub, invoices } = simulate.start(target, sel.price, new Date(), trial);
          await saveSim(c, active.businessId, sub, invoices, null);
          notice = trial ? 'billing-trial' : 'billing-changed';
        } else {
          const { rows } = await c.query<{ customer: string | null }>('select stripe_customer_id as customer from billing_accounts where business_id = $1', [active.businessId]);
          const env = getEnv();
          checkoutUrl = await stripe().checkout({
            businessId: active.businessId,
            customerId: rows[0]?.customer ?? null,
            email: ctx.user.email,
            stripePriceId: sel.price.stripePriceId!,
            trialDays: trial ? target.trialDays : 0,
            successUrl: `${env.APP_URL}/settings/billing?notice=billing-checkout-done`,
            cancelUrl: `${env.APP_URL}/settings/billing?notice=billing-checkout-canceled`,
            locale: 'auto',
          });
        }
        return;
      }

      const kind = changeKind(currentPlan!, target);
      if (current.provider === 'simulated') {
        const { sub, invoices } = simulate.change(await toSim(c, current), currentPlan!, target, sel.price, new Date());
        await saveSim(c, active.businessId, sub, invoices, current.id);
        notice = sub.pendingPlanCode ? 'billing-scheduled' : 'billing-changed';
        return;
      }
      const s = stripe();
      if (kind === 'upgrade' || current.status === 'trialing') {
        await s.upgrade(current.stripeSubscriptionId!, sel.price.stripePriceId!);
      } else {
        const { rows } = await c.query<{ price: string }>('select stripe_price_id as price from plan_prices where id = $1', [current.planPriceId]);
        const scheduleId = await s.scheduleDowngrade(current.stripeSubscriptionId!, rows[0]!.price, sel.price.stripePriceId!, sel.price.interval);
        // Shown until the schedule's webhook confirms the switch.
        await c.query(
          `update subscriptions set pending_plan_code = $2, pending_plan_price_id = $3, pending_change_at = current_period_end, stripe_schedule_id = $4 where id = $1`,
          [current.id, target.code, sel.price.id, scheduleId],
        );
        notice = 'billing-scheduled';
      }
    });
  } catch (err) {
    const e = err as { notice?: string; extra?: string };
    if (!e.notice) console.error('choose plan failed', err);
    notice = e.notice ?? 'billing-failed';
    extra = e.extra ?? '';
  }
  revalidatePath('/', 'layout');
  if (checkoutUrl) redirect(checkoutUrl);
  back(notice, extra);
}

export async function cancelOrResume(form: FormData): Promise<void> {
  const { active } = await owner(form);
  const resume = form.get('resume') === '1';
  if (billingMode().mode === 'disabled') back('billing-unavailable');
  let notice = resume ? 'billing-resumed' : 'billing-canceled';
  try {
    await withBillingWriter(async (c) => {
      const current = await liveSubscription(c, active.businessId);
      if (!current) throw new Error('no subscription');
      if (current.provider === 'simulated') {
        const sim = await toSim(c, current);
        await saveSim(c, active.businessId, resume ? simulate.resume(sim) : simulate.cancelAtPeriodEnd(sim), [], current.id);
      } else if (resume) {
        await stripe().resume(current.stripeSubscriptionId!, current.stripeScheduleId);
        await c.query('update subscriptions set pending_plan_code = null, pending_plan_price_id = null, pending_change_at = null, stripe_schedule_id = null where id = $1', [current.id]);
      } else {
        await stripe().cancelAtPeriodEnd(current.stripeSubscriptionId!);
      }
    });
  } catch (err) {
    console.error('cancel/resume failed', err);
    notice = 'billing-failed';
  }
  revalidatePath('/', 'layout');
  back(notice);
}

export async function openPortal(form: FormData): Promise<void> {
  const { active } = await owner(form);
  const mode = billingMode().mode;
  if (mode !== 'stripe_test' && mode !== 'stripe_live') back('billing-unavailable');
  const customer = await withBillingWriter(async (c) =>
    (await c.query<{ id: string | null }>('select stripe_customer_id as id from billing_accounts where business_id = $1', [active.businessId])).rows[0]?.id ?? null,
  );
  if (!customer) back('billing-failed');
  redirect(await stripe().portal(customer!, `${getEnv().APP_URL}/settings/billing`));
}

/** Development only: jump the simulated subscription to the end of its period. */
export async function simulateAdvance(form: FormData): Promise<void> {
  const { active } = await owner(form);
  if (billingMode().mode !== 'simulated') back('billing-unavailable');
  const end = await withBillingWriter(async (c) => (await liveSubscription(c, active.businessId))?.currentPeriodEnd ?? null);
  if (end) await advanceSimulated(active.businessId, new Date(end.getTime() + 1000));
  revalidatePath('/', 'layout');
  back('billing-advanced');
}
