import { formatDecimal } from '@platform/profit';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ProfitCalculator } from '@/components/calculator/profit-calculator';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/misc';
import { type CalcFormState, emptyState } from '@/lib/calculator-form';
import { can, requireOnboarded } from '@/lib/context';
import { withUser } from '@/lib/db';
import { displayName, formatDateTime, formatMoney } from '@/lib/format';
import { storedRates } from '@/lib/fx';
import { format, getMessages } from '@/lib/i18n';
import { loadMarketData } from '@/lib/market-data';
import { resolveNotice } from '@/lib/notices';
import { saveCalculation } from './actions';

export const metadata: Metadata = { title: 'Profit calculator' };

export default async function CalculatorPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const ctx = await requireOnboarded();
  const m = getMessages(ctx.locale);
  const c = m.calc;
  const biz = ctx.active;
  const sp = await searchParams;
  const productId = sp.product && /^[0-9a-f-]{36}$/.test(sp.product) ? sp.product : null;

  const data = await withUser(ctx.user, async (sql) => ({
    currencies: await sql.query<{ code: string; name: string; minor: number }>('select code, name, minor_unit as minor from currencies where is_active order by code'),
    rates: await storedRates(sql),
    saved: await sql.query<{ id: string; name: string; currency: string; net: string; margin: number | null; roi: number | null; createdAt: Date; minor: number }>(
      `select p.id, p.name, p.result_currency as currency, p.net_profit_minor::text as net, p.margin_bps as margin, p.roi_bps as roi,
              p.created_at as "createdAt", c.minor_unit as minor
       from profit_calculations p join currencies c on c.code = p.result_currency
       where p.business_id = $1 order by p.created_at desc limit 25`,
      [biz.businessId],
    ),
    product: productId
      ? await sql.one<{ title: string | null; price: string | null; currency: string | null; minor: number | null }>(
          `select p.title, lp.price_minor::text as price, lp.currency_code as currency, c.minor_unit as minor
           from products p
           left join lateral (select * from product_prices x where x.product_id = p.id and x.business_id = $2 order by observed_at desc limit 1) lp on true
           left join currencies c on c.code = lp.currency_code
           where p.id = $1`,
          [productId, biz.businessId],
        )
      : null,
  }));

  // Defaults; prefilled from the product's latest recorded price and market data when given.
  let initial: CalcFormState = emptyState(biz.baseCurrency);
  let prefilledFrom: string | null = null;
  if (productId && data.product) {
    prefilledFrom = data.product.title ?? m.sourcing.untitled;
    if (data.product.price && data.product.currency) {
      initial = { ...initial, purchaseAmount: formatDecimal(BigInt(data.product.price), data.product.minor ?? 2), purchaseCurrency: data.product.currency };
    }
    const market = await loadMarketData(ctx.user, biz.businessId, productId);
    if (market) {
      const mu = market.marketplace.minorUnit;
      initial = { ...initial, sellingCurrency: market.marketplace.currency };
      if (market.estimate) initial.sellingAmount = formatDecimal(market.estimate.valueMinor, mu);
      if (market.feeProfile) {
        initial.mkRate = (market.feeProfile.finalValueFeeBps / 100).toFixed(2);
        initial.mkFixed = formatDecimal(market.feeProfile.perOrderFeeMinor, mu);
        initial.mkOnShipping = market.feeProfile.feeAppliesToShipping;
      }
    }
  }

  const currencies = data.currencies.map((x) => ({ value: x.code, label: `${x.code} — ${displayName(ctx.locale, 'currency', x.code, x.name)}`, minorUnit: x.minor }));
  const notice = resolveNotice(sp.notice, m);

  return (
    <>
      <PageHeader title={c.title} description={c.subtitle} />
      {notice ? <Alert tone={notice.tone} className="mb-6">{notice.text}</Alert> : null}
      {prefilledFrom ? <Alert tone="info" className="mb-6">{format(c.prefilled, { product: prefilledFrom })}</Alert> : null}
      <ProfitCalculator
        m={m}
        locale={ctx.locale}
        currencies={currencies}
        initial={initial}
        dbRates={data.rates}
        save={saveCalculation}
        businessId={biz.businessId}
        productId={productId}
        defaultName={prefilledFrom ?? c.title}
        canSave={can(ctx, 'sourcing.write')}
      />
      <Card className="mt-6">
        <CardHeader title={c.saved} description={c.savedNote} />
        {data.saved.length ? (
          <ul className="divide-y divide-border">
            {data.saved.map((x) => (
              <li key={x.id}>
                <Link href={`/calculator/${x.id}`} className="flex items-center gap-3 px-4 py-3 text-foreground no-underline hover:bg-surface-muted hover:no-underline sm:px-6">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{x.name}</p>
                    <p className="text-xs text-muted">{format(c.savedOn, { time: formatDateTime(x.createdAt, ctx.locale, biz.timezone) })}</p>
                  </div>
                  <Badge tone="warning">{c.projected}</Badge>
                  <span className="shrink-0 text-right text-sm tabular-nums">
                    <span className="block font-semibold">{formatMoney(x.net, x.currency, x.minor, ctx.locale)}</span>
                    <span className="text-xs text-muted">{x.roi !== null ? `${c.roi} ${(x.roi / 100).toFixed(1)}%` : ''}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <CardBody><p className="text-sm text-muted">{c.savedEmpty}</p></CardBody>
        )}
      </Card>
    </>
  );
}
