import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { DiscoveryForm } from '@/components/forms/intel-forms';
import { ProvenanceBadge } from '@/components/sourcing/badges';
import { Alert } from '@/components/ui/alert';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { DetailList, PageHeader } from '@/components/ui/misc';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { formatDateTime, formatMoney } from '@/lib/format';
import { getMessages } from '@/lib/i18n';
import { submitDiscovery } from '../../intel-actions';

export const metadata: Metadata = { title: 'Submit a discovery' };

export default async function NewDiscoveryPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const k = m.intel;
  const s = m.sourcing;
  const id = (await searchParams).observation ?? '';
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  if (!can(ctx, 'sourcing.write')) redirect('/sourcing/opportunities');

  const data = await withUser(ctx.user, async (sql) => {
    const o = await sql.one<{
      productId: string; title: string | null; category: string | null; retailer: string; store: string | null; storeNumber: string | null;
      price: string; currency: string; minor: number; observedAt: Date; stockStatus: string; quantitySeen: number | null; sourceType: string;
      discoveryId: string | null;
    }>(
      `select p.product_id as "productId", pr.title, pr.category_slug as category, r.name as retailer, l.name as store,
              l.external_store_id as "storeNumber", p.price_minor::text as price, p.currency_code as currency, c.minor_unit as minor,
              p.observed_at as "observedAt", p.stock_status as "stockStatus", p.quantity_seen as "quantitySeen", p.source_type as "sourceType",
              d.id as "discoveryId"
       from product_prices p join products pr on pr.id = p.product_id join retailers r on r.id = p.retailer_id
       join currencies c on c.code = p.currency_code left join retail_locations l on l.id = p.retail_location_id
       left join discoveries d on d.price_observation_id = p.id
       where p.id = $1 and p.business_id = $2`,
      [id, ctx.active.businessId],
    );
    const marketplaces = await sql.query<{ value: string; label: string; currency: string; primary: boolean }>(
      `select m.id as value, m.name as label, m.currency_code as currency, bm.is_primary as primary
       from business_marketplaces bm join marketplaces m on m.id = bm.marketplace_id
       where bm.business_id = $1 and m.is_active order by bm.is_primary desc, m.name`,
      [ctx.active.businessId],
    );
    const categories = await sql.query<{ slug: string }>('select slug from product_categories order by sort_order');
    return { o, marketplaces, categories };
  });
  const o = data.o;
  if (!o) notFound();
  if (o.discoveryId) redirect(`/sourcing/discoveries/${o.discoveryId}`);
  const shelf = { in_stock: s.shelfInStock, limited: s.shelfLimited, out_of_stock: s.shelfOut, unknown: '—' } as Record<string, string>;
  const eligible = o.sourceType === 'user_submitted' || o.sourceType === 'receipt';

  return (
    <>
      <PageHeader title={k.shareTitle} description={k.shareSubtitle} actions={<Link href={`/sourcing/products/${o.productId}`} className="text-sm">{m.common.back}</Link>} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-1">
          <CardHeader title={k.shareEvidence} description={o.title ?? s.untitled} actions={<ProvenanceBadge kind="user_submitted" m={m} />} />
          <CardBody>
            <DetailList
              items={[
                { term: k.retailer, detail: o.retailer },
                { term: m.sourcing.colStore, detail: o.store ? `${o.store}${o.storeNumber ? ` #${o.storeNumber}` : ''}` : k.online },
                { term: k.buy, detail: formatMoney(o.price, o.currency, o.minor, ctx.locale) },
                { term: m.sourcing.colShelf, detail: `${shelf[o.stockStatus] ?? '—'}${o.quantitySeen !== null ? ` · ${o.quantitySeen}` : ''}` },
                { term: m.sourcing.colWhen, detail: formatDateTime(o.observedAt, ctx.locale, ctx.active.timezone) },
              ]}
            />
          </CardBody>
        </Card>
        <Card className="lg:col-span-2">
          {eligible ? (
            <DiscoveryForm
              action={submitDiscovery}
              m={m}
              businessId={ctx.active.businessId}
              observationId={id}
              marketplaces={data.marketplaces}
              categories={data.categories.map((c) => ({ value: c.slug, label: k.categories[c.slug as keyof typeof k.categories] ?? c.slug }))}
              defaults={{ marketplaceId: data.marketplaces[0]?.value ?? '', category: o.category ?? '' }}
            />
          ) : (
            <CardBody><Alert tone="info">{k.errors.observation}</Alert></CardBody>
          )}
        </Card>
      </div>
    </>
  );
}
