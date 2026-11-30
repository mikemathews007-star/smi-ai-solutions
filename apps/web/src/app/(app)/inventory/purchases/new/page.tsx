import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { PurchaseForm } from '@/components/forms/inventory-forms';
import { Card } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/misc';
import { ratesInto } from '@/lib/business-data';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { getMessages } from '@/lib/i18n';
import { buildOptions } from '@/lib/options';
import { getReferenceData } from '@/lib/reference';
import { utcToZonedLocal } from '@/lib/time';
import { recordPurchase } from '../../actions';

export const metadata: Metadata = { title: 'Record a purchase' };

export default async function NewPurchasePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireOnboarded();
  if (!can(ctx, 'purchases.write') || !can(ctx, 'inventory.write')) redirect('/inventory');
  const m = getMessages(ctx.locale);
  const k = m.inv;
  const productId = (await searchParams).product ?? '';
  const options = buildOptions(await getReferenceData(), ctx.locale, m);
  const data = await withUser(ctx.user, async (sql) => ({
    retailers: await sql.query<{ value: string; label: string }>('select id as value, name as label from retailers order by name'),
    rates: await ratesInto(sql, ctx.active.baseCurrency),
    product: /^[0-9a-f-]{36}$/.test(productId)
      ? await sql.one<{ id: string; title: string }>("select id, coalesce(title, '') as title from products where id = $1", [productId])
      : null,
  }));
  return (
    <>
      <PageHeader title={k.newTitle} description={k.newSubtitle} actions={<Link href="/inventory" className="text-sm">{m.common.back}</Link>} />
      <Card>
        <PurchaseForm
          action={recordPurchase}
          m={m}
          businessId={ctx.active.businessId}
          base={ctx.active.baseCurrency}
          countries={options.countries}
          currencies={options.currencies}
          retailers={data.retailers}
          rates={data.rates}
          product={data.product ?? null}
          defaults={{ purchasedAt: utcToZonedLocal(new Date(), ctx.active.timezone), country: ctx.active.homeCountry, currency: ctx.active.baseCurrency }}
        />
      </Card>
    </>
  );
}
