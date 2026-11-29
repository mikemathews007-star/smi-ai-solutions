// International retail-arbitrage profit calculator.
//
// Every input keeps its ORIGINAL currency. Each line is converted once into the
// result currency (usually the business's reporting currency) with an explicit,
// recorded exchange rate. Results are PROJECTIONS (kind: 'estimate'); actual
// results come only from recorded purchases and sales.
//
// Definitions (per unit):
//   revenue           = selling price + shipping charged to the buyer
//   cost of goods     = purchase price + retail sales tax + import duty + purchase-side conversion cost
//   selling expenses  = marketplace fees + payment processing + shipping cost + packaging
//                       + payout conversion cost + other expenses
//   gross profit      = revenue − cost of goods
//   net profit        = gross profit − selling expenses
//   margin            = net profit ÷ revenue
//   ROI               = net profit ÷ cost of goods (return on the money spent buying the item)
//   break-even price  = lowest selling price with net profit ≥ 0, everything else unchanged
//   max purchase      = highest purchase price meeting the ROI / margin targets (and net ≥ 0)
import { type Amount, type Rational, bps, convertMinor, parseRate } from './money';

export const CALC_VERSION = 'profit-1.0.0';

export interface FxRate {
  from: string;
  to: string;
  /** Decimal string: 1 `from` = rate `to`. */
  rate: string;
  rateDate: string | null;
  source: 'database' | 'user_supplied' | 'identity';
  /** Provider of a database rate, e.g. 'ecb'. */
  provider?: string | null;
}

export type RateOrAmount = { kind: 'none' } | { kind: 'rate'; bps: number } | { kind: 'amount'; amount: Amount };

export interface CalcInput {
  resultCurrency: string;
  /** Decimal places per currency (ISO 4217 minor unit). */
  minorUnits: Record<string, number>;
  /** Rates into the result currency for every other currency used. */
  rates: FxRate[];
  purchasePrice: Amount;
  /** A rate applies to the purchase price. */
  salesTax: RateOrAmount;
  /** A rate applies to the purchase price (customs value simplified to the price paid). */
  importDuty: RateOrAmount;
  sellingPrice: Amount;
  /** Paid by the buyer, in the selling currency. */
  shippingCharged: Amount | null;
  marketplaceFee: { rateBps: number; fixed: Amount | null; appliesToShipping: boolean };
  paymentFee: { rateBps: number; fixed: Amount | null };
  shippingCost: Amount | null;
  packaging: Amount | null;
  otherExpenses: Array<{ label: string; amount: Amount }>;
  /** Cost of paying in a foreign currency (e.g. card foreign-transaction fee), when purchase ≠ result currency. */
  purchaseConversionBps: number;
  /** Cost of converting the payout, when selling ≠ result currency. */
  payoutConversionBps: number;
  targets: { roiBps: number | null; marginBps: number | null };
}

export type LineKey =
  | 'selling_price' | 'shipping_charged'
  | 'purchase_price' | 'sales_tax' | 'import_duty' | 'purchase_conversion'
  | 'marketplace_fee' | 'payment_fee' | 'shipping_cost' | 'packaging' | 'payout_conversion' | 'other';

export interface Line {
  key: LineKey;
  label?: string;
  category: 'revenue' | 'cost_of_goods' | 'selling_expense';
  original: Amount;
  /** Amount in the result currency. */
  converted: bigint;
  /** Rate used (null when no conversion was needed). */
  rate: FxRate | null;
}

export interface CalcResult {
  kind: 'estimate';
  version: string;
  resultCurrency: string;
  lines: Line[];
  revenue: bigint;
  costOfGoods: bigint;
  sellingExpenses: bigint;
  grossProfit: bigint;
  netProfit: bigint;
  /** null when revenue is 0. */
  marginBps: number | null;
  /** null when cost of goods is 0. */
  roiBps: number | null;
  /** In the selling currency; null if no price can break even (e.g. percentage fees ≥ 100 %). */
  breakEvenSellingPrice: Amount | null;
  /** In the purchase currency; null when even a zero purchase price misses the targets. */
  maxPurchasePrice: Amount | null;
  ratesUsed: FxRate[];
  warnings: string[];
}

