// International scenarios. Expected values were computed independently
// (Python, Decimal, round-half-up) — see the comment above each scenario.
// Rates, fees and prices are ILLUSTRATIVE test inputs, not market data.
import { describe, expect, it } from 'vitest';
import { CalcError, type CalcInput, breakEvenSellingPrice, calculate, computeCore } from '../src/calculator';
import { convertMinor, formatDecimal, parseDecimal, parseRate, percentToBps } from '../src/money';
import { sensitivity } from '../src/sensitivity';

const MU = { USD: 2, GBP: 2, CAD: 2, EUR: 2, JPY: 0 };
const A = (amountMinor: number | bigint, currency: string) => ({ amountMinor: BigInt(amountMinor), currency });
const rate = (from: string, to: string, r: string) => ({ from, to, rate: r, rateDate: '2026-11-27', source: 'user_supplied' as const });

function base(over: Partial<CalcInput>): CalcInput {
  return {
    resultCurrency: 'USD',
    minorUnits: MU,
    rates: [],
    purchasePrice: A(0, 'USD'),
    salesTax: { kind: 'none' },
    importDuty: { kind: 'none' },
    sellingPrice: A(0, 'USD'),
    shippingCharged: null,
    marketplaceFee: { rateBps: 0, fixed: null, appliesToShipping: true },
    paymentFee: { rateBps: 0, fixed: null },
    shippingCost: null,
    packaging: null,
    otherExpenses: [],
    purchaseConversionBps: 0,
    payoutConversionBps: 0,
    targets: { roiBps: 3000, marginBps: null },
    ...over,
  };
}

// A — domestic US: buy $50.00 + 8.25 % tax; sell $100.00 + $10.00 shipping charged;
// marketplace 13.25 % of $110.00 + $0.40; ship $12.00; packaging $1.50.
const scenarioA = base({
  purchasePrice: A(5000, 'USD'),
  salesTax: { kind: 'rate', bps: 825 },
  sellingPrice: A(10000, 'USD'),
  shippingCharged: A(1000, 'USD'),
  marketplaceFee: { rateBps: 1325, fixed: A(40, 'USD'), appliesToShipping: true },
  shippingCost: A(1200, 'USD'),
  packaging: A(150, 'USD'),
});

// B — US seller listing on a UK marketplace: buy $40.00 (resale-exempt, no tax);
// sell £59.99; marketplace 12.8 % + £0.30; payout conversion 1 %; ship $18.00; pack $1.00; GBP→USD 1.2700.
const scenarioB = base({
  rates: [rate('GBP', 'USD', '1.2700')],
  purchasePrice: A(4000, 'USD'),
  sellingPrice: A(5999, 'GBP'),
  marketplaceFee: { rateBps: 1280, fixed: A(30, 'GBP'), appliesToShipping: true },
  payoutConversionBps: 100,
  shippingCost: A(1800, 'USD'),
  packaging: A(100, 'USD'),
});

// C — Canadian reseller (reports in CAD) buying in the US: $80.00 + 7 % tax, 6.5 % duty,
// 2.5 % card conversion; sells C$169.99 + C$15.00 shipping on a Canadian marketplace,
// 13.6 % + C$0.40; ship C$14.25; pack C$2.00; customs broker $9.95; USD→CAD 1.3850.
const scenarioC = base({
  resultCurrency: 'CAD',
  rates: [rate('USD', 'CAD', '1.3850')],
  purchasePrice: A(8000, 'USD'),
  salesTax: { kind: 'rate', bps: 700 },
  importDuty: { kind: 'rate', bps: 650 },
  purchaseConversionBps: 250,
  sellingPrice: A(16999, 'CAD'),
  shippingCharged: A(1500, 'CAD'),
  marketplaceFee: { rateBps: 1360, fixed: A(40, 'CAD'), appliesToShipping: true },
  shippingCost: A(1425, 'CAD'),
  packaging: A(200, 'CAD'),
  otherExpenses: [{ label: 'Customs broker', amount: A(995, 'USD') }],
});

// D — three currencies incl. a zero-decimal one: reports in EUR, buys in Japan ¥12,800 + 10 % tax
// with 2 % card conversion, sells $149.00 on a US marketplace (13.25 % + $0.40), 1.5 % payout
// conversion, ships from Japan ¥3,500, packaging ¥300; JPY→EUR 0.006150, USD→EUR 0.9200.
const scenarioD = base({
  resultCurrency: 'EUR',
  rates: [rate('JPY', 'EUR', '0.006150'), rate('USD', 'EUR', '0.9200')],
  purchasePrice: A(12800, 'JPY'),
  salesTax: { kind: 'rate', bps: 1000 },
  purchaseConversionBps: 200,
  sellingPrice: A(14900, 'USD'),
  marketplaceFee: { rateBps: 1325, fixed: A(40, 'USD'), appliesToShipping: true },
  payoutConversionBps: 150,
  shippingCost: A(3500, 'JPY'),
  packaging: A(300, 'JPY'),
});

