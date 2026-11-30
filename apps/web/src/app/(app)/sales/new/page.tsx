import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { SaleForm } from '@/components/forms/inventory-forms';
import { Card, CardBody } from '@/components/ui/card';
import { ButtonLink } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/misc';
import { ratesInto } from '@/lib/business-data';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { formatMoney } from '@/lib/format';
import { getMessages } from '@/lib/i18n';
import { buildOptions } from '@/lib/options';
import { getReferenceData } from '@/lib/reference';
import { utcToZonedLocal } from '@/lib/time';
import { recordSale } from '../actions';

export const metadata: Metadata = { title: 'Record a sale' };

export default async function NewSalePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireOnboarded();
  if (!can(ctx, 'sales.write')) redirect('/sales');
  const m = getMessages(ctx.locale);
  const k = m.salesMod;
  const item = (await searchParams).item ?? '';
  const options = buildOptions(await getReferenceData(), ctx.locale, m);
  const data = await withUser(ctx.user, async (sql) => ({
    lots: await sql.query<{ id: string; title: string | null; onHand: number; storage: string | null; condition: string; unit: string; currency: string; minor: number }>(
      `select i.id, p.title, i.quantity_on_hand as "onHand", i.storage_location as storage, i.condition, i.unit_cost_minor::text as unit,
              i.currency_code as currency, c.minor_unit as minor
       from inventory_items i join products p on p.id = i.product_id join currencies c on c.code = i.currency_code
       where i.business_id = $1 and i.quantity_on_hand > 0 and not i.is_archived order by p.title nulls last, i.received_at`,
      [ctx.active.businessId],
    ),
    marketplaces: await sql.query<{ value: string; label: string; currency: string }>(
      `select m.id as value, m.name as label, m.currency_code as currency from business_marketplaces bm join marketplaces m on m.id = bm.marketplace_id
       where bm.business_id = $1 and m.is_active order by bm.is_primary desc, m.name`,
      [ctx.active.businessId],
    ),
    rates: await ratesInto(sql, ctx.active.baseCurrency),
  }));
  const k2 = m.inv;
  const lots = data.lots.map((l) => ({
    value: l.id,
    label: `${l.title ?? m.sourcing.untitled} · ${k2.conditions[l.condition as keyof typeof k2.conditions]} · ${l.onHand} × ${formatMoney(l.unit, l.currency, l.minor, ctx.locale)}${l.storage ? ` · ${l.storage}` : ''}`,
  }));
  return (
    <>
      <PageHeader title={k.newTitle} description={k.newSubtitle} actions={<Link href="/sales" className="text-sm">{m.common.back}</Link>} />
      <Card>
        {lots.length ? (
          <SaleForm
            action={recordSale}
            m={m}
            businessId={ctx.active.businessId}
            base={ctx.active.baseCurrency}
            lots={lots}
            marketplaces={data.marketplaces}
            currencies={options.currencies}
            rates={data.rates}
            defaults={{
              itemId: lots.some((l) => l.value === item) ? item : lots[0]!.value,
              soldAt: utcToZonedLocal(new Date(), ctx.active.timezone),
              marketplaceId: data.marketplaces[0]?.value ?? '',
              currency: data.marketplaces[0]?.currency ?? ctx.active.baseCurrency,
            }}
          />
        ) : (
          <CardBody className="space-y-3">
            <p className="text-sm text-muted">{k.noStock}</p>
            {can(ctx, 'purchases.write') ? <ButtonLink href="/inventory/purchases/new">{k2.recordPurchase}</ButtonLink> : null}
          </CardBody>
        )}
      </Card>
    </>
  );
}