export class CalcError extends Error {
  constructor(readonly code: 'missing_rate' | 'invalid_rate' | 'unknown_currency' | 'invalid_input', message: string, readonly detail?: Record<string, string>) {
    super(message);
  }
}

const MAX_MINOR = 10n ** 15n;

function validate(input: CalcInput) {
  const amounts: Amount[] = [
    input.purchasePrice, input.sellingPrice,
    ...[input.shippingCharged, input.shippingCost, input.packaging, input.marketplaceFee.fixed, input.paymentFee.fixed].filter((a): a is Amount => a !== null),
    ...input.otherExpenses.map((o) => o.amount),
    ...[input.salesTax, input.importDuty].flatMap((r) => (r.kind === 'amount' ? [r.amount] : [])),
  ];
  for (const a of amounts) {
    if (!(a.currency in input.minorUnits)) throw new CalcError('unknown_currency', `unknown currency ${a.currency}`, { currency: a.currency });
    if (a.amountMinor < 0n) throw new CalcError('invalid_input', 'amounts cannot be negative');
    if (a.amountMinor > MAX_MINOR) throw new CalcError('invalid_input', 'amount too large');
  }
  if (!(input.resultCurrency in input.minorUnits)) throw new CalcError('unknown_currency', `unknown currency ${input.resultCurrency}`);
  if (input.shippingCharged && input.shippingCharged.currency !== input.sellingPrice.currency) {
    throw new CalcError('invalid_input', 'shipping charged must be in the selling currency');
  }
  const rates = [input.marketplaceFee.rateBps, input.paymentFee.rateBps, input.purchaseConversionBps, input.payoutConversionBps,
    ...[input.salesTax, input.importDuty].flatMap((r) => (r.kind === 'rate' ? [r.bps] : []))];
  for (const r of rates) if (!Number.isInteger(r) || r < 0 || r > 10000) throw new CalcError('invalid_input', 'percentages must be between 0 and 100');
}

/** Resolves the rate into the result currency, or throws if none was provided. */
function rateFor(input: CalcInput, currency: string): { fx: FxRate; rational: Rational } | null {
  if (currency === input.resultCurrency) return null;
  const fx = input.rates.find((r) => r.from === currency && r.to === input.resultCurrency);
  if (!fx) {
    throw new CalcError('missing_rate', `an exchange rate from ${currency} to ${input.resultCurrency} is needed`, { from: currency, to: input.resultCurrency });
  }
  const rational = parseRate(fx.rate);
  if (!rational) throw new CalcError('invalid_rate', `invalid exchange rate ${fx.rate}`, { from: currency });
  return { fx, rational };
}

