import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { WatchForm } from '@/components/forms/intel-forms';
import { controlClasses } from '@/components/ui/field';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, ButtonLink } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { DetailList, PageHeader } from '@/components/ui/misc';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { formatDateTime, formatMoney } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';
import { resolveNotice } from '@/lib/notices';
import { buildOptions } from '@/lib/options';
import { getReferenceData } from '@/lib/reference';
import { addWatch } from '../../../watchlists/actions';
import { setCategory } from '../../intel-actions';
import { authorizationState, identifierLabel, registry } from '@/lib/retail';

export const metadata: Metadata = { title: 'Product' };

interface Obs {
  id: string;
  observedAt: Date;
  createdAt: Date;
  retailer: string;
  retailerSlug: string;
  country: string;
  store: string | null;
  storeNumber: string | null;
  storeId: string | null;
  priceMinor: string;
  regularMinor: string | null;
  currency: string;
  minorUnit: number;
  priceType: string;
  stockStatus: string;
  quantitySeen: number | null;
  quantityReported: number | null;
  sourceType: string;
  provider: string | null;
  recordedBy: string | null;
  notes: string | null;
  mine: boolean;
  discoveryId: string | null;
}

export default async function ProductPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const s = m.sourcing;
  const notice = resolveNotice((await searchParams).notice, m);
  const tz = ctx.active.timezone;

  const data = await withUser(ctx.user, async (sql) => {
    const product = await sql.one<{ title: string | null; brand: string | null; category: string | null }>(
      'select title, brand, category_slug as category from products where id = $1',
      [id],
    );
    if (!product) return null;
    const identifiers = await sql.query<{ type: string; value: string; scheme: string | null; slug: string | null; country: string | null }>(
      `select pi.id_type as type, pi.value, pi.scheme, r.slug, pi.country_code as country
       from product_identifiers pi left join retailers r on r.id = pi.retailer_id
       where pi.product_id = $1 order by pi.is_primary desc, pi.id_type`,
      [id],
    );
    const observations = await sql.query<Obs>(
      `select p.id, p.observed_at as "observedAt", p.created_at as "createdAt", r.name as retailer, r.slug as "retailerSlug",
              p.country_code as country, l.name as store, l.external_store_id as "storeNumber", l.id as "storeId",
              p.price_minor::text as "priceMinor", p.regular_price_minor::text as "regularMinor", p.currency_code as currency,
              c.minor_unit as "minorUnit", p.price_type as "priceType", p.stock_status as "stockStatus",
              p.quantity_seen as "quantitySeen", p.quantity_reported as "quantityReported", p.source_type as "sourceType",
              ia.provider, coalesce(u.display_name, u.email::text) as "recordedBy", p.notes,
              coalesce(p.business_id = $2, false) as mine, d.id as "discoveryId"
       from product_prices p
       left join discoveries d on d.price_observation_id = p.id
       join retailers r on r.id = p.retailer_id
       join currencies c on c.code = p.currency_code
       left join retail_locations l on l.id = p.retail_location_id
       left join integration_authorizations ia on ia.id = p.integration_authorization_id
       left join users u on u.id = p.submitted_by
       where p.product_id = $1
       order by p.observed_at desc, p.created_at desc
       limit 500`,
      [id, ctx.active.businessId],
    );
    const retailers = [...new Set(observations.map((o) => o.retailerSlug).concat(identifiers.map((i) => i.slug).filter(Boolean) as string[]))];
    const auth = new Map<string, Awaited<ReturnType<typeof authorizationState>>>();
    for (const slug of retailers) {
      const r = await sql.one<{ id: string }>('select id from retailers where slug = $1', [slug]);
      if (r) auth.set(slug, await authorizationState(sql, r.id));
    }
    const watchlists = await sql.query<{ value: string; label: string }>(
      'select id as value, name as label from watchlists where business_id = $1 order by created_at',
      [ctx.active.businessId],
    );
    const categories = await sql.query<{ slug: string }>('select slug from product_categories order by sort_order');
    return { product, identifiers, observations, auth, watchlists, categories };
  });
  if (!data) notFound();

  const money = (minor: string | null, o: Obs) => (minor ? formatMoney(minor, o.currency, o.minorUnit, ctx.locale) : '—');
  const when = (d: Date) => formatDateTime(d, ctx.locale, tz);
  const priceType = { regular: s.priceTypeRegular, sale: s.priceTypeSale, clearance: s.priceTypeClearance, member: 'Member', unknown: '—' } as Record<string, string>;
  const shelf = { in_stock: s.shelfInStock, limited: s.shelfLimited, out_of_stock: s.shelfOut, unknown: '—' } as Record<string, string>;
  const source = (o: Obs) =>
    o.sourceType === 'vendor_feed' || o.sourceType === 'partner_feed'
      ? `${s.sourceFeed} · ${o.provider ?? ''}`
      : `${s.sourceTeam}${o.recordedBy ? ` · ${o.recordedBy}` : ''}`;

  // Latest per store (null store = online / unspecified).
  const latestByStore = new Map<string, Obs>();
  for (const o of data.observations) if (!latestByStore.has(o.storeId ?? 'online')) latestByStore.set(o.storeId ?? 'online', o);
  const sorted = [...data.observations].sort((a, b) => Number(BigInt(a.priceMinor) - BigInt(b.priceMinor)));
  const lowest = sorted[0];
  const highest = sorted.at(-1);
  const lastShelf = data.observations.find((o) => o.sourceType !== 'vendor_feed' && o.sourceType !== 'partner_feed' && (o.stockStatus !== 'unknown' || o.quantitySeen !== null));
  const lastReported = data.observations.find((o) => o.quantityReported !== null || ((o.sourceType === 'vendor_feed' || o.sourceType === 'partner_feed') && o.stockStatus !== 'unknown'));

  const writable = can(ctx, 'sourcing.write');
  const k = m.intel;
  const options = buildOptions(await getReferenceData(), ctx.locale, m);

  // Live inventory comes only from an adapter with an authorized source.
  const hdAdapter = registry.get('the-home-depot');
  const inventoryNotes = [...data.auth.entries()].map(([slug, auth]) => {
    const adapter = registry.get(slug);
    const cap = adapter?.capabilities(auth).find((c) => c.capability === 'inventory_availability');
    return { name: adapter?.descriptor.name ?? slug, available: Boolean(cap?.available), note: cap?.note ?? '' };
  });

  return (
    <>
      {notice ? <Alert tone={notice.tone} className="mb-6">{notice.text}</Alert> : null}
      <PageHeader
        title={data.product.title ?? s.untitled}
        description={data.product.brand ?? undefined}
        actions={
          <>
            <ButtonLink href={`/sourcing/products/${id}/market`} variant="secondary">{m.market.open}</ButtonLink>
            {writable ? <ButtonLink href={`/sourcing/record?product=${id}`}>{s.recordAnother}</ButtonLink> : null}
            {can(ctx, 'purchases.write') && can(ctx, 'inventory.write') ? <ButtonLink href={`/inventory/purchases/new?product=${id}`} variant="secondary">{m.inv.addToInventory}</ButtonLink> : null}
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-1">
          <CardHeader title={s.identifiers} />
          <CardBody>
            <DetailList
              items={data.identifiers.map((i) => {
                const adapter = i.slug ? registry.get(i.slug) : undefined;
                const url = adapter?.productUrl?.(i.country ?? '', { scheme: i.scheme, value: i.value });
                return {
                  term: `${adapter ? `${adapter.descriptor.name} ` : ''}${identifierLabel(adapter ?? hdAdapter, i.type, i.scheme)}`,
                  detail: url ? (
                    <a href={url} target="_blank" rel="noopener noreferrer nofollow">
                      {i.value} <span className="sr-only">({format(s.viewOnRetailer, { retailer: adapter!.descriptor.name })})</span>
                    </a>
                  ) : (
                    <span className="font-mono">{i.value}</span>
                  ),
                };
              })}
            />
          </CardBody>
        </Card>

        <Card className="lg:col-span-2" aria-labelledby="inventory-title">
          <CardHeader title={<span id="inventory-title">{s.availabilityTitle}</span>} />
          <CardBody className="space-y-4">
            {inventoryNotes.map((n) => (
              <div key={n.name} className="flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-3">
                <div className="flex items-center gap-2 sm:w-56 sm:shrink-0">
                  <span className="text-sm font-medium">{`${s.liveInventory} · ${n.name}`}</span>
                </div>
                <div className="space-y-1">
                  <Badge tone={n.available ? 'success' : 'warning'}>{n.available ? s.available : s.unavailable}</Badge>
                  <p className="text-sm text-muted">{n.note}</p>
                </div>
              </div>
            ))}
            {lastReported ? (
              <p className="text-sm">
                {format(s.reportedBy, { provider: lastReported.provider ?? s.sourceFeed })}: {shelf[lastReported.stockStatus]}
                {lastReported.quantityReported !== null ? ` · ${lastReported.quantityReported}` : ''} — {when(lastReported.observedAt)}
              </p>
            ) : null}
            <div className="rounded-lg border border-border bg-surface-muted/60 p-3">
              <p className="text-sm font-medium">{s.lastShelf}</p>
              {lastShelf ? (
                <p className="mt-1 text-sm">
                  {shelf[lastShelf.stockStatus]}
                  {lastShelf.quantitySeen !== null ? ` · ${lastShelf.quantitySeen}` : ''} — {lastShelf.store ?? s.storeOnline}, {when(lastShelf.observedAt)}
                  {lastShelf.recordedBy ? ` · ${lastShelf.recordedBy}` : ''}
                </p>
              ) : (
                <p className="mt-1 text-sm text-muted">{s.noShelfObservation}</p>
              )}
              <p className="mt-1 text-xs text-muted">{s.shelfObservationNote}</p>
            </div>
          </CardBody>
        </Card>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-1">
          <CardHeader title={k.categoryLabel} description={data.product.category ? undefined : k.categoryHint} />
          <CardBody>
            {data.product.category ? (
              <p className="text-sm font-medium">{k.categories[data.product.category as keyof typeof k.categories] ?? data.product.category}</p>
            ) : writable ? (
              <form action={setCategory} className="flex flex-col gap-3 sm:flex-row lg:flex-col">
                <input type="hidden" name="businessId" value={ctx.active.businessId} />
                <input type="hidden" name="productId" value={id} />
                <label htmlFor="category" className="sr-only">{k.categoryLabel}</label>
                <select id="category" name="category" required defaultValue="" className={`${controlClasses} h-11 min-w-0 flex-1`}>
                  <option value="" disabled>{k.categoryNone}</option>
                  {data.categories.map((c) => (
                    <option key={c.slug} value={c.slug}>{k.categories[c.slug as keyof typeof k.categories] ?? c.slug}</option>
                  ))}
                </select>
                <Button type="submit" variant="secondary">{k.saveCategory}</Button>
              </form>
            ) : (
              <p className="text-sm text-muted">{k.categoryNone}</p>
            )}
          </CardBody>
        </Card>
        <Card className="lg:col-span-2" id="watch">
          <CardHeader title={m.watch.watchTitle} description={m.watch.watchSubtitle} />
          {can(ctx, 'watchlists.write') ? (
            data.watchlists.length ? (
              <WatchForm
                action={addWatch}
                m={m}
                businessId={ctx.active.businessId}
                productId={id}
                watchlists={data.watchlists}
                currencies={options.currencies}
                defaultCurrency={data.observations[0]?.currency ?? ctx.active.baseCurrency}
              />
            ) : (
              <CardBody className="text-sm">
                {m.watch.needList} <Link href="/watchlists">{m.watch.title}</Link>
              </CardBody>
            )
          ) : (
            <CardBody><p className="text-sm text-muted">{m.common.noPermission}</p></CardBody>
          )}
        </Card>
      </div>

      {data.observations.length ? (
        <>
          <Card className="mt-6">
            <CardHeader
              title={s.latestByStore}
              description={
                lowest && highest
                  ? `${s.lowest}: ${money(lowest.priceMinor, lowest)} · ${s.highest}: ${money(highest.priceMinor, highest)}`
                  : undefined
              }
            />
            <ul className="divide-y divide-border">
              {[...latestByStore.values()].map((o) => (
                <li key={o.id} className="flex items-center gap-3 px-4 py-3 sm:px-6">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{o.store ? `${o.store}${o.storeNumber ? ` #${o.storeNumber}` : ''}` : s.storeOnline}</p>
                    <p className="text-xs text-muted">{`${o.retailer} · ${when(o.observedAt)} · ${source(o)}`}</p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <span className="font-semibold tabular-nums">{money(o.priceMinor, o)}</span>
                    {o.discoveryId ? (
                      <Link href={`/sourcing/discoveries/${o.discoveryId}`} className="text-xs">{m.intel.discovery}</Link>
                    ) : o.mine && writable && (o.sourceType === 'user_submitted' || o.sourceType === 'receipt') ? (
                      <Link href={`/sourcing/discoveries/new?observation=${o.id}`} className="text-xs">{m.intel.share}</Link>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </Card>

          <Card className="mt-6">
            <CardHeader title={s.historyTitle} description={s.historySubtitle} />
            {/* Table on wide screens, stacked rows on phones. */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-sm">
                <thead className="bg-surface-muted/60 text-left text-xs text-muted">
                  <tr>
                    {[s.colWhen, s.colStore, s.colPrice, s.colRegular, s.colType, s.colShelf, s.colSource].map((h) => (
                      <th key={h} scope="col" className="px-4 py-2 font-medium first:pl-6">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.observations.map((o) => (
                    <tr key={o.id}>
                      <td className="px-4 py-2.5 pl-6 whitespace-nowrap">{when(o.observedAt)}</td>
                      <td className="px-4 py-2.5">{o.store ?? s.storeOnline}</td>
                      <td className="px-4 py-2.5 font-semibold tabular-nums">{money(o.priceMinor, o)}</td>
                      <td className="px-4 py-2.5 tabular-nums">{money(o.regularMinor, o)}</td>
                      <td className="px-4 py-2.5">{priceType[o.priceType]}</td>
                      <td className="px-4 py-2.5">{shelf[o.stockStatus]}{o.quantitySeen !== null ? ` · ${o.quantitySeen}` : ''}</td>
                      <td className="px-4 py-2.5 text-muted">{source(o)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="divide-y divide-border md:hidden" aria-label={s.historyTitle}>
              {data.observations.map((o) => (
                <li key={o.id} className="px-4 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="font-semibold tabular-nums">{money(o.priceMinor, o)}</span>
                    <span className="text-xs text-muted">{when(o.observedAt)}</span>
                  </div>
                  <p className="text-sm">
                    {[o.store ?? s.storeOnline, priceType[o.priceType] !== '—' ? priceType[o.priceType] : null, o.regularMinor ? `${s.colRegular} ${money(o.regularMinor, o)}` : null].filter(Boolean).join(' · ')}
                  </p>
                  <p className="text-xs text-muted">{source(o)}</p>
                </li>
              ))}
            </ul>
          </Card>
        </>
      ) : null}
    </>
  );
}