describe('money primitives', () => {
  it('parses and formats exactly', () => {
    expect(parseDecimal('19.98', 2)).toBe(1998n);
    expect(parseDecimal('12800', 0)).toBe(12800n);
    expect(parseDecimal('1.005', 2)).toBeNull();
    expect(formatDecimal(-5n, 2)).toBe('-0.05');
    expect(percentToBps('13.25')).toBe(1325);
    expect(parseRate('0')).toBeNull();
    expect(parseRate('1.2700')).toEqual({ num: 12700n, den: 10000n });
  });
  it('converts between currencies with different decimals', () => {
    expect(convertMinor(12800n, 0, 2, parseRate('0.006150')!)).toBe(7872n); // ¥12,800 → €78.72
    expect(convertMinor(5999n, 2, 2, parseRate('1.2700')!)).toBe(7619n);    // £59.99 → $76.19 (76.1873)
    expect(convertMinor(10000n, 2, 0, parseRate('162.6016')!)).toBe(16260n); // $100 → ¥16,260
  });
});

describe('scenario A — domestic US', () => {
  const r = calculate(scenarioA);
  it('computes every figure', () => {
    expect(r).toMatchObject({
      kind: 'estimate', revenue: 11000n, costOfGoods: 5413n, sellingExpenses: 2848n,
      grossProfit: 5587n, netProfit: 2739n, marginBps: 2490, roiBps: 5060, ratesUsed: [],
    });
    expect(r.lines.find((l) => l.key === 'sales_tax')!.original).toEqual(A(413, 'USD')); // 4.125 → 4.13
    expect(r.lines.find((l) => l.key === 'marketplace_fee')!.original).toEqual(A(1498, 'USD'));
  });
  it('finds the exact break-even and maximum purchase price (30 % ROI)', () => {
    expect(r.breakEvenSellingPrice).toEqual(A(6842, 'USD'));
    expect(r.maxPurchasePrice).toEqual(A(5793, 'USD'));
    // Exactness: one cent less does not break even; one cent more misses the target.
    expect(computeCore({ ...scenarioA, sellingPrice: A(6842, 'USD') }).netProfit >= 0n).toBe(true);
    expect(computeCore({ ...scenarioA, sellingPrice: A(6841, 'USD') }).netProfit < 0n).toBe(true);
    expect(computeCore({ ...scenarioA, purchasePrice: A(5793, 'USD') }).roiBps! >= 3000).toBe(true);
    expect(computeCore({ ...scenarioA, purchasePrice: A(5794, 'USD') }).roiBps! < 3000).toBe(true);
  });
});

describe('scenario B — US seller, UK marketplace (GBP sale, USD reporting)', () => {
  const r = calculate(scenarioB);
  it('converts the sale and charges payout conversion on the payout', () => {
    expect(r).toMatchObject({ revenue: 7619n, costOfGoods: 4000n, sellingExpenses: 2979n, netProfit: 640n, marginBps: 840, roiBps: 1600 });
    const fee = r.lines.find((l) => l.key === 'marketplace_fee')!;
    expect(fee.original).toEqual(A(798, 'GBP')); // keeps the original currency…
    expect(fee.rate).toMatchObject({ from: 'GBP', to: 'USD', rate: '1.2700' }); // …and the rate used
    expect(r.lines.find((l) => l.key === 'payout_conversion')!.original).toEqual(A(52, 'GBP')); // 1 % of £51.71
    expect(r.ratesUsed).toEqual([rate('GBP', 'USD', '1.2700')]);
  });
  it('break-even is in the selling currency; max purchase in the purchase currency', () => {
    expect(r.breakEvenSellingPrice).toEqual(A(5416, 'GBP'));
    expect(r.maxPurchasePrice).toEqual(A(3569, 'USD'));
  });
});

describe('scenario C — Canadian reseller importing from the US', () => {
  const r = calculate(scenarioC);
  it('includes tax, duty and card conversion in cost of goods', () => {
    expect(r).toMatchObject({ revenue: 18499n, costOfGoods: 12872n, sellingExpenses: 5559n, grossProfit: 5627n, netProfit: 68n, marginBps: 37, roiBps: 53 });
    const orig = (k: string) => r.lines.find((l) => l.key === k)!.original;
    expect(orig('sales_tax')).toEqual(A(560, 'USD'));
    expect(orig('import_duty')).toEqual(A(520, 'USD'));
    expect(orig('purchase_conversion')).toEqual(A(214, 'USD')); // 2.5 % of $85.60
    expect(r.lines.find((l) => l.key === 'payout_conversion')).toBeUndefined(); // sold in CAD = reporting currency
    expect(r.lines.find((l) => l.key === 'other')).toMatchObject({ label: 'Customs broker', original: A(995, 'USD') });
  });
  it('thin margin: break-even close to the price; max purchase far below it', () => {
    expect(r.breakEvenSellingPrice).toEqual(A(16920, 'CAD'));
    expect(r.maxPurchasePrice).toEqual(A(6186, 'USD'));
  });
});

