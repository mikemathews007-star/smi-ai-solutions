import 'server-only';
import type { OnboardedContext } from '@/lib/context';
import { type Sql, withUser } from '@/lib/db';
import { storedRates } from '@/lib/fx';
import { type AgeBucket, type Period, ageBucket, periodStart, roiBps } from '@/lib/inventory';

/** Stored rates into the reporting currency, keyed by source currency. */
export async function ratesInto(sql: Sql, base: string, on = new Date()): Promise<Record<string, { rate: string; date: string }>> {
  const all = await storedRates(sql, on);
  const out: Record<string, { rate: string; date: string }> = {};
  for (const [k, r] of Object.entries(all)) {
    const [from, to] = k.split('>');
    if (to === base && from) out[from] = { rate: r.rate, date: r.rateDate };
  }
  return out;
}

export interface Report {
  currency: string;
  minorUnit: number;
  period: Period;
  // Point in time
  inventory: { units: number; lots: number; valueMinor: bigint; missingRate: number };
  aging: Record<AgeBucket, { units: number; valueMinor: bigint }>;
  oldest: Array<{ id: string; title: string | null; units: number; days: number; valueMinor: bigint | null }>;
  // Period flows (all ACTUAL)
  invested: { minor: bigint; count: number; missingRate: number } | null; // null: role cannot read purchases
  revenue: { minor: bigint; count: number; missingRate: number };
  realized: { profitMinor: bigint; cogsMinor: bigint; netMinor: bigint; count: number; roiBps: number | null };
  excluded: { count: number; revenueMinor: bigint };
  best: Array<{ productId: string; title: string | null; units: number; revenueMinor: bigint; profitMinor: bigint; costMinor: bigint; roiBps: number | null }>;
  // PROJECTED — kept apart
  projected: { askingMinor: bigint; costMinor: bigint; units: number; listings: number; missingRate: number };
}

