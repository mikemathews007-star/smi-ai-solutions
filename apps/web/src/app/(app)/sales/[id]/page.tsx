import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { DetailList, PageHeader } from '@/components/ui/misc';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { formatDateTime, formatMoney } from '@/lib/format';
import { roiBps } from '@/lib/inventory';
import { format, getMessages } from '@/lib/i18n';
import { resolveNotice } from '@/lib/notices';
import { deleteSale } from '../actions';

export const metadata: Metadata = { title: 'Sale' };

export default async function SalePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const k = m.salesMod;
  const notice = resolveNotice((await searchParams).notice, m);
  const data = await withUser(ctx.user, async (sql) => {
    const s = await sql.one<{
      at: Date; channel: keyof typeof k.channels; marketplace: string | null; orderId: string | null; currency: string; minor: number;
      subtotal: string; shipCharged: string; mkFees: string; payFees: string; shipCost: string; other: string; refunds: string; net: string;
      netBase: string | null; baseCur: string; baseMinor: number; rate: string | null; source: string | null; cogs: string | null; profit: string | null;
      incomplete: boolean; notes: string | null; by: string | null;
    }>(
      `select s.sold_at as at, s.channel, mk.name as marketplace, s.external_order_id as "orderId", s.currency_code as currency, c.minor_unit as minor,
              s.item_subtotal_minor::text as subtotal, s.shipping_charged_minor::text as "shipCharged", s.marketplace_fees_minor::text as "mkFees",
              s.payment_fees_minor::text as "payFees", s.shipping_cost_minor::text as "shipCost", s.other_costs_minor::text as other,
              s.refunds_minor::text as refunds, s.net_proceeds_minor::text as net, s.net_proceeds_base_minor::text as "netBase",
              s.base_currency as "baseCur", bc.minor_unit as "baseMinor", s.fx_rate_to_base::text as rate, s.fx_source as source,
              sp.cogs_base_minor::text as cogs, sp.profit_base_minor::text as profit, sp.cogs_incomplete as incomplete, s.notes,
              coalesce(u.display_name, u.email::text) as by
       from sales s join currencies c on c.code = s.currency_code join currencies bc on bc.code = s.base_currency
       join sale_profit sp on sp.sale_id = s.id left join marketplaces mk on mk.id = s.marketplace_id left join users u on u.id = s.created_by
       where s.id = $1`,
      [id],
    );
    if (!s) return null;
    const lines = await sql.query<{ productId: string; title: string | null; qty: number; unit: string; itemId: string | null; cogs: string | null }>(
      `select l.product_id as "productId", p.title, l.quantity as qty, l.unit_price_minor::text as unit, l.inventory_item_id as "itemId", l.cogs_base_minor::text as cogs
       from sale_lines l join products p on p.id = l.product_id where l.sale_id = $1`,
      [id],
    );
    return { s, lines };
  });
  if (!data) notFound();
  const { s, lines } = data;
  const money = (v: string | bigint, cur = s.currency, unit = s.minor) => formatMoney(v, cur, unit, ctx.locale);
  const base = (v: string | bigint) => money(v, s.baseCur, s.baseMinor);
  const neg = (v: string) => (v === '0' ? money(v) : `−${money(v)}`);
  const complete = !s.incomplete && s.profit !== null && s.cogs !== null;
  const noCost = lines.some((l) => !l.itemId) || !lines.length;
  const roi = complete ? roiBps(BigInt(s.profit!), BigInt(s.cogs!)) : null;
  return (
    <>
      {notice ? <Alert tone={notice.tone} className="mb-6">{notice.text}</Alert> : null}
      <PageHeader
        title={`${k.sale} · ${formatDateTime(s.at, ctx.locale, ctx.active.timezone)}`}
        description={[s.marketplace ?? k.channels[s.channel], s.orderId, s.by].filter(Boolean).join(' · ')}
        actions={<Link href="/sales" className="text-sm">{m.common.back}</Link>}
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card data-results="actual">
          <CardHeader title={k.realized} actions={<Badge tone={complete ? 'success' : 'warning'}>{complete ? k.actualBadge : k.incomplete}</Badge>} />
          <CardBody>
            {complete ? (
              <DetailList
                items={[
                  { term: k.net, detail: base(s.netBase!) },
                  { term: k.cogs, detail: `−${base(s.cogs!)}` },
                  { term: k.realized, detail: <span className={`text-lg font-semibold ${BigInt(s.profit!) < 0n ? 'text-danger' : ''}`} data-testid="realized">{base(s.profit!)}</span> },
                  { term: k.realizedRoi, detail: roi === null ? '—' : `${(roi / 100).toFixed(2)}%` },
                ]}
              />
            ) : (
              <p className="text-sm">{noCost ? k.incompleteNoCost : format(k.incompleteNoRate, { currency: s.baseCur })}</p>
            )}
            <p className="mt-3 text-xs text-muted">{k.actualNote}</p>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title={k.breakdown} />
          <CardBody>
            <DetailList
              items={[
                { term: k.itemSubtotal, detail: money(s.subtotal) },
                { term: k.shippingCharged, detail: money(s.shipCharged) },
                { term: k.marketplaceFees, detail: neg(s.mkFees) },
                { term: k.paymentFees, detail: neg(s.payFees) },
                { term: k.shippingCost, detail: neg(s.shipCost) },
                { term: k.otherCosts, detail: neg(s.other) },
                ...(s.refunds !== '0' ? [{ term: k.refunds, detail: neg(s.refunds) }] : []),
                { term: k.net, detail: <span className="font-semibold">{money(s.net)}</span> },
                ...(s.currency !== s.baseCur && s.rate
                  ? [{ term: format(k.convertedAt, { currency: s.baseCur, rate: s.rate.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''), source: m.inv.rateSources[(s.source ?? 'database') as keyof typeof m.inv.rateSources] ?? s.source ?? '' }), detail: s.netBase ? base(s.netBase) : '—' }]
                  : []),
                ...(s.notes ? [{ term: k.notes, detail: s.notes }] : []),
              ]}
            />
          </CardBody>
        </Card>
      </div>
      <Card className="mt-6">
        <CardHeader title={k.product} />
        <ul className="divide-y divide-border">
          {lines.map((l) => (
            <li key={`${l.productId}${l.itemId}`} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
              <div className="min-w-0 flex-1">
                {l.itemId ? <Link href={`/inventory/${l.itemId}`} className="font-medium">{l.title ?? m.sourcing.untitled}</Link> : <span className="font-medium">{l.title ?? m.sourcing.untitled}</span>}
                <p className="text-xs text-muted">{`${l.qty} × ${money(l.unit)}`}</p>
              </div>
              <span className="text-sm tabular-nums">{l.cogs ? `${k.cogs}: ${base(l.cogs)}` : '—'}</span>
            </li>
          ))}
        </ul>
      </Card>
      {can(ctx, 'sales.write') ? (
        <form action={deleteSale} className="mt-6">
          <input type="hidden" name="businessId" value={ctx.active.businessId} />
          <input type="hidden" name="saleId" value={id} />
          <Button type="submit" variant="ghost">{k.delete}</Button>
        </form>
      ) : null}
    </>
  );
}
