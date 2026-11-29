import { parseDecimal } from '@platform/profit';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { DetailList, PageHeader } from '@/components/ui/misc';
import type { CalcFormState } from '@/lib/calculator-form';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { formatDateTime, formatMoney } from '@/lib/format';
import { format, getMessages } from '@/lib/i18n';
import { deleteCalculation } from '../actions';

export const metadata: Metadata = { title: 'Saved calculation' };

interface Outputs {
  revenue: string;
  costOfGoods: string;
  sellingExpenses: string;
  grossProfit: string;
  netProfit: string;
  marginBps: number | null;
  roiBps: number | null;
  breakEvenSellingPrice: { amount: string; currency: string } | null;
  maxPurchasePrice: { amount: string; currency: string } | null;
  lines: Array<{ key: string; label: string | null; category: string; original: { amount: string; currency: string }; converted: string; rate: string | null }>;
  sensitivity: { prices: string[]; shippingCosts: string[]; net: string[][] };
}

export default async function SavedCalculationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const c = m.calc;
  const biz = ctx.active;

  const data = await withUser(ctx.user, async (sql) => {
    const calc = await sql.one<{
      name: string; productId: string | null; productTitle: string | null; version: string; currency: string; inputs: CalcFormState;
      fx: Array<{ from: string; to: string; rate: string; rateDate: string | null; source: string; provider?: string | null }>;
      outputs: Outputs; createdAt: Date; createdBy: string | null;
    }>(
      `select p.name, p.product_id as "productId", pr.title as "productTitle", p.calc_version as version, p.result_currency as currency,
              p.inputs, p.fx_snapshot as fx, p.outputs, p.created_at as "createdAt", coalesce(u.display_name, u.email::text) as "createdBy"
       from profit_calculations p left join products pr on pr.id = p.product_id left join users u on u.id = p.created_by
       where p.id = $1`,
      [id],
    );
    if (!calc) return null;
    const actual = calc.productId
      ? await sql.query<{ currency: string; units: number; net: string; sales: number; minor: number }>(
          `select s.currency_code as currency, sum(l.quantity)::int as units, sum(s.net_proceeds_minor)::text as net,
                  count(distinct s.id)::int as sales, c.minor_unit as minor
           from sales s join sale_lines l on l.sale_id = s.id join currencies c on c.code = s.currency_code
           where s.business_id = $1 and l.product_id = $2
             and (select count(*) from sale_lines x where x.sale_id = s.id) = 1
           group by s.currency_code, c.minor_unit`,
          [biz.businessId, calc.productId],
        )
      : [];
    const minors = await sql.query<{ code: string; minor: number }>('select code, minor_unit as minor from currencies');
    return { calc, actual, minor: Object.fromEntries(minors.map((x) => [x.code, x.minor])) };
  });
  if (!data) notFound();
  const { calc, actual } = data;
  const mu = (cur: string) => data.minor[cur] ?? 2;
  const money = (amount: string | bigint, cur: string) =>
    formatMoney(typeof amount === 'bigint' ? amount : (parseDecimal(amount, mu(cur)) ?? 0n), cur, mu(cur), ctx.locale);
  const o = calc.outputs;
  const R = calc.currency;
  const pct = (b: number | null) => (b === null ? '—' : `${(b / 100).toFixed(2)}%`);
  const s = calc.inputs;
  const toMinor = (v: string, cur: string) => parseDecimal(v, mu(cur)) ?? 0n;
  const projectedProceeds = toMinor(o.revenue, R) - toMinor(o.sellingExpenses, R);

  return (
    <>
      <PageHeader
        title={calc.name}
        description={`${format(c.savedOn, { time: formatDateTime(calc.createdAt, ctx.locale, biz.timezone) })}${calc.createdBy ? ` · ${calc.createdBy}` : ''} · ${format(c.version, { version: calc.version })}`}
        actions={
          <>
            <Link href="/calculator" className="text-sm">{m.common.back}</Link>
            {can(ctx, 'sourcing.write') ? (
              <form action={deleteCalculation}>
                <input type="hidden" name="id" value={id} />
                <Button type="submit" variant="ghost" size="sm">{c.delete}</Button>
              </form>
            ) : null}
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card data-results="estimate">
          <CardHeader title={c.projected} description={c.projectedNote} actions={<Badge tone="warning">{c.projected}</Badge>} />
          <CardBody>
            <DetailList
              items={[
                { term: c.net, detail: money(o.netProfit, R) },
                { term: c.gross, detail: money(o.grossProfit, R) },
                { term: c.sellingExpenses, detail: money(o.sellingExpenses, R) },
                { term: c.margin, detail: pct(o.marginBps) },
                { term: c.roi, detail: pct(o.roiBps) },
                { term: c.breakEven, detail: o.breakEvenSellingPrice ? money(o.breakEvenSellingPrice.amount, o.breakEvenSellingPrice.currency) : c.breakEvenNone },
                { term: c.maxBuy, detail: o.maxPurchasePrice ? money(o.maxPurchasePrice.amount, o.maxPurchasePrice.currency) : c.maxBuyNone },
              ]}
            />
          </CardBody>
        </Card>

        <Card data-results="actual">
          <CardHeader title={c.actual} description={calc.productId ? `${c.actualSales}: ${calc.productTitle ?? m.sourcing.untitled}` : undefined} actions={<Badge tone="success">{c.actual}</Badge>} />
          <CardBody className="space-y-3 text-sm">
            {actual.length ? (
              actual.map((a) => (
                <DetailList
                  key={a.currency}
                  items={[
                    { term: c.actualProceeds, detail: `${money(BigInt(a.net) / BigInt(Math.max(1, a.units)), a.currency)} · ${format(c.actualCount, { sales: a.sales, units: a.units })}` },
                    { term: c.projectedProceeds, detail: money(projectedProceeds, R) },
                  ]}
                />
              ))
            ) : (
              <p className="text-muted">{c.actualNone}</p>
            )}
            <p className="text-xs text-muted">{c.actualNote}</p>
          </CardBody>
        </Card>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title={c.detailInputs} />
          <CardBody>
            <DetailList
              items={[
                { term: c.purchasePrice, detail: `${s.purchaseAmount} ${s.purchaseCurrency}` },
                { term: c.salesTax, detail: s.taxMode === 'none' || !s.taxValue ? '—' : s.taxMode === 'rate' ? `${s.taxValue}%` : `${s.taxValue} ${s.purchaseCurrency}` },
                { term: c.importDuty, detail: s.dutyMode === 'none' || !s.dutyValue ? '—' : s.dutyMode === 'rate' ? `${s.dutyValue}%` : `${s.dutyValue} ${s.dutyCurrency}` },
                { term: c.sellingPrice, detail: `${s.sellingAmount} ${s.sellingCurrency}` },
                { term: c.shippingCharged, detail: s.shippingCharged ? `${s.shippingCharged} ${s.sellingCurrency}` : '—' },
                { term: c.marketplaceFee, detail: `${s.mkRate || '0'}%${s.mkFixed ? ` + ${s.mkFixed} ${s.sellingCurrency}` : ''}` },
                { term: c.paymentFee, detail: `${s.payRate || '0'}%${s.payFixed ? ` + ${s.payFixed} ${s.sellingCurrency}` : ''}` },
                { term: c.shippingCost, detail: s.shippingCost ? `${s.shippingCost} ${s.shippingCurrency}` : '—' },
                { term: c.packaging, detail: s.packaging ? `${s.packaging} ${s.packagingCurrency}` : '—' },
                { term: c.purchaseFx, detail: `${s.purchaseFx || '0'}%` },
                { term: c.payoutFx, detail: `${s.payoutFx || '0'}%` },
                ...s.others.filter((x) => x.amount).map((x) => ({ term: x.label || c.other, detail: `${x.amount} ${x.currency}` })),
                { term: c.targetRoi, detail: s.targetRoi ? `${s.targetRoi}%` : '—' },
                { term: c.targetMargin, detail: s.targetMargin ? `${s.targetMargin}%` : '—' },
              ]}
            />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title={c.detailRates} />
          <CardBody className="text-sm">
            {calc.fx.length ? (
              <ul className="space-y-2">
                {calc.fx.map((r) => (
                  <li key={r.from} data-rate={r.from}>
                    <span className="font-medium tabular-nums">{`1 ${r.from} = ${r.rate} ${r.to}`}</span>
                    <span className="block text-xs text-muted">
                      {r.source === 'database' && r.rateDate ? format(c.rateFromDb, { provider: (r.provider ?? '').toUpperCase(), date: r.rateDate }) : c.rateUser}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted">{c.noRates}</p>
            )}
          </CardBody>
          <CardBody className="border-t border-border text-sm">
            <p className="mb-2 font-medium">{c.breakdown}</p>
            <ul className="space-y-1">
              {o.lines.map((l, i) => (
                <li key={`${l.key}${i}`} className="flex justify-between gap-3">
                  <span>
                    {l.label ?? c.lines[l.key as keyof typeof c.lines]}
                    <span className="block text-xs text-muted">{`${money(l.original.amount, l.original.currency)}${l.rate ? ` × ${l.rate}` : ''}`}</span>
                  </span>
                  <span className="tabular-nums">{money(l.converted, R)}</span>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      </div>
    </>
  );
}
