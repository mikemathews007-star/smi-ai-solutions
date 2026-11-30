import type { Metadata } from 'next';
import Link from 'next/link';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { PageHeader, StatCard } from '@/components/ui/misc';
import { loadReport } from '@/lib/business-data';
import { loadEntitlements } from '@/lib/billing';
import { withUser } from '@/lib/db';
import { ButtonLink } from '@/components/ui/button';
import { can, requireOnboarded } from '@/lib/context';
import { formatMoney } from '@/lib/format';
import { PERIODS, parsePeriod } from '@/lib/inventory';
import { format, getMessages } from '@/lib/i18n';

export const metadata: Metadata = { title: 'Business performance' };

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const k = m.reports;
  const period = parsePeriod((await searchParams).period);
  const r = await loadReport(ctx, period, can(ctx, 'purchases.read'));
  const advanced = (await withUser(ctx.user, (sql) => loadEntitlements(sql, ctx.active.businessId))).entitlements.features.advanced_reports;
  const money = (v: bigint) => formatMoney(v, r.currency, r.minorUnit, ctx.locale);
  const pct = (b: number | null) => (b === null ? '—' : `${(b / 100).toFixed(1)}%`);
  const notes = [
    r.inventory.missingRate ? format(k.excludedLots, { count: r.inventory.missingRate }) : null,
    r.invested?.missingRate ? format(k.excludedPurchases, { count: r.invested.missingRate, currency: r.currency }) : null,
    r.revenue.missingRate ? format(k.excludedRevenue, { count: r.revenue.missingRate }) : null,
    r.excluded.count ? format(k.excludedSales, { count: r.excluded.count, revenue: money(r.excluded.revenueMinor) }) : null,
  ].filter(Boolean) as string[];

  return (
    <>
      <PageHeader title={k.title} description={format(k.subtitle, { currency: r.currency })} />

      <nav aria-label={k.period} className="mb-6 flex flex-wrap gap-2">
        {PERIODS.map((p) => (
          <Link
            key={p}
            href={`/reports?period=${p}`}
            aria-current={p === period ? 'page' : undefined}
            className={`inline-flex min-h-11 items-center rounded-full border px-4 text-sm no-underline hover:no-underline ${p === period ? 'border-primary bg-primary-subtle text-primary' : 'border-border text-foreground'}`}
          >
            {k.periods[p]}
          </Link>
        ))}
      </nav>

      <section aria-labelledby="actual-title" data-results="actual">
        <div className="mb-3 flex items-center gap-2">
          <h2 id="actual-title" className="text-lg font-semibold">{k.actual}</h2>
          <Badge tone="success">{k.actual}</Badge>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <StatCard label={k.inventoryValue} value={money(r.inventory.valueMinor)} hint={format(k.inventoryValueHint, { units: r.inventory.units })} />
          {r.invested ? <StatCard label={k.invested} value={money(r.invested.minor)} hint={k.investedHint} /> : null}
          <StatCard label={k.revenue} value={money(r.revenue.minor)} hint={format(k.revenueHint, { count: r.revenue.count })} />
          <StatCard label={k.realized} value={money(r.realized.profitMinor)} hint={k.realizedHint} />
          <StatCard label={k.roi} value={pct(r.realized.roiBps)} hint={k.roiHint} />
          <StatCard label={k.unsold} value={format(k.unsoldValue, { units: r.inventory.units })} hint={format(k.unsoldHint, { lots: r.inventory.lots, old: r.aging.c.units + r.aging.d.units })} />
        </div>
        {notes.length ? (
          <Alert tone="warning" className="mt-4">
            <span className="font-medium">{k.excluded}: </span>
            {notes.join(' ')}
          </Alert>
        ) : null}
      </section>

      {advanced ? (
        <>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card aria-labelledby="best-title">
          <CardHeader title={<span id="best-title">{k.bestTitle}</span>} description={k.bestSubtitle} />
          {r.best.length ? (
            <ol className="divide-y divide-border" data-testid="best">
              {r.best.map((b, i) => (
                <li key={b.productId} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-muted text-sm font-semibold">{i + 1}</span>
                  <div className="min-w-0 flex-1 basis-40">
                    <p className="truncate font-medium">{b.title ?? m.sourcing.untitled}</p>
                    <p className="text-xs text-muted">{`${k.colUnits}: ${b.units} · ${k.colRevenue}: ${money(b.revenueMinor)}`}</p>
                  </div>
                  <div className="text-right text-sm tabular-nums">
                    <p className="font-semibold">{money(b.profitMinor)}</p>
                    <p className="text-xs text-muted">{`${k.colRoi} ${pct(b.roiBps)}`}</p>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <CardBody><p className="text-sm text-muted">{k.bestEmpty}</p></CardBody>
          )}
        </Card>

        <Card aria-labelledby="aging-title">
          <CardHeader title={<span id="aging-title">{k.agingTitle}</span>} actions={<Link href="/inventory" className="text-sm">{k.viewInventory}</Link>} />
          <CardBody>
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              {(['a', 'b', 'c', 'd'] as const).map((b) => (
                <div key={b} className="rounded-lg border border-border p-3" data-bucket={b}>
                  <dt className="text-xs text-muted">{k.aging[b]}</dt>
                  <dd className="mt-1 font-semibold tabular-nums">{money(r.aging[b].valueMinor)}</dd>
                  <dd className="text-xs text-muted">{format(k.agingUnits, { units: r.aging[b].units })}</dd>
                </div>
              ))}
            </dl>
            {r.oldest.length ? (
              <>
                <p className="mt-4 mb-2 text-sm font-medium">{k.oldestTitle}</p>
                <ul className="space-y-1 text-sm">
                  {r.oldest.map((o) => (
                    <li key={o.id} className="flex justify-between gap-3">
                      <Link href={`/inventory/${o.id}`} className="truncate">{o.title ?? m.sourcing.untitled}</Link>
                      <span className="shrink-0 text-muted tabular-nums">{`${o.units} · ${format(m.inv.age, { days: o.days })}`}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </CardBody>
        </Card>
      </div>

      <section aria-labelledby="projected-title" data-results="projected" className="mt-8 rounded-xl border border-dashed border-warning/60 p-4 sm:p-6">
        <div className="mb-1 flex items-center gap-2">
          <h2 id="projected-title" className="text-lg font-semibold">{k.projectedTitle}</h2>
          <Badge tone="warning">{k.projected}</Badge>
        </div>
        <p className="mb-4 text-sm text-muted">{k.projectedSubtitle}</p>
        {r.projected.listings ? (
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <dt className="text-sm text-muted">{k.askingValue}</dt>
              <dd className="text-xl font-semibold tabular-nums">{money(r.projected.askingMinor)}</dd>
              <dd className="text-xs text-muted">{format(k.listedUnits, { units: r.projected.units })}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted">{k.listedCost}</dt>
              <dd className="text-xl font-semibold tabular-nums">{money(r.projected.costMinor)}</dd>
            </div>
          </dl>
        ) : (
          <p className="text-sm">{k.projectedNone}</p>
        )}
        {r.projected.missingRate ? <p className="mt-2 text-xs text-muted">{format(k.projectedExcluded, { count: r.projected.missingRate })}</p> : null}
      </section>
        </>
      ) : (
        <Card className="mt-6" data-testid="advanced-locked">
          <CardHeader title={m.billing.features.advanced_reports} description={m.billing.upgradeFor} />
          <CardBody><ButtonLink href="/settings/billing" variant="secondary">{m.billing.seePlans}</ButtonLink></CardBody>
        </Card>
      )}
    </>
  );
}
