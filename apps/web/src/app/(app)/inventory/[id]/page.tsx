import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AdjustForm, ListingForm, LotForm } from '@/components/forms/inventory-forms';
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
import { adjustStock, saveListing, saveLot, setArchived } from '../actions';

export const metadata: Metadata = { title: 'Inventory lot' };

export default async function LotPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const k = m.inv;
  const notice = resolveNotice((await searchParams).notice, m);
  const biz = ctx.active;

  const data = await withUser(ctx.user, async (sql) => {
    const lot = await sql.one<{
      productId: string; title: string | null; private: boolean; condition: keyof typeof k.conditions; storage: string | null; sku: string | null;
      onHand: number; currency: string; minor: number; unitCost: string; unitBase: string | null; baseMinor: number; rate: string | null; source: string | null;
      receivedAt: Date; archived: boolean; purchaseId: string | null;
    }>(
      `select i.product_id as "productId", p.title, p.owner_business_id is not null as private, i.condition, i.storage_location as storage,
              i.own_sku as sku, i.quantity_on_hand as "onHand", i.currency_code as currency, c.minor_unit as minor, i.unit_cost_minor::text as "unitCost",
              i.unit_cost_base_minor::text as "unitBase", bc.minor_unit as "baseMinor", i.fx_rate_to_base::text as rate, i.fx_source as source,
              i.received_at as "receivedAt", i.is_archived as archived, pl.purchase_id as "purchaseId"
       from inventory_items i join products p on p.id = i.product_id join currencies c on c.code = i.currency_code
       join businesses b on b.id = i.business_id join currencies bc on bc.code = b.base_currency
       left join purchase_lines pl on pl.id = i.purchase_line_id
       where i.id = $1`,
      [id],
    );
    if (!lot) return null;
    const listing = await sql.one<{ id: string; marketplaceId: string; price: string; minor: number; currency: string; qty: number; status: string }>(
      `select bl.id, bl.marketplace_id as "marketplaceId", bl.list_price_minor::text as price, c.minor_unit as minor, bl.currency_code as currency,
              bl.quantity_listed as qty, bl.status
       from business_listings bl join currencies c on c.code = bl.currency_code
       where bl.inventory_item_id = $1 order by bl.updated_at desc limit 1`,
      [id],
    );
    const marketplaces = await sql.query<{ value: string; label: string; currency: string }>(
      `select m.id as value, m.name as label, m.currency_code as currency from business_marketplaces bm join marketplaces m on m.id = bm.marketplace_id
       where bm.business_id = $1 and m.is_active order by bm.is_primary desc, m.name`,
      [biz.businessId],
    );
    const moves = await sql.query<{ id: string; delta: number; reason: keyof typeof k.reasons; note: string | null; at: Date; by: string | null; saleId: string | null }>(
      `select mv.id::text, mv.quantity_delta as delta, mv.reason, mv.note, mv.occurred_at as at, coalesce(u.display_name, u.email::text) as by,
              sl.sale_id as "saleId"
       from inventory_movements mv left join users u on u.id = mv.created_by left join sale_lines sl on sl.id = mv.sale_line_id
       where mv.inventory_item_id = $1 order by mv.occurred_at desc, mv.id desc limit 100`,
      [id],
    );
    return { lot, listing, marketplaces, moves };
  });
  if (!data) notFound();
  const { lot, listing, marketplaces, moves } = data;
  const when = (d: Date) => formatDateTime(d, ctx.locale, biz.timezone);
  const writable = can(ctx, 'inventory.write');
  const decimals = (minor: string, unit: number) => (Number(minor) / 10 ** unit).toFixed(unit);

  return (
    <>
      {notice ? <Alert tone={notice.tone} className="mb-6">{notice.text}</Alert> : null}
      <PageHeader
        title={lot.title ?? m.sourcing.untitled}
        description={`${k.lot} · ${format(k.received, { date: when(lot.receivedAt) })}`}
        actions={
          <>
            <Link href="/inventory" className="text-sm">{m.common.back}</Link>
            {can(ctx, 'sales.write') && lot.onHand > 0 ? <ButtonLink href={`/sales/new?item=${id}`}>{k.recordSale}</ButtonLink> : null}
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader title={k.onHand} actions={lot.archived ? <Badge tone="warning">{k.statusArchived}</Badge> : undefined} />
          <CardBody>
            <DetailList
              items={[
                { term: k.units, detail: <span className="text-lg font-semibold tabular-nums" data-testid="on-hand">{lot.onHand}</span> },
                { term: k.landed, detail: formatMoney(lot.unitCost, lot.currency, lot.minor, ctx.locale) },
                ...(lot.currency !== biz.baseCurrency
                  ? [{ term: format(k.totalBase, { currency: biz.baseCurrency }), detail: lot.unitBase ? formatMoney(lot.unitBase, biz.baseCurrency, lot.baseMinor, ctx.locale) : k.noRate }]
                  : []),
                { term: k.value, detail: lot.unitBase ? formatMoney(BigInt(lot.unitBase) * BigInt(lot.onHand), biz.baseCurrency, lot.baseMinor, ctx.locale) : '—' },
                ...(lot.purchaseId && can(ctx, 'purchases.read') ? [{ term: k.purchase, detail: <Link href={`/inventory/purchases/${lot.purchaseId}`}>{k.viewPurchase}</Link> }] : []),
                { term: m.sourcing.title, detail: lot.private ? <span className="text-muted">{k.privateProduct}</span> : <Link href={`/sourcing/products/${lot.productId}`}>{m.market.open}</Link> },
              ]}
            />
          </CardBody>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader title={k.details} />
          <LotForm action={saveLot} m={m} businessId={biz.businessId} itemId={id} readOnly={!writable} initial={{ storage: lot.storage ?? '', condition: lot.condition, ownSku: lot.sku ?? '' }} />
        </Card>
      </div>

      {writable ? (
        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title={k.listingTitle} description={k.listingHelp} />
            {marketplaces.length ? (
              <ListingForm
                action={saveListing}
                m={m}
                businessId={biz.businessId}
                itemId={id}
                marketplaces={marketplaces}
                initial={{
                  listingId: listing?.id ?? '',
                  marketplaceId: listing?.marketplaceId ?? marketplaces[0]!.value,
                  price: listing ? decimals(listing.price, listing.minor) : '',
                  quantity: String(listing?.qty ?? Math.max(lot.onHand, 1)),
                  status: listing?.status ?? 'active',
                }}
              />
            ) : (
              <CardBody><p className="text-sm text-muted">{m.intel.noMarketplace}</p></CardBody>
            )}
          </Card>
          <Card>
            <CardHeader title={k.adjustTitle} description={k.adjustHelp} />
            <AdjustForm action={adjustStock} m={m} businessId={biz.businessId} itemId={id} />
          </Card>
        </div>
      ) : listing ? (
        <Card className="mt-6">
          <CardHeader title={k.listingTitle} />
          <CardBody className="text-sm">{`${k.listingStatus[listing.status as keyof typeof k.listingStatus]} · ${formatMoney(listing.price, listing.currency, listing.minor, ctx.locale)}`}</CardBody>
        </Card>
      ) : null}

      <Card className="mt-6" aria-labelledby="history-title">
        <CardHeader title={<span id="history-title">{k.history}</span>} />
        <ul className="divide-y divide-border">
          {moves.map((mv) => (
            <li key={mv.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
              <span className={`w-12 font-semibold tabular-nums ${mv.delta < 0 ? 'text-danger' : 'text-success'}`}>{mv.delta > 0 ? `+${mv.delta}` : mv.delta}</span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">
                  {mv.saleId ? <Link href={`/sales/${mv.saleId}`}>{k.reasons[mv.reason]}</Link> : k.reasons[mv.reason]}
                  {mv.note ? <span className="text-muted">{` · ${mv.note}`}</span> : null}
                </p>
                <p className="text-xs text-muted">{[when(mv.at), mv.by].filter(Boolean).join(' · ')}</p>
              </div>
            </li>
          ))}
        </ul>
      </Card>

      {writable ? (
        <form action={setArchived} className="mt-6">
          <input type="hidden" name="businessId" value={biz.businessId} />
          <input type="hidden" name="itemId" value={id} />
          <input type="hidden" name="archived" value={lot.archived ? '0' : '1'} />
          <Button type="submit" variant="ghost">{lot.archived ? k.unarchive : k.archive}</Button>
        </form>
      ) : null}
    </>
  );
}
