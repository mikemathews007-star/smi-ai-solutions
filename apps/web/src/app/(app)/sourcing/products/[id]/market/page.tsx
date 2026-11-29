import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { RecordSaleForm } from '@/components/forms/market-forms';
import { Alert } from '@/components/ui/alert';
import { Badge, type Tone } from '@/components/ui/badge';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { cn } from '@/components/ui/cn';
import { DetailList, PageHeader } from '@/components/ui/misc';
import { SubmitButton } from '@/components/ui/submit-button';
import { can, requireOnboarded } from '@/lib/context';
import { displayName, formatDateTime, formatMoney, formatNumber } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';
import { loadMarketData } from '@/lib/market-data';
import { resolveNotice } from '@/lib/notices';
import { buildOptions } from '@/lib/options';
import { getReferenceData } from '@/lib/reference';
import { utcToZonedLocal } from '@/lib/time';
import { recordSale, refreshMarket } from '../../../market-actions';

export const metadata: Metadata = { title: 'Marketplace intelligence' };

const KIND_TONE: Record<string, Tone> = {
  active_asking: 'primary',
  completed_sale: 'success',
  estimated_resale: 'warning',
  user_actual_sale: 'neutral',
};

function KindPanel({ kind, title, note, children }: { kind: string; title: string; note: string; children: ReactNode }) {
  return (
    <section aria-label={title} data-price-kind={kind} className="flex flex-col rounded-xl border border-border bg-surface p-4 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        <Badge tone={KIND_TONE[kind]}>{kind.replace(/_/g, ' ')}</Badge>
      </div>
      <p className="mt-1 text-xs text-muted">{note}</p>
      <div className="mt-3 flex-1 text-sm">{children}</div>
    </section>
  );
}

