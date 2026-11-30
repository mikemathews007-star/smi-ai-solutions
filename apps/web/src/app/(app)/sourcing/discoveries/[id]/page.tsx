import { verificationStatus } from '@platform/sourcing';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ProvenanceBadge, StatusBadge } from '@/components/sourcing/badges';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { DetailList, PageHeader } from '@/components/ui/misc';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { displayName, formatDateTime, formatMoney } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';
import { resolveNotice } from '@/lib/notices';
import { reportDiscovery, withdrawDiscovery } from '../../intel-actions';

export const metadata: Metadata = { title: 'Discovery' };

export default async function DiscoveryPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const k = m.intel;
  const s = m.sourcing;
  const notice = resolveNotice((await searchParams).notice, m);
  const biz = ctx.active;

  const data = await withUser(ctx.user, async (sql) => {
    const d = await sql.one<{
      productId: string; title: string | null; category: string | null; retailer: string; retailerId: string; country: string;
      currency: string; minor: number; price: string; regular: string | null; priceType: string; stockStatus: string; quantitySeen: number | null;
      observedAt: Date; createdAt: Date; expiresAt: Date; visibility: 'business' | 'community'; status: 'active' | 'withdrawn';
      storeName: string | null; storeNumber: string | null; locality: string | null; region: string | null; postal: string | null;
      notes: string | null; estCurrency: string | null; estMinor: string | null; estUnit: number | null; marketplace: string | null; mine: boolean;
    }>(
      `select d.product_id as "productId", p.title, coalesce(d.category_slug, p.category_slug) as category, r.name as retailer,
              d.retailer_id as "retailerId", d.country_code as country, d.currency_code as currency, c.minor_unit as minor,
              d.buy_price_minor::text as price, d.regular_price_minor::text as regular, d.price_type as "priceType",
              d.stock_status as "stockStatus", d.quantity_seen as "quantitySeen", d.observed_at as "observedAt", d.created_at as "createdAt",
              d.expires_at as "expiresAt", d.visibility, d.status, d.store_name as "storeName", d.store_number as "storeNumber",
              d.store_locality as locality, d.store_region as region, d.store_postal_code as postal, d.notes,
              d.estimate_currency as "estCurrency", d.estimate_price_minor::text as "estMinor", ec.minor_unit as "estUnit",
              mk.name as marketplace, app.discovery_is_mine(d.id) as mine
       from discoveries d join products p on p.id = d.product_id join retailers r on r.id = d.retailer_id
       join currencies c on c.code = d.currency_code left join currencies ec on ec.code = d.estimate_currency
       left join marketplaces mk on mk.id = d.target_marketplace_id
       where d.id = $1`,
      [id],
    );
    if (!d) return null;
    const ev = await sql.one<{ confirms: number; disputes: number; soldOut: number; match: boolean; provider: string | null }>(
      `select confirms, disputes, sold_out as "soldOut", authorized_match as match, authorized_provider as provider from app.discovery_evidence($1::uuid[])`,
      [[id]],
    );
    const myReport = d.mine
      ? null
      : await sql.one<{ kind: string; createdAt: Date }>(
          'select kind, created_at as "createdAt" from discovery_reports where discovery_id = $1 and business_id = $2',
          [id, biz.businessId],
        );
    // A confirmation must cite this business's own recent observation of the same product at the same retailer.
    const myObservation = d.mine
      ? null
      : await sql.one<{ id: string; price: string; observedAt: Date }>(
          `select id, price_minor::text as price, observed_at as "observedAt" from product_prices
           where business_id = $1 and product_id = $2 and retailer_id = $3 and country_code = $4
             and observed_at > now() - interval '7 days' order by observed_at desc limit 1`,
          [biz.businessId, d.productId, d.retailerId, d.country],
        );
    return { d, ev, myReport, myObservation };
  });
  if (!data) notFound();
  const { d, ev, myReport, myObservation } = data;
  const now = new Date();
  const status = verificationStatus(
    {
      source: d.mine && d.visibility === 'business' ? 'your_team' : 'community',
      observedAt: d.observedAt,
      expiresAt: d.expiresAt,
      confirms: ev?.confirms,
      disputes: ev?.disputes,
      soldOut: ev?.soldOut,
      authorizedMatch: ev?.match,
      withdrawn: d.status === 'withdrawn',
    },
    now,
  );
  const when = (t: Date) => formatDateTime(t, ctx.locale, biz.timezone);
  const money = (v: string, cur: string, unit: number) => formatMoney(v, cur, unit, ctx.locale);
  const shelf = { in_stock: s.shelfInStock, limited: s.shelfLimited, out_of_stock: s.shelfOut, unknown: '—' } as Record<string, string>;
  const priceType = { regular: s.priceTypeRegular, sale: s.priceTypeSale, clearance: s.priceTypeClearance, member: 'Member', unknown: '—' } as Record<string, string>;
  const writable = can(ctx, 'sourcing.write');
  const canReport = writable && !d.mine && d.visibility === 'community' && d.status === 'active' && !myReport;

  return (
    <>
      {notice ? <Alert tone={notice.tone} className="mb-6">{notice.text}</Alert> : null}
      <PageHeader
        title={d.title ?? s.untitled}
        description={`${k.discovery} · ${d.mine ? k.discoveryBy.mine : k.discoveryBy.other}`}
        actions={
          <>
            <Link href="/sourcing/opportunities" className="text-sm">{m.common.back}</Link>
            <Link href={`/sourcing/products/${d.productId}`} className="text-sm">{k.productPage}</Link>
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <StatusBadge status={status} m={m} />
        <Badge tone={d.visibility === 'community' ? 'primary' : 'neutral'}>{d.visibility === 'community' ? k.communityLabel : k.privateLabel}</Badge>
        {d.status === 'withdrawn' ? <Badge tone="warning">{k.withdrawnLabel}</Badge> : null}
        <span className="text-sm text-muted">{k.statusHelp[status]}</span>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title={k.shareEvidence} actions={<ProvenanceBadge kind={ev?.match ? 'verified' : 'user_submitted'} m={m} />} />
          <CardBody>
            <DetailList
              items={[
                { term: k.buy, detail: <span className="font-semibold tabular-nums">{money(d.price, d.currency, d.minor)}</span> },
                ...(d.regular ? [{ term: s.colRegular, detail: money(d.regular, d.currency, d.minor) }] : []),
                { term: s.colType, detail: priceType[d.priceType] ?? '—' },
                { term: s.colShelf, detail: `${shelf[d.stockStatus] ?? '—'}${d.quantitySeen !== null ? ` · ${d.quantitySeen}` : ''}` },
                { term: k.retailer, detail: d.retailer },
                { term: s.colStore, detail: d.storeName ? `${d.storeName}${d.storeNumber ? ` #${d.storeNumber}` : ''}` : k.online },
                { term: k.location, detail: [d.locality, d.region, d.postal, displayName(ctx.locale, 'region', d.country, d.country)].filter(Boolean).join(', ') },
                { term: s.colWhen, detail: <time dateTime={d.observedAt.toISOString()}>{when(d.observedAt)}</time> },
                { term: k.expires.replace(' {time}', ''), detail: when(d.expiresAt) },
                ...(d.category ? [{ term: k.categoryLabel, detail: k.categories[d.category as keyof typeof k.categories] ?? d.category }] : []),
                ...(d.notes ? [{ term: k.notes, detail: d.notes }] : []),
              ]}
            />
          </CardBody>
          {d.estMinor && d.estCurrency ? (
            <CardBody className="border-t border-border text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted">{`${k.resaleBasis.user_estimate}${d.marketplace ? ` · ${d.marketplace}` : ''}`}</span>
                <span className="font-semibold tabular-nums">{money(d.estMinor, d.estCurrency, d.estUnit ?? 2)}</span>
                <ProvenanceBadge kind="estimate" m={m} />
              </div>
            </CardBody>
          ) : null}
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title={k.evidenceTitle} />
            <CardBody>
              <DetailList
                items={[
                  { term: k.confirms, detail: String(ev?.confirms ?? 0) },
                  { term: k.disputes, detail: String(ev?.disputes ?? 0) },
                  { term: k.soldOutReports, detail: String(ev?.soldOut ?? 0) },
                  { term: k.authorizedMatch, detail: ev?.match ? format(k.authorizedYes, { provider: ev.provider ?? '' }) : k.authorizedNo },
                ]}
              />
            </CardBody>
          </Card>

          {canReport ? (
            <Card>
              <CardHeader title={k.reportTitle} description={k.reportHelp} />
              <CardBody className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
                {myObservation ? (
                  <form action={reportDiscovery}>
                    <input type="hidden" name="businessId" value={biz.businessId} />
                    <input type="hidden" name="discoveryId" value={id} />
                    <input type="hidden" name="observationId" value={myObservation.id} />
                    <input type="hidden" name="kind" value="confirm" />
                    <Button type="submit" block>{`${k.confirmWith} (${money(myObservation.price, d.currency, d.minor)})`}</Button>
                  </form>
                ) : (
                  <p className="w-full text-sm text-muted">
                    {k.noMatchingObservation} <Link href={`/sourcing/record?product=${d.productId}`}>{m.sourcing.recordPrice}</Link>
                  </p>
                )}
                {(['dispute', 'sold_out'] as const).map((kind) => (
                  <form key={kind} action={reportDiscovery}>
                    <input type="hidden" name="businessId" value={biz.businessId} />
                    <input type="hidden" name="discoveryId" value={id} />
                    <input type="hidden" name="kind" value={kind} />
                    <Button type="submit" variant="secondary" block>{kind === 'dispute' ? k.dispute : k.soldOut}</Button>
                  </form>
                ))}
              </CardBody>
            </Card>
          ) : null}
          {myReport ? <Alert tone="info">{`${k.alreadyReported} (${when(myReport.createdAt)})`}</Alert> : null}

          {d.mine && writable && d.status === 'active' ? (
            <form action={withdrawDiscovery}>
              <input type="hidden" name="businessId" value={biz.businessId} />
              <input type="hidden" name="discoveryId" value={id} />
              <Button type="submit" variant="ghost">{k.withdraw}</Button>
            </form>
          ) : null}
        </div>
      </div>
    </>
  );
}
