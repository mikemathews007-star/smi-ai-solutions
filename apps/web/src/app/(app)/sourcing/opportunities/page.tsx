import type { Metadata } from 'next';
import Link from 'next/link';
import { Alert } from '@/components/ui/alert';
import { ProvenanceBadge, StatusBadge } from '@/components/sourcing/badges';
import { ButtonLink, buttonClasses } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { controlClasses } from '@/components/ui/field';
import { SearchIcon } from '@/components/ui/icons';
import { EmptyState, PageHeader } from '@/components/ui/misc';
import { requireOnboarded } from '@/lib/context';
import { displayName, formatDateTime, formatMoney } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';
import { CANDIDATE_LIMIT, type OpportunityRow, STATUSES, loadOpportunities, parseFilters } from '@/lib/opportunities';

export const metadata: Metadata = { title: 'Sourcing opportunities' };

const pct = (bps: number | null) => (bps === null ? '—' : `${(bps / 100).toFixed(1)}%`);

export default async function OpportunitiesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const k = m.intel;
  const filters = parseFilters(await searchParams);
  const data = await loadOpportunities(ctx, filters);
  const tz = ctx.active.timezone;
  const R = data.resultCurrency;
  const money = (minor: bigint | string, cur: string, unit: number) => formatMoney(minor, cur, unit, ctx.locale);
  const active = Object.entries(filters).filter(([key, v]) => v && key !== 'marketplace').length;
  const a = data.assumptions;

  const select = (id: keyof typeof filters, label: string, options: Array<{ value: string; label: string }>, anyLabel = k.any) => (
    <div className="min-w-0">
      <label htmlFor={`f-${id}`} className="mb-1.5 block text-sm font-medium">{label}</label>
      <div className="relative">
        <select id={`f-${id}`} name={id} defaultValue={filters[id]} className={`${controlClasses} h-11 w-full min-w-0 appearance-none truncate pr-8`}>
          {anyLabel ? <option value="">{anyLabel}</option> : null}
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>
    </div>
  );
  const input = (id: keyof typeof filters, label: string, props: { inputMode?: 'decimal' | 'text'; placeholder?: string; hint?: string } = {}) => (
    <div className="min-w-0">
      <label htmlFor={`f-${id}`} className="mb-1.5 block text-sm font-medium">{label}</label>
      <input id={`f-${id}`} name={id} defaultValue={filters[id]} inputMode={props.inputMode} placeholder={props.placeholder} aria-describedby={props.hint ? `f-${id}-hint` : undefined} className={`${controlClasses} h-11 w-full`} />
      {props.hint ? <p id={`f-${id}-hint`} className="mt-1 text-xs text-muted">{props.hint}</p> : null}
    </div>
  );

  const place = (r: OpportunityRow) =>
    [r.storeName ? `${r.storeName}${r.storeNumber ? ` #${r.storeNumber}` : ''}` : k.online, [r.storeLocality, r.storeRegion, r.storePostal].filter(Boolean).join(', ') || null, displayName(ctx.locale, 'region', r.country, r.country)]
      .filter(Boolean)
      .join(' · ');

  const header = (r: OpportunityRow) => (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={r.evaluation.verification} m={m} />
        <span className="text-xs text-muted">{k.sources[r.source]}{r.provider ? ` · ${r.provider}` : ''}</span>
        {r.category ? <span className="text-xs text-muted">· {k.categories[r.category as keyof typeof k.categories] ?? r.category}</span> : null}
      </div>
      <p className="mt-1 text-[15px] font-semibold">
        <Link href={r.discoveryId && r.source === 'community' ? `/sourcing/discoveries/${r.discoveryId}` : `/sourcing/products/${r.productId}`}>
          {r.title ?? m.sourcing.untitled}
        </Link>
      </p>
      <p className="text-xs text-muted">{`${r.retailer} · ${place(r)}`}</p>
      <p className="text-xs text-muted">
        <time dateTime={r.observedAt.toISOString()}>{format(k.observed, { time: formatDateTime(r.observedAt, ctx.locale, tz) })}</time>
        {r.quantitySeen !== null ? ` · ${format(k.qtySeen, { count: r.quantitySeen })}` : ''}
      </p>
    </>
  );

  const buyCell = (r: OpportunityRow) => (
    <div>
      <dt className="text-xs text-muted">{k.buy}</dt>
      <dd className="flex flex-wrap items-center gap-1.5 font-semibold tabular-nums">
        {money(r.priceMinor, r.currency, r.minorUnit)}
        <ProvenanceBadge kind={r.evaluation.provenance.buy} m={m} />
      </dd>
    </div>
  );

  return (
    <>
      <PageHeader title={k.title} description={k.subtitle} />

      {!data.marketplace ? (
        <Alert tone="info" className="mb-4">{k.noMarketplace} <Link href="/settings/markets">{m.settings.tabMarkets}</Link></Alert>
      ) : null}
      {!a ? (
        <Alert tone="warning" className="mb-4">
          {k.needs.no_assumptions} <Link href="/settings/fees#assumptions">{k.setAssumptions}</Link>
        </Alert>
      ) : null}
      {data.marketplace && !data.feeSaved ? (
        <Alert tone="warning" className="mb-4">
          {k.needs.no_fee_settings} <Link href="/settings/fees">{k.setFees}</Link>
        </Alert>
      ) : null}

      <Card className="mb-6">
        <details className="group" open={active > 0 || undefined}>
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 font-semibold sm:px-6">
            <span>{k.filters}{active ? ` (${active})` : ''}</span>
            <span aria-hidden className="text-muted transition group-open:rotate-180">▾</span>
          </summary>
          <form method="get" role="search" aria-label={k.filters} className="border-t border-border">
            <CardBody className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {select('marketplace', k.sellOn, data.marketplaces.map((x) => ({ value: x.id, label: x.name })), '')}
              {select('country', k.country, data.options.countries.map((c) => ({ value: c, label: displayName(ctx.locale, 'region', c, c) })))}
              {select('retailer', k.retailer, data.options.retailers.map((r) => ({ value: r.id, label: r.name })))}
              {select('category', k.category, data.options.categories.map((c) => ({ value: c, label: k.categories[c as keyof typeof k.categories] ?? c })))}
              {select('source', k.source, [
                { value: 'authorized_feed', label: k.sourceFeed },
                { value: 'your_team', label: k.sourceTeam },
                { value: 'community', label: k.sourceCommunity },
              ], k.sourceAny)}
              {select('status', k.status, STATUSES.map((s) => ({ value: s, label: k.statuses[s] })))}
              {input('minProfit', format(k.minProfit, { currency: R }), { inputMode: 'decimal', placeholder: '0.00' })}
              {input('minRoi', k.minRoi, { inputMode: 'decimal', placeholder: '0' })}
              {input('location', k.location, { hint: k.locationHint })}
            </CardBody>
            <div className="flex flex-wrap gap-2 border-t border-border px-4 py-3 sm:px-6">
              <button type="submit" className={buttonClasses({})}><SearchIcon className="size-4" />{k.apply}</button>
              <ButtonLink href="/sourcing/opportunities" variant="ghost">{k.reset}</ButtonLink>
            </div>
          </form>
        </details>
      </Card>

      {a ? (
        <p className="mb-4 text-xs text-muted">
          {format(k.assumptionsNote, {
            shipping: money(a.shippingMinor, a.currency, a.minorUnit),
            packaging: money(a.packagingMinor, a.currency, a.minorUnit),
            tax: `${(a.taxBps / 100).toFixed(2)}%`,
          })}
        </p>
      ) : null}
      {data.truncated ? <Alert tone="info" className="mb-4">{format(k.truncated, { count: CANDIDATE_LIMIT })}</Alert> : null}

      <Card className="mb-6" aria-labelledby="ranked-title">
        <CardHeader title={<span id="ranked-title">{k.rankedTitle}</span>} description={k.rankedNote} />
        {data.ranked.length ? (
          <ol className="divide-y divide-border" data-testid="ranked">
            {data.ranked.map((r, i) => {
              const o = r.evaluation.outcome;
              if (o.kind !== 'ranked') return null;
              return (
                <li key={r.key} className="px-4 py-4 sm:px-6" data-opportunity={r.key}>
                  <div className="flex gap-3">
                    <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-muted text-sm font-semibold tabular-nums" aria-label={`#${i + 1}`}>{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      {header(r)}
                      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
                        {buyCell(r)}
                        <div>
                          <dt className="text-xs text-muted">{k.resale}</dt>
                          <dd className="flex flex-wrap items-center gap-1.5 font-semibold tabular-nums">
                            {r.resale ? money(r.resale.price.amountMinor, r.resale.price.currency, r.resale.minorUnit) : '—'}
                            <ProvenanceBadge kind="estimate" m={m} />
                          </dd>
                          {r.resale ? <dd className="text-xs text-muted">{format(k.resaleBasis[r.resale.basis], { count: r.resale.sampleSize ?? 0 })}</dd> : null}
                        </div>
                        <div>
                          <dt className="text-xs text-muted">{k.estProfit}</dt>
                          <dd className={`font-semibold tabular-nums ${o.netProfit < 0n ? 'text-danger' : ''}`}>{money(o.netProfit, R, data.resultMinorUnit)}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted">{k.estRoi}</dt>
                          <dd className="font-semibold tabular-nums">{pct(o.roiBps)}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted">{k.confidence}</dt>
                          <dd className="font-semibold tabular-nums">{`${Math.round(o.confidenceBps / 100)}%`}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted">{k.score}</dt>
                          <dd className="font-semibold tabular-nums">{money(o.score, R, data.resultMinorUnit)}</dd>
                        </div>
                      </dl>
                      <details className="mt-2 text-sm">
                        <summary className="inline-flex min-h-11 cursor-pointer items-center text-primary">{k.whyRank}</summary>
                        <ul className="mt-1 space-y-1 text-muted">
                          {o.factors.map((f) => (
                            <li key={f.key} className="flex justify-between gap-3">
                              <span>{`${k.factors[f.key]}: ${k.reasons[f.reason as keyof typeof k.reasons] ?? f.reason}`}</span>
                              <span className="shrink-0 whitespace-nowrap tabular-nums">{`× ${(f.bps / 10000).toFixed(2)}`}</span>
                            </li>
                          ))}
                          <li className="text-xs">{k.statusHelp[r.evaluation.verification]}</li>
                        </ul>
                      </details>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        ) : (
          <CardBody>
            <EmptyState icon={<SearchIcon />} title={k.rankedEmpty} description={k.rankedEmptyBody} />
          </CardBody>
        )}
      </Card>

      <Card aria-labelledby="needs-title">
        <CardHeader title={<span id="needs-title">{k.needsTitle}</span>} description={k.needsNote} />
        {data.needsEvidence.length ? (
          <ul className="divide-y divide-border" data-testid="needs-evidence">
            {data.needsEvidence.map((r) => {
              const o = r.evaluation.outcome;
              return (
                <li key={r.key} className="px-4 py-4 sm:px-6" data-opportunity={r.key}>
                  {header(r)}
                  <dl className="mt-2 text-sm">{buyCell(r)}</dl>
                  {o.kind === 'needs_evidence' ? (
                    <ul className="mt-2 space-y-1 text-sm">
                      {o.reasons.map((reason) => (
                        <li key={reason} className="flex flex-wrap items-center gap-2">
                          <span>{format(k.needs[reason], { from: o.detail?.from ?? '', to: o.detail?.to ?? '' })}</span>
                          {reason === 'no_resale_estimate' && data.marketplace ? (
                            <Link href={`/sourcing/products/${r.productId}/market?mp=${data.marketplace.id}`} className="text-sm">{k.openMarket}</Link>
                          ) : null}
                          {reason === 'missing_rate' ? <Link href="/calculator" className="text-sm">{m.nav.calculator}</Link> : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <CardBody>
            <p className="text-sm text-muted">{data.needsHidden ? k.needsHiddenByProfit : '—'}</p>
          </CardBody>
        )}
      </Card>
    </>
  );
}