export async function loadReport(ctx: OnboardedContext, period: Period, canPurchases: boolean, now = new Date()): Promise<Report> {
  const b = ctx.active.businessId;
  const base = ctx.active.baseCurrency;
  const from = periodStart(period, now);
  return withUser(ctx.user, async (sql) => {
    const minor = (await sql.one<{ m: number }>('select minor_unit as m from currencies where code = $1', [base]))?.m ?? 2;

    const lots = await sql.query<{ id: string; title: string | null; units: number; base: string | null; receivedAt: Date }>(
      `select i.id, p.title, i.quantity_on_hand as units, (i.quantity_on_hand * i.unit_cost_base_minor)::text as base, i.received_at as "receivedAt"
       from inventory_items i join products p on p.id = i.product_id
       where i.business_id = $1 and i.quantity_on_hand > 0 and not i.is_archived`,
      [b],
    );
    const inventory = { units: 0, lots: 0, valueMinor: 0n, missingRate: 0 };
    const aging: Report['aging'] = { a: { units: 0, valueMinor: 0n }, b: { units: 0, valueMinor: 0n }, c: { units: 0, valueMinor: 0n }, d: { units: 0, valueMinor: 0n } };
    for (const l of lots) {
      inventory.units += l.units;
      inventory.lots += 1;
      const days = Math.floor((now.getTime() - l.receivedAt.getTime()) / 86_400_000);
      const bucket = aging[ageBucket(days)];
      bucket.units += l.units;
      if (l.base === null) inventory.missingRate += 1;
      else {
        inventory.valueMinor += BigInt(l.base);
        bucket.valueMinor += BigInt(l.base);
      }
    }
    const oldest = [...lots]
      .sort((x, y) => x.receivedAt.getTime() - y.receivedAt.getTime())
      .slice(0, 5)
      .map((l) => ({ id: l.id, title: l.title, units: l.units, days: Math.floor((now.getTime() - l.receivedAt.getTime()) / 86_400_000), valueMinor: l.base === null ? null : BigInt(l.base) }));

    const inv = canPurchases
      ? await sql.one<{ minor: string; count: number; missing: number }>(
          `select coalesce(sum(total_base_minor), 0)::text as minor, count(*)::int as count, count(*) filter (where total_base_minor is null)::int as missing
           from purchases where business_id = $1 and ($2::timestamptz is null or purchased_at >= $2)`,
          [b, from],
        )
      : null;

    const rev = await sql.one<{ minor: string; count: number; missing: number }>(
      `select coalesce(sum(app.apply_rate_minor(item_subtotal_minor + shipping_charged_minor, currency_code, base_currency, fx_rate_to_base))
                filter (where fx_rate_to_base is not null), 0)::text as minor,
              count(*)::int as count, count(*) filter (where fx_rate_to_base is null)::int as missing
       from sales where business_id = $1 and ($2::timestamptz is null or sold_at >= $2)`,
      [b, from],
    );

    const real = await sql.one<{ profit: string; cogs: string; net: string; count: number; exCount: number; exRevenue: string }>(
      `select coalesce(sum(sp.profit_base_minor) filter (where not sp.cogs_incomplete), 0)::text as profit,
              coalesce(sum(sp.cogs_base_minor) filter (where not sp.cogs_incomplete), 0)::text as cogs,
              coalesce(sum(sp.net_proceeds_base_minor) filter (where not sp.cogs_incomplete), 0)::text as net,
              count(*) filter (where not sp.cogs_incomplete)::int as count,
              count(*) filter (where sp.cogs_incomplete)::int as "exCount",
              coalesce(sum(app.apply_rate_minor(s.item_subtotal_minor + s.shipping_charged_minor, s.currency_code, s.base_currency, s.fx_rate_to_base))
                filter (where sp.cogs_incomplete and s.fx_rate_to_base is not null), 0)::text as "exRevenue"
       from sale_profit sp join sales s on s.id = sp.sale_id
       where sp.business_id = $1 and ($2::timestamptz is null or sp.sold_at >= $2)`,
      [b, from],
    );

    // Per product: a sale's net proceeds are shared between its lines by line value.
    const best = await sql.query<{ productId: string; title: string | null; units: number; revenue: string; profit: string; cost: string }>(
      `with lines as (
         select l.product_id, l.quantity, l.cogs_base_minor,
                s.net_proceeds_base_minor * (l.quantity * l.unit_price_minor)::numeric / nullif(sum(l.quantity * l.unit_price_minor) over (partition by s.id), 0) as net_share,
                app.apply_rate_minor(l.quantity * l.unit_price_minor, s.currency_code, s.base_currency, s.fx_rate_to_base) as revenue
         from sales s join sale_lines l on l.sale_id = s.id join sale_profit sp on sp.sale_id = s.id
         where s.business_id = $1 and not sp.cogs_incomplete and ($2::timestamptz is null or s.sold_at >= $2))
       select x.product_id as "productId", p.title, sum(x.quantity)::int as units, sum(x.revenue)::text as revenue,
              round(sum(x.net_share - x.cogs_base_minor))::bigint::text as profit, sum(x.cogs_base_minor)::text as cost
       from lines x join products p on p.id = x.product_id
       group by x.product_id, p.title
       order by sum(x.net_share - x.cogs_base_minor) desc
       limit 10`,
      [b, from],
    );

    const proj = await sql.one<{ asking: string; cost: string; units: number; listings: number; missing: number }>(
      `with l as (
         select least(bl.quantity_listed, i.quantity_on_hand) as units, bl.list_price_minor, bl.currency_code, i.unit_cost_base_minor,
                (select fx.rate from app.fx_lookup(bl.currency_code, $2, current_date) fx) as rate
         from business_listings bl join inventory_items i on i.id = bl.inventory_item_id
         where bl.business_id = $1 and bl.status = 'active' and i.quantity_on_hand > 0)
       select coalesce(sum(app.apply_rate_minor(units * list_price_minor, currency_code, $2, rate)) filter (where rate is not null and unit_cost_base_minor is not null), 0)::text as asking,
              coalesce(sum(units * unit_cost_base_minor) filter (where rate is not null and unit_cost_base_minor is not null), 0)::text as cost,
              coalesce(sum(units) filter (where rate is not null and unit_cost_base_minor is not null), 0)::int as units,
              count(*) filter (where rate is not null and unit_cost_base_minor is not null)::int as listings,
              count(*) filter (where rate is null or unit_cost_base_minor is null)::int as missing
       from l`,
      [b, base],
    );

    const profit = BigInt(real!.profit);
    const cogs = BigInt(real!.cogs);
    return {
      currency: base,
      minorUnit: minor,
      period,
      inventory,
      aging,
      oldest,
      invested: inv ? { minor: BigInt(inv.minor), count: inv.count, missingRate: inv.missing } : null,
      revenue: { minor: BigInt(rev!.minor), count: rev!.count, missingRate: rev!.missing },
      realized: { profitMinor: profit, cogsMinor: cogs, netMinor: BigInt(real!.net), count: real!.count, roiBps: roiBps(profit, cogs) },
      excluded: { count: real!.exCount, revenueMinor: BigInt(real!.exRevenue) },
      best: best.map((x) => ({
        productId: x.productId, title: x.title, units: x.units, revenueMinor: BigInt(x.revenue), profitMinor: BigInt(x.profit), costMinor: BigInt(x.cost),
        roiBps: roiBps(BigInt(x.profit), BigInt(x.cost)),
      })),
      projected: { askingMinor: BigInt(proj!.asking), costMinor: BigInt(proj!.cost), units: proj!.units, listings: proj!.listings, missingRate: proj!.missing },
    };
  });
}
