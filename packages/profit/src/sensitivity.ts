// Sensitivity analysis: how projected profit moves with the selling price and
// the shipping cost. Each cell is a full, exact recalculation.
import { type CalcInput, breakEvenSellingPrice, computeCore } from './calculator';
import { roundDiv } from './money';

export const DEFAULT_PRICE_STEPS_BPS = [-2000, -1000, 0, 1000, 2000];   // −20 % … +20 %
export const DEFAULT_SHIPPING_STEPS_BPS = [-5000, -2500, 0, 2500, 5000]; // −50 % … +50 %

export interface SensitivityCell {
  sellingPriceMinor: bigint;
  shippingCostMinor: bigint;
  netProfit: bigint;
  marginBps: number | null;
  roiBps: number | null;
}

export interface Sensitivity {
  kind: 'estimate';
  resultCurrency: string;
  sellingCurrency: string;
  shippingCurrency: string | null;
  prices: bigint[];
  shippingCosts: bigint[];
  /** rows[shippingIndex][priceIndex] */
  rows: SensitivityCell[][];
  /** Break-even selling price for each shipping cost. */
  breakEvenByShipping: Array<bigint | null>;
}

const step = (base: bigint, stepBps: number) => {
  const v = base + roundDiv(base * BigInt(stepBps), 10000n);
  return v < 0n ? 0n : v;
};

export function sensitivity(
  input: CalcInput,
  priceSteps: number[] = DEFAULT_PRICE_STEPS_BPS,
  shippingSteps: number[] = DEFAULT_SHIPPING_STEPS_BPS,
): Sensitivity {
  const prices = [...new Set(priceSteps.map((s) => step(input.sellingPrice.amountMinor, s)))].sort((a, b) => (a < b ? -1 : 1));
  const baseShip = input.shippingCost?.amountMinor ?? 0n;
  const ships = input.shippingCost
    ? [...new Set(shippingSteps.map((s) => step(baseShip, s)))].sort((a, b) => (a < b ? -1 : 1))
    : [0n];
  const withShip = (s: bigint): CalcInput => (input.shippingCost ? { ...input, shippingCost: { ...input.shippingCost, amountMinor: s } } : input);
  const rows = ships.map((s) =>
    prices.map((p) => {
      const r = computeCore({ ...withShip(s), sellingPrice: { ...input.sellingPrice, amountMinor: p } });
      return { sellingPriceMinor: p, shippingCostMinor: s, netProfit: r.netProfit, marginBps: r.marginBps, roiBps: r.roiBps };
    }),
  );
  return {
    kind: 'estimate',
    resultCurrency: input.resultCurrency,
    sellingCurrency: input.sellingPrice.currency,
    shippingCurrency: input.shippingCost?.currency ?? null,
    prices,
    shippingCosts: ships,
    rows,
    breakEvenByShipping: ships.map((s) => breakEvenSellingPrice(withShip(s))?.amountMinor ?? null),
  };
}
