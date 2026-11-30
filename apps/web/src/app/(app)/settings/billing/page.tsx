import { FEATURE_KEYS, LIMIT_KEYS, type Plan, changeKind, displayState, downgradeViolations, priceSellable, selectPrice, trialEligible } from '@platform/billing';
import type { Metadata } from 'next';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { CheckIcon, XIcon } from '@/components/ui/icons';
import { advanceSimulated, billingMode, liveSubscription, loadEntitlements, loadPlans, runSql, trialUsed, withBillingWriter } from '@/lib/billing';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { formatDateTime, formatMoney } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';
import { resolveNotice } from '@/lib/notices';
import { cancelOrResume, choosePlan, openPortal, simulateAdvance } from './actions';

export const metadata: Metadata = { title: 'Plan and billing' };

export default async function BillingPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const k = m.billing;
  const sp = await searchParams;
  const notice = resolveNotice(sp.notice, m);
  const biz = ctx.active;
  const { mode } = billingMode();
  const canRead = can(ctx, 'billing.read');
  const canManage = can(ctx, 'billing.manage');
  await advanceSimulated(biz.businessId);

  const data = await withUser(ctx.user, async (sql) => {
    const plans = await loadPlans(runSql(sql));
    const ent = await loadEntitlements(sql, biz.businessId);
    const minors = Object.fromEntries((await sql.query<{ code: string; minor: number }>('select code, minor_unit as minor from currencies')).map((x) => [x.code, x.minor]));
    const invoices = canRead
      ? await sql.query<{ id: string; provider: string; number: string | null; status: keyof typeof k.invoiceStatus; currency: string; due: string; paid: string; start: Date | null; end: Date | null; issued: Date; url: string | null }>(
          `select id, provider, number, status, currency_code as currency, amount_due_minor::text as due, amount_paid_minor::text as paid,
                  period_start as start, period_end as end, issued_at as issued, coalesce(hosted_invoice_url, invoice_pdf_url) as url
           from billing_invoices where business_id = $1 order by issued_at desc, created_at desc limit 50`,
          [biz.businessId],
        )
      : [];
    return { plans, ent, minors, invoices };
  });
  const { sub, usedTrial, hasCustomer } = await withBillingWriter(async (c) => ({
    sub: await liveSubscription(c, biz.businessId),
    usedTrial: await trialUsed(c, biz.businessId),
    hasCustomer: Boolean((await c.query('select 1 from billing_accounts where business_id = $1 and stripe_customer_id is not null', [biz.businessId])).rowCount),
  }));

  const { plans, ent, minors, invoices } = data;
  const when = (d: Date | null) => (d ? formatDateTime(d, ctx.locale, biz.timezone) : '—');
  const money = (minor: bigint | string, cur: string) => formatMoney(minor, cur, minors[cur] ?? 2, ctx.locale);
  const defaultPlan = plans.find((p) => p.isDefault);
  const currentPlan = plans.find((p) => p.code === (ent.planCode ?? defaultPlan?.code));
  const state = displayState(sub ? { ...sub, planCode: sub.planCode } : null);
  const preferred = sub?.currency ? [sub.currency] : [biz.baseCurrency];
  const planName = (code: string | null) => plans.find((p) => p.code === code)?.name ?? code ?? '';
  const stateText =
    state.kind === 'free' ? k.states.free
    : state.kind === 'trialing' ? format(k.states.trialing, { date: when(state.endsAt) })
    : state.kind === 'active' ? format(k.states.active, { date: when(state.renewsAt) })
    : state.kind === 'canceling' ? format(k.states.canceling, { date: when(state.endsAt), free: defaultPlan?.name ?? '' })
    : state.kind === 'past_due' ? k.states.past_due
    : format(k.states.inactive, { status: state.status });
  const tooMuchPlan = sp.notice === 'billing-too-much' ? plans.find((p) => p.code === sp.plan) : undefined;
  const violations = tooMuchPlan ? downgradeViolations(ent.usage, tooMuchPlan.entitlements) : [];
  const banner = { disabled: k.modeDisabled, simulated: k.modeSimulated, stripe_test: k.modeTest, stripe_live: k.modeLive }[mode];
  const hidden = <input type="hidden" name="businessId" value={biz.businessId} />;

  const action = (p: Plan) => {
    const sel = selectPrice(p, 'month', preferred);
    if (currentPlan?.code === p.code) return <Badge tone="primary">{k.current}</Badge>;
    if (!canManage) return null;
    const sellable = p.isDefault || (sel && priceSellable(mode, sel.price));
    const kind = currentPlan ? changeKind(currentPlan, p) : 'upgrade';
    const trial = !sub && trialEligible(p, usedTrial);
    const label = trial ? format(k.startTrial, { days: p.trialDays }) : kind === 'upgrade' ? (sub ? format(k.upgrade, { plan: p.name }) : format(k.choose, { plan: p.name })) : format(k.downgrade, { plan: p.name });
    return (
      <form action={choosePlan}>
        {hidden}
        <input type="hidden" name="plan" value={p.code} />
        <input type="hidden" name="interval" value="month" />
        {trial ? <input type="hidden" name="trial" value="1" /> : null}
        <Button type="submit" block variant={kind === 'upgrade' ? 'primary' : 'secondary'} disabled={mode === 'disabled' || !sellable}>{label}</Button>
      </form>
    );
  };

  return (
    <>
      {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
      {violations.length ? (
        <Alert tone="danger">
          {format(k.tooMuch, {
            plan: tooMuchPlan!.name,
            items: violations.map((v) => format(k.tooMuchItem, { label: k.limits[v.key], used: v.used, limit: v.limit })).join('; '),
          })}
        </Alert>
      ) : null}
      <div data-billing-mode={mode}><Alert tone={mode === 'stripe_live' ? 'info' : 'warning'}>{banner}</Alert></div>

      <Card aria-labelledby="current-title">
        <CardHeader title={<span id="current-title">{k.currentPlan}</span>} description={k.subtitle} />
        <CardBody className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-xl font-semibold" data-testid="current-plan">{currentPlan?.name ?? '—'}</p>
            {sub?.provider === 'simulated' ? <Badge tone="warning">{k.simulatedBadge}</Badge> : null}
            <p className="text-sm text-muted" data-testid="plan-state">{stateText}</p>
          </div>
          {sub?.pendingPlanCode ? <p className="text-sm" data-testid="pending">{format(k.pending, { plan: planName(sub.pendingPlanCode), date: when(sub.pendingChangeAt) })}</p> : null}
          <div>
            <h3 className="mb-2 text-sm font-semibold">{k.usage}</h3>
            <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {LIMIT_KEYS.filter((key) => key !== 'market_refreshes_per_day').map((key) => {
                const limit = ent.entitlements.limits[key];
                const used = ent.usage[key] ?? 0;
                const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
                return (
                  <div key={key} className="rounded-lg border border-border p-3" data-usage={key}>
                    <dt className="text-xs text-muted">{k.limits[key]}</dt>
                    <dd className="mt-1 text-sm font-semibold tabular-nums">{limit === null ? `${used} · ${k.unlimited}` : format(k.usageLine, { used, limit })}</dd>
                    {limit !== null ? (
                      <div className="mt-2 h-1.5 rounded-full bg-surface-muted" aria-hidden>
                        <div className={`h-1.5 rounded-full ${pct >= 100 ? 'bg-danger' : 'bg-primary'}`} style={{ width: `${pct}%` }} />
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </dl>
          </div>
          {canManage && sub ? (
            <div className="flex flex-wrap gap-2 border-t border-border pt-4">
              <form action={cancelOrResume}>
                {hidden}
                {sub.cancelAtPeriodEnd || sub.pendingPlanCode ? <input type="hidden" name="resume" value="1" /> : null}
                <Button type="submit" variant="secondary">{sub.cancelAtPeriodEnd || sub.pendingPlanCode ? k.resume : k.cancel}</Button>
              </form>
              {hasCustomer && (mode === 'stripe_test' || mode === 'stripe_live') ? (
                <form action={openPortal}>{hidden}<Button type="submit" variant="ghost">{k.managePayment}</Button></form>
              ) : null}
              {mode === 'simulated' ? (
                <form action={simulateAdvance}>{hidden}<Button type="submit" variant="ghost">{k.simulateAdvance}</Button></form>
              ) : null}
              {!sub.cancelAtPeriodEnd ? <p className="w-full text-xs text-muted">{format(k.cancelHelp, { free: defaultPlan?.name ?? '' })}</p> : null}
            </div>
          ) : null}
          {!canManage ? <p className="text-xs text-muted">{k.ownerOnly}</p> : null}
        </CardBody>
      </Card>

      <section aria-labelledby="plans-title">
        <h2 id="plans-title" className="mb-1 text-lg font-semibold">{k.plans}</h2>
        <p className="mb-3 text-xs text-muted">{k.proposedNote} {k.trialNote} {k.upgradeNote} {k.downgradeNote}</p>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          {plans.map((p) => {
            const sel = selectPrice(p, 'month', preferred);
            return (
              <Card key={p.code} data-plan={p.code} className={currentPlan?.code === p.code ? 'ring-2 ring-primary' : undefined}>
                <CardBody className="flex h-full flex-col gap-3">
                  <div>
                    <h3 className="text-lg font-semibold">{p.name}</h3>
                    {p.description ? <p className="text-sm text-muted">{p.description}</p> : null}
                  </div>
                  <div>
                    {sel ? (
                      <p className="flex flex-wrap items-baseline gap-1">
                        <span className="text-2xl font-semibold tabular-nums">{money(sel.price.amountMinor, sel.price.currency)}</span>
                        <span className="text-sm text-muted">{k.perMonth}</span>
                      </p>
                    ) : (
                      <p className="text-sm text-muted">{k.noPrice}</p>
                    )}
                    {sel && !sel.price.approvedAt && sel.price.amountMinor > 0n ? <Badge tone="warning">{k.proposedPrice}</Badge> : null}
                    {sel && !sel.exactCurrency ? <p className="mt-1 text-xs text-muted">{format(k.noLocalPrice, { currency: preferred[0]!, shown: sel.price.currency })}</p> : null}
                  </div>
                  <ul className="flex-1 space-y-1.5 text-sm">
                    {LIMIT_KEYS.map((key) => (
                      <li key={key} className="flex justify-between gap-2">
                        <span className="text-muted">{k.limits[key]}</span>
                        <span className="shrink-0 font-medium tabular-nums">{p.entitlements.limits[key] === null ? k.unlimited : p.entitlements.limits[key]}</span>
                      </li>
                    ))}
                    {FEATURE_KEYS.map((key) => (
                      <li key={key} className="flex items-start gap-2">
                        {p.entitlements.features[key] ? <CheckIcon className="mt-0.5 size-4 shrink-0 text-success" title={k.included} /> : <XIcon className="mt-0.5 size-4 shrink-0 text-muted" title={k.notIncluded} />}
                        <span className={p.entitlements.features[key] ? '' : 'text-muted'}>{k.features[key]}</span>
                      </li>
                    ))}
                  </ul>
                  {action(p)}
                </CardBody>
              </Card>
            );
          })}
        </div>
      </section>

      {canRead ? (
        <Card aria-labelledby="history-title">
          <CardHeader title={<span id="history-title">{k.history}</span>} />
          {invoices.length ? (
            <ul className="divide-y divide-border" data-testid="invoices">
              {invoices.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{`${i.number ?? '—'} · ${when(i.issued)}`}</p>
                    <p className="text-xs text-muted">{`${k.colPeriod}: ${when(i.start)} – ${when(i.end)}`}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {i.provider === 'simulated' ? <Badge tone="warning">{k.simulatedBadge}</Badge> : null}
                    <Badge tone={i.status === 'paid' ? 'success' : i.status === 'open' ? 'warning' : 'neutral'}>{k.invoiceStatus[i.status]}</Badge>
                    <span className="font-semibold tabular-nums">{money(i.status === 'paid' ? i.paid : i.due, i.currency)}</span>
                    {i.url ? <a href={i.url} target="_blank" rel="noopener noreferrer" className="text-sm">{k.view}</a> : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <CardBody><p className="text-sm text-muted">{k.historyEmpty}</p></CardBody>
          )}
        </Card>
      ) : null}
    </>
  );
}
