import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { DetailList, PageHeader } from '@/components/ui/misc';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { formatDateTime, formatMoney } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';
import { resolveNotice } from '@/lib/notices';

export const metadata: Metadata = { title: 'Purchase' };

export default async function PurchasePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const ctx = await requireOnboarded();
  if (!can(ctx, 'purchases.read')) redirect('/inventory');
  const m = getMessages(ctx.locale);
  const k = m.inv;
  const notice = resolveNotice((await searchParams).notice, m);
  const data = await withUser(ctx.user, async (sql) => {
    const p = await sql.one<{
      at: Date; retailer: string | null; country: string; currency: string; minor: number; subtotal: string; tax: string; shipping: string; discount: string;
      total: string; base: string | null; baseCur: string; baseMinor: number; rate: string | null; rateDate: string | null; source: string | null; orderRef: string | null; notes: string | null;
    }>(
      `select p.purchased_at as at, r.name as retailer, p.country_code as country, p.currency_code as currency, c.minor_unit as minor,
              p.subtotal_minor::text as subtotal, p.tax_minor::text as tax, p.shipping_minor::text as shipping, p.discount_minor::text as discount,
              p.total_minor::text as total, p.total_base_minor::text as base, p.base_currency as "baseCur", bc.minor_unit as "baseMinor",
              p.fx_rate_to_base::text as rate, p.fx_rate_date::text as "rateDate", p.fx_source as source, p.order_ref as "orderRef", p.notes
       from purchases p join currencies c on c.code = p.currency_code join currencies bc on bc.code = p.base_currency
       left join retailers r on r.id = p.retailer_id where p.id = $1`,
      [id],
    );
    if (!p) return null;
    const lines = await sql.query<{ lineId: string; productId: string; title: string | null; qty: number; unit: string; condition: string; itemId: string | null; landed: string | null; storage: string | null }>(
      `select l.id as "lineId", l.product_id as "productId", pr.title, l.quantity as qty, l.unit_cost_minor::text as unit, l.condition,
              i.id as "itemId", i.unit_cost_minor::text as landed, i.storage_location as storage
       from purchase_lines l join products pr on pr.id = l.product_id
       left join inventory_items i on i.purchase_line_id = l.id
       where l.purchase_id = $1 order by l.created_at, l.id`,
      [id],
    );
    return { p, lines };
  });
  if (!data) notFound();
  const { p, lines } = data;
  const money = (v: string, cur = p.currency, unit = p.minor) => formatMoney(v, cur, unit, ctx.locale);
  const rate = (v: string) => v.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return (
    <>
      {notice ? <Alert tone={notice.tone} className="mb-6">{notice.text}</Alert> : null}
      <PageHeader title={`${k.purchase} · ${formatDateTime(p.at, ctx.locale, ctx.active.timezone)}`} description={p.retailer ?? k.retailerOther} actions={<Link href="/inventory/purchases" className="text-sm">{m.common.back}</Link>} />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader title={k.total} actions={<Badge tone="success">{m.reports.actual}</Badge>} />
          <CardBody>
            <DetailList
              items={[
                { term: k.subtotal, detail: money(p.subtotal) },
                { term: k.tax, detail: money(p.tax) },
                { term: k.shipping, detail: money(p.shipping) },
                { term: k.discount, detail: p.discount === '0' ? money(p.discount) : `−${money(p.discount)}` },
                { term: k.total, detail: <span className="font-semibold">{money(p.total)}</span> },
                ...(p.currency !== p.baseCur
                  ? [{
                      term: format(k.totalBase, { currency: p.baseCur }),
                      detail: p.base ? (
                        <span>
                          {money(p.base, p.baseCur, p.baseMinor)}
                          <span className="block text-xs text-muted">
                            {format(k.rateUsed, { rate: rate(p.rate ?? ''), source: k.rateSources[(p.source ?? 'database') as keyof typeof k.rateSources] ?? p.source ?? '', date: p.rateDate ?? '' })}
                          </span>
                        </span>
                      ) : k.noRate,
                    }]
                  : []),
                ...(p.orderRef ? [{ term: k.orderRef, detail: p.orderRef }] : []),
                ...(p.notes ? [{ term: k.notes, detail: p.notes }] : []),
              ]}
            />
          </CardBody>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader title={k.lines} />
          <ul className="divide-y divide-border">
            {lines.map((l) => (
              <li key={l.lineId} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
                <div className="min-w-0 flex-1">
                  {l.itemId ? <Link href={`/inventory/${l.itemId}`} className="font-medium">{l.title ?? m.sourcing.untitled}</Link> : <span className="font-medium">{l.title ?? m.sourcing.untitled}</span>}
                  <p className="text-xs text-muted">{[k.conditions[l.condition as keyof typeof k.conditions], l.storage].filter(Boolean).join(' · ')}</p>
                </div>
                <dl className="grid grid-cols-3 gap-4 text-right text-sm tabular-nums">
                  <div><dt className="text-xs text-muted">{k.quantity}</dt><dd>{l.qty}</dd></div>
                  <div><dt className="text-xs text-muted">{k.unitPrice}</dt><dd>{money(l.unit)}</dd></div>
                  <div><dt className="text-xs text-muted">{k.landed}</dt><dd className="font-semibold">{l.landed ? money(l.landed) : '—'}</dd></div>
                </dl>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