export default async function MarketPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const sp = await searchParams;
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const k = m.market;
  const biz = ctx.active;
  const data = await loadMarketData(ctx.user, biz.businessId, id, sp.mp);
  if (!data) notFound();
  const notice = resolveNotice(sp.notice, m);
  const mk = data.marketplace;
  const money = (v: bigint | string | null | undefined) => (v === null || v === undefined ? '—' : formatMoney(v, mk.currency, mk.minorUnit, ctx.locale));
  const when = (d: Date) => formatDateTime(d, ctx.locale, biz.timezone);
  const latest = data.stats[0];
  const canRefresh = data.configured && Boolean(data.gtin) && can(ctx, 'sourcing.write');
  const options = buildOptions(await getReferenceData(), ctx.locale, m);

  return (
    <>
      <PageHeader
        title={k.title}
        description={data.product.title ?? m.sourcing.untitled}
        actions={
          <>
            <Link href={`/calculator?product=${id}`} className="text-sm">{m.calc.openInCalculator}</Link>
            <Link href={`/sourcing/products/${id}`} className="text-sm">{m.common.back}</Link>
          </>
        }
      />
      {notice ? <Alert tone={notice.tone} className="mb-6">{notice.text}</Alert> : null}

      {/* Marketplace, matching and refresh */}
      <Card className="mb-6">
        <CardBody className="space-y-3">
          {data.marketplaces.length > 1 ? (
            <nav aria-label={k.marketplace} className="flex flex-wrap gap-2">
              {data.marketplaces.map((x) => (
                <Link key={x.id} href={`?mp=${x.id}`} aria-current={x.id === mk.id ? 'page' : undefined} className={cn('rounded-full border px-3 py-1 text-sm no-underline', x.id === mk.id ? 'border-primary bg-primary-subtle text-primary' : 'border-border text-foreground')}>
                  {x.name}
                </Link>
              ))}
            </nav>
          ) : null}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1 text-sm">
              <p className="font-medium">{mk.name}</p>
              {data.gtin ? (
                <p className="text-muted">{format(k.matchedBy, { marketplace: mk.name, code: data.gtin.value })}</p>
              ) : (
                <p className="text-warning">{k.noBarcode}</p>
              )}
              <p className="text-xs text-muted">{latest ? format(k.asOf, { time: when(latest.computedAt) }) : k.never}</p>
            </div>
            {canRefresh ? (
              <form action={refreshMarket} className="flex flex-col items-start gap-1 sm:items-end">
                <input type="hidden" name="businessId" value={biz.businessId} />
                <input type="hidden" name="productId" value={id} />
                <input type="hidden" name="marketplaceId" value={mk.id} />
                <SubmitButton variant="secondary" pendingLabel={k.refreshing}>{k.refresh}</SubmitButton>
                {data.callsLeft !== null ? <span className="text-xs text-muted">{format(k.quotaLeft, { count: data.callsLeft })}</span> : null}
              </form>
            ) : null}
          </div>
          {!data.configured ? <Alert tone="warning">{k.notConfigured}</Alert> : null}
        </CardBody>
      </Card>

      {/* The four kinds of price, never mixed */}
      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KindPanel kind="active_asking" title={k.kinds.active_asking} note={k.kindNotes.active_asking}>
          {/* From the latest saved snapshot, so it always agrees with the history below. */}
          {latest && latest.sampleSize > 0 ? (
            <div className="space-y-1">
              <p className="text-2xl font-semibold tabular-nums">{money(latest.medianMinor)}</p>
              <p className="text-muted">{k.range}: {money(latest.minMinor)} – {money(latest.maxMinor)}</p>
              {latest.totalMedianMinor !== null ? <p className="text-muted">{k.withShipping}: {money(latest.totalMedianMinor)}</p> : null}
              <p className="text-xs text-muted">
                {format(k.listingsTotal, { count: formatNumber(latest.totalListings ?? latest.sampleSize, ctx.locale), marketplace: mk.name })} · {format(k.sampled, { count: latest.sampleSize })}
              </p>
              <p className="text-xs text-muted">{format(k.asOf, { time: when(latest.computedAt) })}</p>
            </div>
          ) : (
            <p className="text-muted">{k.noActive}</p>
          )}
        </KindPanel>

        <KindPanel kind="completed_sale" title={k.kinds.completed_sale} note={k.kindNotes.completed_sale}>
          {data.sold && data.sold.sampleSize ? (
            <div className="space-y-1">
              <p className="text-2xl font-semibold tabular-nums">{money(data.sold.median)}</p>
              <p className="text-muted">{format(k.soldUnits, { count: data.sold.totalSoldQuantity })}</p>
              <p className="text-xs text-muted">{format(k.soldListingNote, { days: 90 })}</p>
            </div>
          ) : (
            <p className="text-muted">{data.soldApproved ? k.noActive : k.soldUnavailable}</p>
          )}
        </KindPanel>

        <KindPanel kind="estimated_resale" title={k.kinds.estimated_resale} note={k.kindNotes.estimated_resale}>
          {data.estimate ? (
            <div className="space-y-1">
              <p className="text-2xl font-semibold tabular-nums">{money(data.estimate.valueMinor)}</p>
              <p className="text-muted">{k.method[data.estimate.method]} · {format(k.basedOn, { count: data.estimate.sampleSize })}</p>
              <Badge tone={data.estimate.confidence === 'high' ? 'success' : data.estimate.confidence === 'medium' ? 'primary' : 'warning'}>
                {k.confidence[data.estimate.confidence]}
              </Badge>
              {data.estimate.caveats.map((c) => (
                <p key={c} className="text-xs text-muted">{c}</p>
              ))}
            </div>
          ) : (
            <p className="text-muted">{k.noEstimate}</p>
          )}
        </KindPanel>

        <KindPanel kind="user_actual_sale" title={k.kinds.user_actual_sale} note={k.kindNotes.user_actual_sale}>
          {data.yourSales.units ? (
            <div className="space-y-1">
              <p className="text-2xl font-semibold tabular-nums">{money(data.yourSales.medianUnitMinor)}</p>
              <p className="text-muted">{format(k.yourSalesSummary, { orders: data.yourSales.orders, units: data.yourSales.units, median: money(data.yourSales.medianUnitMinor) })}</p>
              {data.yourSales.lastSoldAt ? <p className="text-xs text-muted">{format(k.lastSale, { time: when(data.yourSales.lastSoldAt) })}</p> : null}
            </div>
          ) : (
            <p className="text-muted">{k.yourSalesNone}</p>
          )}
        </KindPanel>
      </div>

      <div className="mb-6 grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader title={k.feesTitle} description={k.feesSource} />
          <CardBody className="space-y-3 text-sm">
            {data.fees && data.estimate ? (
              <DetailList
                items={[
                  { term: k.feesFvf, detail: money(data.fees.finalValueFeeMinor) },
                  { term: k.feesPerOrder, detail: money(data.fees.perOrderFeeMinor) },
                  ...(data.fees.promotedMinor ? [{ term: k.feesPromoted, detail: money(data.fees.promotedMinor) }] : []),
                  ...(data.fees.otherMinor ? [{ term: k.feesOther, detail: money(data.fees.otherMinor) }] : []),
                  { term: format(k.feesEstimate, { price: money(data.estimate.valueMinor) }), detail: money(data.fees.totalMinor) },
                  { term: k.feesNet, detail: money(data.estimate.valueMinor - data.fees.totalMinor) },
                ]}
              />
            ) : (
              <p className="text-muted">{data.feeProfile ? k.noEstimate : k.feesNoProfile}</p>
            )}
            {data.yourSales.feeRateBps !== null ? (
              <p className="text-xs">{format(k.feesActual, { marketplace: mk.name, rate: `${(data.yourSales.feeRateBps / 100).toFixed(2)}%`, count: data.yourSales.feeSales })}</p>
            ) : null}
            <Link href="/settings/fees" className="text-sm">{k.feesSetUp}</Link>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title={k.competitionTitle} />
          <CardBody className="text-sm">
            {data.active ? (
              <DetailList
                items={[
                  { term: k.sellers, detail: data.active.competition.sellerCount },
                  { term: k.topSeller, detail: data.active.competition.topSellerShareBps === null ? '—' : `${Math.round(data.active.competition.topSellerShareBps / 100)}%` },
                  { term: k.businessIndividual, detail: `${data.active.competition.businessSellers} / ${data.active.competition.individualSellers}` },
                  {
                    term: k.feedbackLevels,
                    detail: `${k.fbUnder100}: ${data.active.competition.feedback.under100} · ${k.fbUnder1k}: ${data.active.competition.feedback.under1k} · ${k.fbUnder10k}: ${data.active.competition.feedback.under10k} · ${k.fbAtLeast10k}: ${data.active.competition.feedback.atLeast10k}`,
                  },
                  {
                    term: k.shippingMix,
                    detail: `${format(k.freeShipping, { count: data.active.freeShippingCount })} · ${format(k.shippingKnown, { count: data.active.shippingKnownCount })} · ${format(k.auctions, { count: data.active.auctionCount })}`,
                  },
                ]}
              />
            ) : (
              <p className="text-muted">{k.noActive}</p>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title={k.demandTitle} />
          <CardBody className="text-sm">
            {data.demand.length ? (
              <ul className="space-y-3">
                {data.demand.map((d) => (
                  <li key={d.key}>
                    <p className="flex justify-between gap-2">
                      <span>{k.demand[d.key]}</span>
                      <span className="font-semibold tabular-nums">{d.unit === 'bps' ? `${(d.value / 100).toFixed(1)}%` : formatNumber(d.value, ctx.locale)}</span>
                    </p>
                    <p className="text-xs text-muted">{d.caveat}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted">{k.demandNone}</p>
            )}
          </CardBody>
        </Card>
      </div>

      {data.listings.length ? (
        <Card className="mb-6">
          <CardHeader title={k.listingsTitle} description={k.listingsSubtitle} />
          <ul className="divide-y divide-border">
            {data.listings.slice(0, 25).map((l) => {
              const ship = l.shippingType === 'free' ? k.shippingFree : l.shippingMinor !== null ? money(l.shippingMinor) : l.shippingType === 'calculated' ? k.shippingCalculated : k.shippingUnknown;
              const total = l.shippingMinor !== null ? money(BigInt(l.priceMinor) + BigInt(l.shippingMinor)) : '—';
              return (
                <li key={l.id} className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:gap-4 sm:px-6">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{l.title ?? l.id}</p>
                    <p className="text-xs text-muted">
                      {[l.condition.replace('_', ' '), l.buyingOptions.includes('AUCTION') ? 'auction' : 'fixed price', l.sellerFeedbackScore !== null ? `${k.colSeller}: ${formatNumber(l.sellerFeedbackScore, ctx.locale)}${l.sellerFeedbackPercentage ? ` (${l.sellerFeedbackPercentage}%)` : ''}` : null, when(l.lastSeenAt)].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-baseline gap-3 tabular-nums">
                    <span className="font-semibold">{money(l.priceMinor)}</span>
                    <span className="text-xs text-muted">+ {ship}</span>
                    <span className="text-xs">= {total}</span>
                    {l.url ? <a href={l.url} target="_blank" rel="noopener noreferrer nofollow" className="text-xs">{k.viewOnEbay}</a> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}

      {data.stats.length ? (
        <Card className="mb-6">
          <CardHeader title={k.historyTitle} description={k.historySubtitle} />
          <ul className="divide-y divide-border">
            {data.stats.map((s) => (
              <li key={s.computedAt.toISOString()} className="grid grid-cols-2 gap-1 px-4 py-2.5 text-sm sm:grid-cols-5 sm:px-6">
                <span className="col-span-2 text-muted sm:col-span-1">{when(s.computedAt)}</span>
                <span>{k.colListings}: {s.totalListings ?? '—'}</span>
                <span className="font-semibold tabular-nums">{k.colMedian}: {money(s.medianMinor)}</span>
                <span className="tabular-nums">{k.colIqr}: {money(s.p25Minor)}–{money(s.p75Minor)}</span>
                <span>{k.colSellers}: {s.sellerCount ?? '—'}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {can(ctx, 'sales.write') ? (
        <Card>
          <CardHeader title={k.recordSale} description={k.recordSaleSubtitle} />
          <RecordSaleForm
            action={recordSale}
            m={m}
            businessId={biz.businessId}
            productId={id}
            marketplaceId={mk.id}
            currency={mk.currency}
            countries={options.countries}
            defaults={{ soldAt: utcToZonedLocal(new Date(), biz.timezone), destinationCountry: mk.country }}
          />
        </Card>
      ) : null}
      <p className="mt-6 text-xs text-muted">{displayName(ctx.locale, 'region', mk.country)} · {mk.currency}</p>
    </>
  );
}