describe('scenario D — JPY purchase, USD sale, EUR reporting', () => {
  const r = calculate(scenarioD);
  it('handles zero-decimal currencies and three-way conversion', () => {
    expect(r).toMatchObject({ resultCurrency: 'EUR', revenue: 13708n, costOfGoods: 8832n, sellingExpenses: 4369n, grossProfit: 4876n, netProfit: 507n, marginBps: 370, roiBps: 574 });
    expect(r.lines.find((l) => l.key === 'sales_tax')!.original).toEqual(A(1280, 'JPY'));
    expect(r.lines.find((l) => l.key === 'purchase_conversion')!.original).toEqual(A(282, 'JPY'));
    expect(r.lines.find((l) => l.key === 'payout_conversion')!.original).toEqual(A(193, 'USD'));
    expect(r.breakEvenSellingPrice).toEqual(A(14255, 'USD'));
    expect(r.maxPurchasePrice).toEqual(A(10412, 'JPY'));
  });
});

describe('guards', () => {
  it('never guesses a missing exchange rate', () => {
    expect(() => calculate({ ...scenarioB, rates: [] })).toThrow(CalcError);
    try {
      calculate({ ...scenarioB, rates: [] });
    } catch (e) {
      expect((e as CalcError).code).toBe('missing_rate');
      expect((e as CalcError).detail).toEqual({ from: 'GBP', to: 'USD' });
    }
  });
  it('rejects invalid input', () => {
    expect(() => calculate({ ...scenarioA, purchasePrice: A(-1, 'USD') })).toThrow(/negative/);
    expect(() => calculate({ ...scenarioA, marketplaceFee: { rateBps: 10001, fixed: null, appliesToShipping: true } })).toThrow(/between 0 and 100/);
    expect(() => calculate({ ...scenarioA, shippingCharged: A(100, 'EUR') })).toThrow(/selling currency/);
    expect(() => calculate({ ...scenarioA, purchasePrice: A(1, 'XYZ') })).toThrow(/unknown currency/);
  });
  it('reports when no selling price can break even', () => {
    const r = calculate({ ...scenarioA, marketplaceFee: { rateBps: 9000, fixed: null, appliesToShipping: true }, paymentFee: { rateBps: 1000, fixed: null } });
    expect(r.breakEvenSellingPrice).toBeNull();
    expect(r.warnings.join(' ')).toMatch(/100 %/);
  });
  it('max purchase price honours a margin target too', () => {
    const r = calculate({ ...scenarioA, targets: { roiBps: null, marginBps: 3000 } });
    const at = computeCore({ ...scenarioA, purchasePrice: r.maxPurchasePrice! });
    const above = computeCore({ ...scenarioA, purchasePrice: A(r.maxPurchasePrice!.amountMinor + 1n, 'USD') });
    expect(at.marginBps!).toBeGreaterThanOrEqual(3000);
    expect(above.marginBps!).toBeLessThan(3000);
  });
  it('break-even of a free item is zero', () => {
    expect(breakEvenSellingPrice(base({ sellingPrice: A(500, 'USD') }))).toEqual(A(0, 'USD'));
  });
});

describe('sensitivity', () => {
  const s = sensitivity(scenarioA);
  it('builds a price × shipping grid whose centre equals the base calculation', () => {
    expect(s.prices).toEqual([8000n, 9000n, 10000n, 11000n, 12000n]);
    expect(s.shippingCosts).toEqual([600n, 900n, 1200n, 1500n, 1800n]);
    expect(s.rows[2]![2]!.netProfit).toBe(2739n);
    expect(s.kind).toBe('estimate');
  });
  it('profit rises with price and falls with shipping; break-even rises with shipping', () => {
    for (const row of s.rows) for (let i = 1; i < row.length; i++) expect(row[i]!.netProfit > row[i - 1]!.netProfit).toBe(true);
    for (let j = 1; j < s.rows.length; j++) expect(s.rows[j]![2]!.netProfit < s.rows[j - 1]![2]!.netProfit).toBe(true);
    expect(s.breakEvenByShipping[2]).toBe(6842n);
    for (let j = 1; j < s.breakEvenByShipping.length; j++) expect(s.breakEvenByShipping[j]! > s.breakEvenByShipping[j - 1]!).toBe(true);
  });
  it('works across currencies (scenario D)', () => {
    const d = sensitivity(scenarioD);
    expect(d.rows[2]![2]!.netProfit).toBe(507n);
    expect(d.sellingCurrency).toBe('USD');
    expect(d.shippingCurrency).toBe('JPY');
  });
});
