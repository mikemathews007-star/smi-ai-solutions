'use server';

import { allowAction } from '@/lib/rate-limit';
import { CalcError, calculate, formatDecimal, sensitivity } from '@platform/profit';
import { redirect } from 'next/navigation';
import { calcFormSchema, toCalcInput } from '@/lib/calculator-form';
import { can, getAppContext } from '@/lib/context';
import { classifyDbError, dbErrorKey, withUser } from '@/lib/db';
import { storedRates } from '@/lib/fx';
import type { FormState } from '@/lib/validation';

/**
 * Saves a calculation as an immutable ESTIMATE snapshot. The server recomputes
 * everything with the same engine; rates claimed to come from the database are
 * re-checked against it, and user-entered rates are kept and labelled as such.
 */
export async function saveCalculation(_prev: FormState, form: FormData): Promise<FormState> {
  const ctx = await getAppContext();
  if (!ctx.active || String(form.get('businessId')) !== ctx.active.businessId) return { status: 'error', message: 'settings.staleBusiness' };
  if (!can(ctx, 'sourcing.write')) return { status: 'error', message: 'common.noPermission' };
  if (!(await allowAction(ctx.user, 'calc.save'))) return { status: 'error', message: 'common.rateLimited' };

  let raw: unknown;
  try {
    raw = JSON.parse(String(form.get('state') ?? ''));
  } catch {
    return { status: 'error', message: 'common.unknownError' };
  }
  const parsed = calcFormSchema.safeParse(raw);
  const name = String(form.get('name') ?? '').trim().slice(0, 200);
  const productId = String(form.get('productId') ?? '');
  if (!parsed.success || !name) return { status: 'error', message: 'calc.errors.required' };
  const state = parsed.data;

  let id: string;
  try {
    id = await withUser(ctx.user, async (sql) => {
      const currencies = await sql.query<{ code: string; minor: number }>('select code, minor_unit as minor from currencies where is_active');
      const minorUnits = Object.fromEntries(currencies.map((c) => [c.code, c.minor]));
      // Database-sourced rates must match what the database holds.
      const stored = await storedRates(sql);
      for (const [cur, r] of Object.entries(state.rates)) {
        if (r.source !== 'database') continue;
        const db = stored[`${cur}>${state.resultCurrency}`];
        if (!db || db.rate !== r.rate || db.rateDate !== r.rateDate) {
          state.rates[cur] = { rate: r.rate, source: 'user_supplied', rateDate: null, provider: null };
        }
      }
      const { input, errors } = toCalcInput(state, minorUnits);
      if (!input) throw Object.assign(new Error('invalid'), { formErrors: errors });
      const result = calculate(input);
      const sens = sensitivity(input);
      const mu = (cur: string) => minorUnits[cur] ?? 2;
      const amt = (a: { amountMinor: bigint; currency: string } | null) => (a ? { amount: formatDecimal(a.amountMinor, mu(a.currency)), currency: a.currency } : null);
      const outputs = {
        kind: 'estimate',
        revenue: formatDecimal(result.revenue, mu(result.resultCurrency)),
        costOfGoods: formatDecimal(result.costOfGoods, mu(result.resultCurrency)),
        sellingExpenses: formatDecimal(result.sellingExpenses, mu(result.resultCurrency)),
        grossProfit: formatDecimal(result.grossProfit, mu(result.resultCurrency)),
        netProfit: formatDecimal(result.netProfit, mu(result.resultCurrency)),
        marginBps: result.marginBps,
        roiBps: result.roiBps,
        breakEvenSellingPrice: amt(result.breakEvenSellingPrice),
        maxPurchasePrice: amt(result.maxPurchasePrice),
        lines: result.lines.map((l) => ({ key: l.key, label: l.label ?? null, category: l.category, original: amt(l.original), converted: formatDecimal(l.converted, mu(result.resultCurrency)), rate: l.rate?.rate ?? null })),
        sensitivity: {
          prices: sens.prices.map((p) => formatDecimal(p, mu(sens.sellingCurrency))),
          shippingCosts: sens.shippingCosts.map((x) => formatDecimal(x, mu(sens.shippingCurrency ?? result.resultCurrency))),
          net: sens.rows.map((r) => r.map((c) => formatDecimal(c.netProfit, mu(result.resultCurrency)))),
        },
        warnings: result.warnings,
      };
      const row = await sql.one<{ id: string }>(
        `insert into profit_calculations (business_id, product_id, name, calc_version, result_currency, inputs, fx_snapshot, outputs,
           revenue_minor, net_profit_minor, margin_bps, roi_bps, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
        [
          ctx.active!.businessId, /^[0-9a-f-]{36}$/.test(productId) ? productId : null, name, result.version, result.resultCurrency,
          JSON.stringify(state), JSON.stringify(result.ratesUsed), JSON.stringify(outputs), result.revenue.toString(),
          result.netProfit.toString(), result.marginBps, result.roiBps, ctx.user.id,
        ],
      );
      return row!.id;
    });
  } catch (err) {
    if ((err as { formErrors?: unknown }).formErrors || err instanceof CalcError) return { status: 'error', message: 'calc.errorsTitle' };
    const kind = classifyDbError(err);
    if (kind === 'unknown') console.error('save calculation failed', err);
    return { status: 'error', message: dbErrorKey(kind) };
  }
  redirect(`/calculator/${id}`);
}

export async function deleteCalculation(form: FormData): Promise<void> {
  const ctx = await getAppContext();
  const id = String(form.get('id') ?? '');
  if (ctx.active && /^[0-9a-f-]{36}$/.test(id) && can(ctx, 'sourcing.write')) {
    await withUser(ctx.user, (sql) => sql.exec('delete from profit_calculations where id = $1 and business_id = $2', [id, ctx.active!.businessId]));
  }
  redirect('/calculator?notice=calc-deleted');
}
