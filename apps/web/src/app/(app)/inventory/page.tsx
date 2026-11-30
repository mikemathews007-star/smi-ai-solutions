import type { Metadata } from 'next';
import Link from 'next/link';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { ButtonLink, buttonClasses } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { controlClasses } from '@/components/ui/field';
import { BoxIcon, PlusIcon } from '@/components/ui/icons';
import { EmptyState, PageHeader } from '@/components/ui/misc';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { formatMoney } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';

export const metadata: Metadata = { title: 'Inventory' };

interface Lot {
  id: string;
  title: string | null;
  condition: keyof ReturnType<typeof getMessages>['inv']['conditions'];
  storage: string | null;
  sku: string | null;
  onHand: number;
  currency: string;
  minor: number;
  unitCost: string;
  valueBase: string | null;
  receivedAt: Date;
  archived: boolean;
  listing: 'draft' | 'active' | 'ended' | 'sold_out' | null;
  listPrice: string | null;
  listCurrency: string | null;
  listMinor: number | null;
}

const STATUSES = ['in_stock', 'sold_out', 'archived', 'all'] as const;
const LISTINGS = ['', 'none', 'active', 'draft', 'ended', 'sold_out'] as const;

export default async function InventoryPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const k = m.inv;
  const sp = await searchParams;
  const status = (STATUSES as readonly string[]).includes(sp.status ?? '') ? (sp.status as (typeof STATUSES)[number]) : 'in_stock';
  const listing = (LISTINGS as readonly string[]).includes(sp.listing ?? '') ? ((sp.listing ?? '') as (typeof LISTINGS)[number]) : '';
  const location = (sp.location ?? '').trim().slice(0, 100);
  const q = (sp.q ?? '').trim().slice(0, 100);
  const biz = ctx.active;
  const esc = (v: string) => `%${v.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;

  const data = await withUser(ctx.user, async (sql) => {
    const lots = await sql.query<Lot>(
      `select i.id, p.title, i.condition, i.storage_location as storage, i.own_sku as sku, i.quantity_on_hand as "onHand",
              i.currency_code as currency, c.minor_unit as minor, i.unit_cost_minor::text as "unitCost",
              (i.quantity_on_hand * i.unit_cost_base_minor)::text as "valueBase", i.received_at as "receivedAt", i.is_archived as archived,
              bl.status as listing, bl.list_price_minor::text as "listPrice", bl.currency_code as "listCurrency", lc.minor_unit as "listMinor"
       from inventory_items i join products p on p.id = i.product_id join currencies c on c.code = i.currency_code
       left join lateral (select * from business_listings b where b.inventory_item_id = i.id order by b.updated_at desc limit 1) bl on true
       left join currencies lc on lc.code = bl.currency_code
       where i.business_id = $1
         and case $2 when 'in_stock' then i.quantity_on_hand > 0 and not i.is_archived
                     when 'sold_out' then i.quantity_on_hand = 0 and not i.is_archived
                     when 'archived' then i.is_archived else true end
         and ($3 = '' or ($3 = 'none' and bl.id is null) or bl.status::text = $3)
         and ($4 = '' or i.storage_location ilike $5)
         and ($6 = '' or p.title ilike $7 or i.own_sku ilike $7)
       order by i.received_at desc limit 300`,
      [biz.businessId, status, listing, location, esc(location), q, esc(q)],
    );
    // Totals over ALL matching lots, not just the rows shown (QA-06).
    const totals = (await sql.one<{ lots: number; units: number; value: string; missing: number }>(
      `select count(*)::int as lots, coalesce(sum(i.quantity_on_hand), 0)::int as units,
              coalesce(sum(i.quantity_on_hand * i.unit_cost_base_minor) filter (where i.base_currency = $8), 0)::text as value,
              count(*) filter (where i.quantity_on_hand > 0 and (i.unit_cost_base_minor is null or i.base_currency is distinct from $8))::int as missing
       from inventory_items i join products p on p.id = i.product_id
       left join lateral (select * from business_listings b where b.inventory_item_id = i.id order by b.updated_at desc limit 1) bl on true
       where i.business_id = $1
         and case $2 when 'in_stock' then i.quantity_on_hand > 0 and not i.is_archived
                     when 'sold_out' then i.quantity_on_hand = 0 and not i.is_archived
                     when 'archived' then i.is_archived else true end
         and ($3 = '' or ($3 = 'none' and bl.id is null) or bl.status::text = $3)
         and ($4 = '' or i.storage_location ilike $5)
         and ($6 = '' or p.title ilike $7 or i.own_sku ilike $7)`,
      [biz.businessId, status, listing, location, esc(location), q, esc(q), biz.baseCurrency],
    ))!;
    const locations = await sql.query<{ loc: string }>(
      `select distinct storage_location as loc from inventory_items where business_id = $1 and storage_location is not null order by 1 limit 100`,
      [biz.businessId],
    );
    const base = await sql.one<{ minor: number }>('select minor_unit as minor from currencies where code = $1', [biz.baseCurrency]);
    return { lots, totals, locations, baseMinor: base?.minor ?? 2 };
  });

  const money = (v: string | bigint, cur: string, unit: number) => formatMoney(v, cur, unit, ctx.locale);
  const units = data.totals.units;
  const value = BigInt(data.totals.value);
  const missing = data.totals.missing;
  const canBuy = can(ctx, 'purchases.write') && can(ctx, 'inventory.write');
  const now = Date.now();
  const select = (name: string, label: string, value: string, options: Array<[string, string]>) => (
    <div className="min-w-0">
      <label htmlFor={`f-${name}`} className="mb-1.5 block text-sm font-medium">{label}</label>
      <select id={`f-${name}`} name={name} defaultValue={value} className={`${controlClasses} h-11 w-full min-w-0 truncate`}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );

  return (
    <>
      <PageHeader
        title={k.title}
        description={k.subtitle}
        actions={canBuy ? <ButtonLink href="/inventory/purchases/new"><PlusIcon className="size-4" />{k.recordPurchase}</ButtonLink> : undefined}
      />

      <Card className="mb-6">
        <form method="get" role="search" aria-label={k.filterSearch}>
          <CardBody className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {select('status', k.filterStatus, status, [['in_stock', k.statusInStock], ['sold_out', k.statusSoldOut], ['archived', k.statusArchived], ['all', k.statusAll]])}
            {select('listing', k.filterListing, listing, [['', k.listingAny], ['none', k.listingNone], ['active', k.listingStatus.active], ['draft', k.listingStatus.draft], ['ended', k.listingStatus.ended], ['sold_out', k.listingStatus.sold_out]])}
            {select('location', k.filterLocation, location, [['', k.listingAny], ...data.locations.map((l) => [l.loc, l.loc] as [string, string])])}
            <div className="min-w-0">
              <label htmlFor="f-q" className="mb-1.5 block text-sm font-medium">{k.filterSearch}</label>
              <input id="f-q" name="q" type="search" defaultValue={q} className={`${controlClasses} h-11 w-full`} />
            </div>
            <div className="flex items-end">
              <button type="submit" className={buttonClasses({ variant: 'secondary', block: true })}>{k.apply}</button>
            </div>
          </CardBody>
        </form>
      </Card>

      {data.totals.lots > data.lots.length ? <Alert tone="info" className="mb-4">{format(k.truncated, { shown: data.lots.length, total: data.totals.lots })}</Alert> : null}
      {missing ? <Alert tone="warning" className="mb-4">{format(k.missingRate, { count: missing, currency: biz.baseCurrency })}</Alert> : null}

      <Card>
        <CardHeader
          title={k.tabStock}
          description={data.totals.lots ? format(k.summary, { units, lots: data.totals.lots, value: money(value, biz.baseCurrency, data.baseMinor) }) : undefined}
        />
        {data.lots.length ? (
          <ul className="divide-y divide-border" data-testid="lots">
            {data.lots.map((l) => {
              const days = Math.floor((now - l.receivedAt.getTime()) / 86_400_000);
              return (
                <li key={l.id} data-lot={l.id}>
                  <Link href={`/inventory/${l.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-foreground no-underline hover:bg-surface-muted hover:no-underline sm:px-6">
                    <div className="min-w-0 flex-1 basis-60">
                      <p className="truncate font-medium">{l.title ?? m.sourcing.untitled}</p>
                      <p className="truncate text-xs text-muted">
                        {[k.conditions[l.condition], l.storage, l.sku, format(k.age, { days })].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={l.listing === 'active' ? 'primary' : l.listing === 'sold_out' ? 'success' : 'neutral'}>
                        {k.listingStatus[l.listing ?? 'none']}{l.listing === 'active' && l.listPrice && l.listCurrency ? ` · ${money(l.listPrice, l.listCurrency, l.listMinor ?? 2)}` : ''}
                      </Badge>
                      {l.archived ? <Badge tone="warning">{k.statusArchived}</Badge> : null}
                    </div>
                    <dl className="grid grid-cols-3 gap-4 text-right text-sm tabular-nums">
                      <div><dt className="text-xs text-muted">{k.units}</dt><dd className="font-semibold">{l.onHand}</dd></div>
                      <div><dt className="text-xs text-muted">{k.unitCost}</dt><dd>{money(l.unitCost, l.currency, l.minor)}</dd></div>
                      <div><dt className="text-xs text-muted">{k.value}</dt><dd className="font-semibold">{l.valueBase !== null ? money(l.valueBase, biz.baseCurrency, data.baseMinor) : '—'}</dd></div>
                    </dl>
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : (
          <CardBody>
            <EmptyState
              icon={<BoxIcon />}
              title={status === 'in_stock' && !listing && !location && !q ? k.empty : k.noMatches}
              description={status === 'in_stock' && !listing && !location && !q ? k.emptyBody : undefined}
              action={canBuy ? <ButtonLink href="/inventory/purchases/new">{k.recordPurchase}</ButtonLink> : undefined}
            />
          </CardBody>
        )}
      </Card>
    </>
  );
}