/** Core computation (no solvers). */
export function computeCore(input: CalcInput): Omit<CalcResult, 'breakEvenSellingPrice' | 'maxPurchasePrice'> {
  validate(input);
  const used = new Map<string, FxRate>();
  const lines: Line[] = [];
  const add = (key: LineKey, category: Line['category'], original: Amount, label?: string) => {
    const r = rateFor(input, original.currency);
    if (r) used.set(original.currency, r.fx);
    const converted = r
      ? convertMinor(original.amountMinor, input.minorUnits[original.currency]!, input.minorUnits[input.resultCurrency]!, r.rational)
      : original.amountMinor;
    lines.push({ key, category, original, converted, rate: r?.fx ?? null, ...(label ? { label } : {}) });
  };
  const money = (amountMinor: bigint, currency: string): Amount => ({ amountMinor, currency });

  // Revenue (selling currency)
  const S = input.sellingPrice.currency;
  const shipCharged = input.shippingCharged?.amountMinor ?? 0n;
  add('selling_price', 'revenue', input.sellingPrice);
  if (shipCharged > 0n) add('shipping_charged', 'revenue', input.shippingCharged!);

  // Cost of goods (purchase currency)
  const B = input.purchasePrice.currency;
  add('purchase_price', 'cost_of_goods', input.purchasePrice);
  let paidInPurchaseCurrency = input.purchasePrice.amountMinor;
  if (input.salesTax.kind === 'rate' && input.salesTax.bps > 0) {
    const tax = bps(input.purchasePrice.amountMinor, input.salesTax.bps);
    add('sales_tax', 'cost_of_goods', money(tax, B));
    paidInPurchaseCurrency += tax;
  } else if (input.salesTax.kind === 'amount' && input.salesTax.amount.amountMinor > 0n) {
    add('sales_tax', 'cost_of_goods', input.salesTax.amount);
    if (input.salesTax.amount.currency === B) paidInPurchaseCurrency += input.salesTax.amount.amountMinor;
  }
  if (input.importDuty.kind === 'rate' && input.importDuty.bps > 0) {
    add('import_duty', 'cost_of_goods', money(bps(input.purchasePrice.amountMinor, input.importDuty.bps), B));
  } else if (input.importDuty.kind === 'amount' && input.importDuty.amount.amountMinor > 0n) {
    add('import_duty', 'cost_of_goods', input.importDuty.amount);
  }
  if (B !== input.resultCurrency && input.purchaseConversionBps > 0) {
    add('purchase_conversion', 'cost_of_goods', money(bps(paidInPurchaseCurrency, input.purchaseConversionBps), B));
  }

  // Selling expenses
  const mkRate = bps(input.sellingPrice.amountMinor + (input.marketplaceFee.appliesToShipping ? shipCharged : 0n), input.marketplaceFee.rateBps);
  const mkFixed = input.marketplaceFee.fixed?.amountMinor ?? 0n;
  const mkSameCurrency = !input.marketplaceFee.fixed || input.marketplaceFee.fixed.currency === S;
  if (mkRate > 0n || (mkFixed > 0n && mkSameCurrency)) add('marketplace_fee', 'selling_expense', money(mkRate + (mkSameCurrency ? mkFixed : 0n), S));
  if (mkFixed > 0n && !mkSameCurrency) add('marketplace_fee', 'selling_expense', input.marketplaceFee.fixed!);

  const payRate = bps(input.sellingPrice.amountMinor + shipCharged, input.paymentFee.rateBps);
  const payFixed = input.paymentFee.fixed?.amountMinor ?? 0n;
  const paySameCurrency = !input.paymentFee.fixed || input.paymentFee.fixed.currency === S;
  if (payRate > 0n || (payFixed > 0n && paySameCurrency)) add('payment_fee', 'selling_expense', money(payRate + (paySameCurrency ? payFixed : 0n), S));
  if (payFixed > 0n && !paySameCurrency) add('payment_fee', 'selling_expense', input.paymentFee.fixed!);

  if (input.shippingCost && input.shippingCost.amountMinor > 0n) add('shipping_cost', 'selling_expense', input.shippingCost);
  if (input.packaging && input.packaging.amountMinor > 0n) add('packaging', 'selling_expense', input.packaging);

  if (S !== input.resultCurrency && input.payoutConversionBps > 0) {
    // Payout = what the marketplace pays out in the selling currency, before conversion.
    const payout = input.sellingPrice.amountMinor + shipCharged - mkRate - (mkSameCurrency ? mkFixed : 0n) - payRate - (paySameCurrency ? payFixed : 0n);
    if (payout > 0n) add('payout_conversion', 'selling_expense', money(bps(payout, input.payoutConversionBps), S));
  }
  for (const o of input.otherExpenses) if (o.amount.amountMinor > 0n) add('other', 'selling_expense', o.amount, o.label);

  const sum = (c: Line['category']) => lines.filter((l) => l.category === c).reduce((a, l) => a + l.converted, 0n);
  const revenue = sum('revenue');
  const costOfGoods = sum('cost_of_goods');
  const sellingExpenses = sum('selling_expense');
  const grossProfit = revenue - costOfGoods;
  const netProfit = grossProfit - sellingExpenses;
  const ratio = (n: bigint, d: bigint) => (d > 0n ? Number(roundHalf(n * 10000n, d)) : null);

  const warnings: string[] = [];
  if (input.marketplaceFee.rateBps + input.paymentFee.rateBps >= 10000) warnings.push('percentage fees reach 100 % of the selling price');
  return {
    kind: 'estimate',
    version: CALC_VERSION,
    resultCurrency: input.resultCurrency,
    lines,
    revenue,
    costOfGoods,
    sellingExpenses,
    grossProfit,
    netProfit,
    marginBps: ratio(netProfit, revenue),
    roiBps: ratio(netProfit, costOfGoods),
    ratesUsed: [...used.values()],
    warnings,
  };
}

