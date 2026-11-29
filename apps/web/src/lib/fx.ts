import 'server-only';
import type { DbRate } from '@/components/calculator/profit-calculator';
import type { Sql } from '@/lib/db';

/**
 * Latest stored rate (≤ 7 days old) for every pair of active currencies, from
 * the historical fx_rates table via app.fx_lookup (direct, inverse or cross).
 * Pairs with no stored rate are simply absent — the user must enter a rate.
 */
export async function storedRates(sql: Sql, on: Date = new Date()): Promise<Record<string, DbRate>> {
  const rows = await sql.query<{ from: string; to: string; rate: string; rateDate: string; source: string }>(
    `select f.code as "from", t.code as "to", fx.rate::text as rate, fx.rate_date::text as "rateDate", fx.source
     from currencies f cross join currencies t
     cross join lateral app.fx_lookup(f.code, t.code, $1::date) fx
     where f.is_active and t.is_active and f.code <> t.code`,
    [on.toISOString().slice(0, 10)],
  );
  const out: Record<string, DbRate> = {};
  for (const r of rows) {
    // Keep 10 significant decimals; the engine accepts up to 12.
    const [i, d = ''] = r.rate.split('.');
    out[`${r.from}>${r.to}`] = { rate: d ? `${i}.${d.slice(0, 10).replace(/0+$/, '') || '0'}` : i!, rateDate: r.rateDate, provider: r.source };
  }
  return out;
}
