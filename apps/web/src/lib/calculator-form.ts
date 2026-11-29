// Calculator form state ⇄ engine input. Pure (runs in the browser for live
// results and on the server when saving, so both use identical logic).
import { type Amount, type CalcInput, type FxRate, parseDecimal, parseRate, percentToBps } from '@platform/profit';
import { z } from 'zod';

const str = z.string().max(40);
export const calcFormSchema = z.object({
  resultCurrency: z.string().regex(/^[A-Z]{3}$/),
  purchaseAmount: str,
  purchaseCurrency: z.string().regex(/^[A-Z]{3}$/),
  taxMode: z.enum(['none', 'rate', 'amount']),
  taxValue: str,
  dutyMode: z.enum(['none', 'rate', 'amount']),
  dutyValue: str,
  dutyCurrency: z.string().regex(/^[A-Z]{3}$/),
  sellingAmount: str,
  sellingCurrency: z.string().regex(/^[A-Z]{3}$/),
  shippingCharged: str,
  mkRate: str,
  mkFixed: str,
  mkOnShipping: z.boolean(),
  payRate: str,
  payFixed: str,
  shippingCost: str,
  shippingCurrency: z.string().regex(/^[A-Z]{3}$/),
  packaging: str,
  packagingCurrency: z.string().regex(/^[A-Z]{3}$/),
  purchaseFx: str,
  payoutFx: str,
  others: z.array(z.object({ label: z.string().max(100), amount: str, currency: z.string().regex(/^[A-Z]{3}$/) })).max(10),
  targetRoi: str,
  targetMargin: str,
  rates: z.record(
    z.string().regex(/^[A-Z]{3}$/),
    z.object({
      rate: str,
      source: z.enum(['database', 'user_supplied']),
      rateDate: z.string().max(10).nullable(),
      provider: z.string().max(40).nullable(),
    }),
  ),
});

export type CalcFormState = z.infer<typeof calcFormSchema>;
export type FieldKey = keyof CalcFormState | `rate:${string}` | `other:${number}`;

/** Currencies (other than the reporting currency) that need an exchange rate. */
export function currenciesNeeded(s: CalcFormState): string[] {
  const used = new Set<string>([s.purchaseCurrency, s.sellingCurrency]);
  if (s.dutyMode === 'amount' && s.dutyValue) used.add(s.dutyCurrency);
  if (s.shippingCost) used.add(s.shippingCurrency);
  if (s.packaging) used.add(s.packagingCurrency);
  for (const o of s.others) if (o.amount) used.add(o.currency);
  used.delete(s.resultCurrency);
  return [...used].sort();
}

export function toCalcInput(
  s: CalcFormState,
  minorUnits: Record<string, number>,
): { input: CalcInput | null; errors: Partial<Record<FieldKey, string>> } {
  const errors: Partial<Record<FieldKey, string>> = {};
  const money = (field: FieldKey, value: string, currency: string, required = false): Amount | null => {
    if (!value.trim()) {
      if (required) errors[field] = 'calc.errors.required';
      return null;
    }
    const mu = minorUnits[currency];
    const v = mu === undefined ? null : parseDecimal(value, mu);
    if (v === null || v < 0n) {
      errors[field] = 'calc.errors.amount';
      return null;
    }
    return { amountMinor: v, currency };
  };
  const pct = (field: FieldKey, value: string): number => {
    if (!value.trim()) return 0;
    const b = percentToBps(value);
    if (b === null || b < 0 || b > 10000) {
      errors[field] = 'calc.errors.percent';
      return 0;
    }
    return b;
  };
  const optionalPct = (field: FieldKey, value: string): number | null => (value.trim() ? pct(field, value) : null);

  const purchasePrice = money('purchaseAmount', s.purchaseAmount, s.purchaseCurrency, true);
  const sellingPrice = money('sellingAmount', s.sellingAmount, s.sellingCurrency, true);
  const tax =
    s.taxMode === 'rate' ? { kind: 'rate' as const, bps: pct('taxValue', s.taxValue) }
    : s.taxMode === 'amount' ? (() => { const a = money('taxValue', s.taxValue, s.purchaseCurrency); return a ? { kind: 'amount' as const, amount: a } : { kind: 'none' as const }; })()
    : { kind: 'none' as const };
  const duty =
    s.dutyMode === 'rate' ? { kind: 'rate' as const, bps: pct('dutyValue', s.dutyValue) }
    : s.dutyMode === 'amount' ? (() => { const a = money('dutyValue', s.dutyValue, s.dutyCurrency); return a ? { kind: 'amount' as const, amount: a } : { kind: 'none' as const }; })()
    : { kind: 'none' as const };

  const rates: FxRate[] = [];
  for (const cur of currenciesNeeded(s)) {
    const r = s.rates[cur];
    if (!r || !r.rate.trim()) {
      errors[`rate:${cur}`] = 'calc.errors.rateMissing';
      continue;
    }
    if (!parseRate(r.rate)) {
      errors[`rate:${cur}`] = 'calc.errors.rate';
      continue;
    }
    rates.push({ from: cur, to: s.resultCurrency, rate: r.rate.trim(), rateDate: r.rateDate, source: r.source, provider: r.provider });
  }

  const input: CalcInput = {
    resultCurrency: s.resultCurrency,
    minorUnits,
    rates,
    purchasePrice: purchasePrice ?? { amountMinor: 0n, currency: s.purchaseCurrency },
    salesTax: tax,
    importDuty: duty,
    sellingPrice: sellingPrice ?? { amountMinor: 0n, currency: s.sellingCurrency },
    shippingCharged: money('shippingCharged', s.shippingCharged, s.sellingCurrency),
    marketplaceFee: { rateBps: pct('mkRate', s.mkRate), fixed: money('mkFixed', s.mkFixed, s.sellingCurrency), appliesToShipping: s.mkOnShipping },
    paymentFee: { rateBps: pct('payRate', s.payRate), fixed: money('payFixed', s.payFixed, s.sellingCurrency) },
    shippingCost: money('shippingCost', s.shippingCost, s.shippingCurrency),
    packaging: money('packaging', s.packaging, s.packagingCurrency),
    otherExpenses: s.others.flatMap((o, i) => {
      const a = money(`other:${i}`, o.amount, o.currency);
      return a ? [{ label: o.label.trim() || 'Other', amount: a }] : [];
    }),
    purchaseConversionBps: pct('purchaseFx', s.purchaseFx),
    payoutConversionBps: pct('payoutFx', s.payoutFx),
    targets: { roiBps: optionalPct('targetRoi', s.targetRoi), marginBps: optionalPct('targetMargin', s.targetMargin) },
  };
  return { input: Object.keys(errors).length ? null : input, errors };
}

export function emptyState(currency: string): CalcFormState {
  return {
    resultCurrency: currency,
    purchaseAmount: '',
    purchaseCurrency: currency,
    taxMode: 'rate',
    taxValue: '',
    dutyMode: 'none',
    dutyValue: '',
    dutyCurrency: currency,
    sellingAmount: '',
    sellingCurrency: currency,
    shippingCharged: '',
    mkRate: '',
    mkFixed: '',
    mkOnShipping: true,
    payRate: '',
    payFixed: '',
    shippingCost: '',
    shippingCurrency: currency,
    packaging: '',
    packagingCurrency: currency,
    purchaseFx: '',
    payoutFx: '',
    others: [],
    targetRoi: '30',
    targetMargin: '',
    rates: {},
  };
}
