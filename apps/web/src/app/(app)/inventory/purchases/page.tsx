import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ButtonLink } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { PlusIcon } from '@/components/ui/icons';
import { PageHeader } from '@/components/ui/misc';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { formatDateTime, formatMoney } from '@/lib/format';
import { getMessages } from '@/lib/i18n';

export const metadata: Metadata = { title: 'Purchases' };

export default async function PurchasesPage() {
  const ctx = await requireOnboarded();
  if (!can(ctx, 'purchases.read')) redirect('/inventory');
  const m = getMessages(ctx.locale);
  const k = m.inv;
  const rows = await withUser(ctx.user, (sql) =>
    sql.query<{ id: string; at: Date; retailer: string | null; total: string; currency: string; minor: number; base: string | null; baseCur: string | null; baseMinor: number | null; items: number; units: number }>(
      `select p.id, p.purchased_at as at, r.name as retailer, p.total_minor::text as total, p.currency_code as currency, c.minor_unit as minor,
              p.total_base_minor::text as base, p.base_currency as "baseCur", bc.minor_unit as "baseMinor",
              (select count(*)::int from purchase_lines l where l.purchase_id = p.id) as items,
              (select coalesce(sum(quantity), 0)::int from purchase_lines l where l.purchase_id = p.id) as units
       from purchases p join currencies c on c.code = p.currency_code left join currencies bc on bc.code = p.base_currency
       left join retailers r on r.id = p.retailer_id
       where p.business_id = $1 order by p.purchased_at desc limit 200`,
      [ctx.active.businessId],
    ),
  );
  const money = (v: string, cur: string, unit: number) => formatMoney(v, cur, unit, ctx.locale);
  return (
    <>
      <PageHeader
        title={k.purchasesTitle}
        actions={can(ctx, 'purchases.write') ? <ButtonLink href="/inventory/purchases/new"><PlusIcon className="size-4" />{k.recordPurchase}</ButtonLink> : undefined}
      />
      <Card>
        <CardHeader title={k.purchasesTitle} />
        {rows.length ? (
          <ul className="divide-y divide-border">
            {rows.map((r) => (
              <li key={r.id}>
                <Link href={`/inventory/purchases/${r.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 text-foreground no-underline hover:bg-surface-muted hover:no-underline sm:px-6">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{formatDateTime(r.at, ctx.locale, ctx.active.timezone)}</p>
                    <p className="text-xs text-muted">{[r.retailer ?? k.retailerOther, `${r.units} ${k.units.toLowerCase()}`].join(' · ')}</p>
                  </div>
                  <div className="text-right tabular-nums">
                    <p className="font-semibold">{money(r.total, r.currency, r.minor)}</p>
                    {r.currency !== r.baseCur ? <p className="text-xs text-muted">{r.base && r.baseCur ? money(r.base, r.baseCur, r.baseMinor ?? 2) : k.noRate}</p> : null}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <CardBody><p className="text-sm text-muted">{k.purchasesEmpty}</p></CardBody>
        )}
      </Card>
    </>
  );
}