function roundHalf(n: bigint, d: bigint): bigint {
  const neg = n < 0n;
  const q = ((neg ? -n : n) * 2n + d) / (2n * d);
  return neg ? -q : q;
}

const meetsTargets = (r: ReturnType<typeof computeCore>, t: CalcInput['targets']) =>
  r.netProfit >= 0n &&
  (t.roiBps === null || (r.roiBps !== null && r.roiBps >= t.roiBps)) &&
  (t.marginBps === null || (r.marginBps !== null && r.marginBps >= t.marginBps));

/**
 * Lowest selling price (selling currency, minor units) with net ≥ 0. Net
 * profit rises with the price, so a binary search over exact recomputations
 * gives the precise answer including every rounding step.
 */
export function breakEvenSellingPrice(input: CalcInput): Amount | null {
  const at = (p: bigint) => computeCore({ ...input, sellingPrice: { ...input.sellingPrice, amountMinor: p } }).netProfit;
  let hi = input.sellingPrice.amountMinor > 0n ? input.sellingPrice.amountMinor : 100n;
  while (at(hi) < 0n) {
    hi *= 2n;
    if (hi > MAX_MINOR) return null;
  }
  let lo = 0n;
  if (at(lo) >= 0n) return { amountMinor: 0n, currency: input.sellingPrice.currency };
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n;
    if (at(mid) >= 0n) hi = mid;
    else lo = mid;
  }
  return { amountMinor: hi, currency: input.sellingPrice.currency };
}

/** Highest purchase price (purchase currency) meeting the ROI/margin targets and net ≥ 0. */
export function maxPurchasePrice(input: CalcInput): Amount | null {
  const ok = (x: bigint) => meetsTargets(computeCore({ ...input, purchasePrice: { ...input.purchasePrice, amountMinor: x } }), input.targets);
  // ROI is undefined at a zero cost of goods; start from the smallest unit.
  if (!ok(1n)) return null;
  let lo = 1n;
  let hi = input.purchasePrice.amountMinor > 1n ? input.purchasePrice.amountMinor : 2n;
  while (ok(hi)) {
    lo = hi;
    hi *= 2n;
    if (hi > MAX_MINOR) return { amountMinor: lo, currency: input.purchasePrice.currency };
  }
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n;
    if (ok(mid)) lo = mid;
    else hi = mid;
  }
  return { amountMinor: lo, currency: input.purchasePrice.currency };
}

/** Full calculation: core figures plus break-even and maximum purchase price. */
export function calculate(input: CalcInput): CalcResult {
  const core = computeCore(input);
  const breakEven = breakEvenSellingPrice(input);
  const maxBuy = maxPurchasePrice(input);
  const warnings = [...core.warnings];
  if (!breakEven) warnings.push('no selling price breaks even with these costs and fees');
  return { ...core, breakEvenSellingPrice: breakEven, maxPurchasePrice: maxBuy, warnings };
}
