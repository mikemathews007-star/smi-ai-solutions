/**
 * Evidence-weighted opportunity ranking.
 *
 * Rules:
 *  - An opportunity is ranked only when both prices exist as recorded evidence:
 *    - a buy price recorded or received (never assumed);
 *    - a resale estimate computed from recorded data, or one the user entered (labelled as such).
 *  - Otherwise it is listed under "needs evidence" with the reasons, and never ranked.
 *  - Projected profit uses the same exact engine as the calculator (@platform/profit).
 *  - Score = projected net profit × evidence confidence. Every factor of the confidence
 *    is returned so the UI can show exactly why an opportunity ranks where it does.
 *  - Losses are not discounted: a loss stays a loss, so low confidence never makes it look better.
 */
import { type Amount, CalcError, type CalcInput, type FxRate, computeCore } from '@platform/profit';
import { type PriceEvidence, type Provenance, type VerificationStatus, ageDays, priceProvenance, verificationStatus } from './verification';

export type ResaleBasis = 'your_sales' | 'completed_sales' | 'active_listings_p25' | 'user_estimate';

export interface ResaleInput {
  price: Amount;
  basis: ResaleBasis;
  sampleSize: number | null;
}

export interface Assumptions {
  resultCurrency: string;
  /** Applied to the buy price as a cost (0 when buying tax-exempt). */
  salesTaxBps: number;
  shippingCost: Amount | null;
  packaging: Amount | null;
  /** null until the business saves fee settings for the marketplace — never defaulted. */
  marketplaceFee: { rateBps: number; fixed: Amount | null; appliesToShipping: boolean } | null;
  paymentFee: { rateBps: number; fixed: Amount | null };
  purchaseConversionBps: number;
  payoutConversionBps: number;
}

export interface Candidate {
  id: string;
  buy: Amount;
  evidence: PriceEvidence;
  resale: ResaleInput | null;
  /** Authorized sell-through in basis points, when known (never computed from asking prices alone). */
  sellThroughBps: number | null;
}

export type FactorKey = 'buy_evidence' | 'recency' | 'resale_basis' | 'demand';

export interface Factor {
  key: FactorKey;
  /** Multiplier in basis points (10000 = 1.0). */
  bps: number;
  /** Machine-readable reason, translated by the UI. */
  reason: string;
}

export type NeedsEvidenceReason =
  | 'no_resale_estimate'
  | 'no_assumptions'
  | 'no_fee_settings'
  | 'missing_rate'
  | 'expired'
  | 'invalid_input';

export interface Evaluated {
  id: string;
  verification: VerificationStatus;
  provenance: { buy: Provenance; resale: Provenance | null; profit: 'estimate' };
  ageDays: number;
  outcome:
    | {
        kind: 'ranked';
        currency: string;
        netProfit: bigint;
        roiBps: number | null;
        marginBps: number | null;
        confidenceBps: number;
        factors: Factor[];
        /** Evidence-adjusted net profit, in the result currency's minor units. */
        score: bigint;
      }
    | { kind: 'needs_evidence'; reasons: NeedsEvidenceReason[]; detail?: Record<string, string> };
}

export const BUY_EVIDENCE_BPS: Record<Exclude<VerificationStatus, 'expired'>, number> = {
  verified: 10000,
  corroborated: 9000,
  unverified: 7000,
  disputed: 3000,
};

export const RESALE_BASIS_BPS: Record<ResaleBasis, number> = {
  your_sales: 10000,
  completed_sales: 9500,
  active_listings_p25: 7000,
  user_estimate: 5000,
};

/** ≤ 1 day, ≤ 3 days, ≤ 7 days, ≤ 14 days. Older prices are expired (see verification). */
export function recencyBps(days: number): number {
  if (days <= 1) return 10000;
  if (days <= 3) return 9000;
  if (days <= 7) return 7500;
  return 5000;
}

/** Unknown demand is neutral-low (8000), not assumed good. */
export function demandBps(sellThroughBps: number | null): { bps: number; reason: string } {
  if (sellThroughBps === null) return { bps: 8000, reason: 'demand_unknown' };
  if (sellThroughBps >= 5000) return { bps: 10000, reason: 'sell_through_high' };
  if (sellThroughBps >= 2000) return { bps: 9000, reason: 'sell_through_medium' };
  if (sellThroughBps >= 500) return { bps: 7500, reason: 'sell_through_low' };
  return { bps: 6000, reason: 'sell_through_very_low' };
}

/** Product of factors in bps, rounded half up. */
function combine(factors: Factor[]): number {
  let acc = 10000n;
  for (const f of factors) acc = (acc * BigInt(f.bps) + 5000n) / 10000n;
  return Number(acc);
}

export interface EvaluateContext {
  /** null until the business saves its sourcing assumptions (shipping, packaging, tax) — never defaulted. */
  assumptions: Assumptions | null;
  minorUnits: Record<string, number>;
  rates: FxRate[];
  now: Date;
}

export function evaluate(c: Candidate, ctx: EvaluateContext): Evaluated {
  const verification = verificationStatus(c.evidence, ctx.now);
  const age = ageDays(c.evidence.observedAt, ctx.now);
  const provenance = { buy: priceProvenance(c.evidence), resale: c.resale ? ('estimate' as const) : null, profit: 'estimate' as const };
  const base = { id: c.id, verification, provenance, ageDays: age };

  const reasons: NeedsEvidenceReason[] = [];
  if (verification === 'expired') reasons.push('expired');
  if (!c.resale) reasons.push('no_resale_estimate');
  if (!ctx.assumptions) reasons.push('no_assumptions');
  else if (!ctx.assumptions.marketplaceFee) reasons.push('no_fee_settings');
  const a = ctx.assumptions;
  if (reasons.length || !c.resale || !a || !a.marketplaceFee) return { ...base, outcome: { kind: 'needs_evidence', reasons } };

  const input: CalcInput = {
    resultCurrency: a.resultCurrency,
    minorUnits: ctx.minorUnits,
    rates: ctx.rates,
    purchasePrice: c.buy,
    salesTax: a.salesTaxBps ? { kind: 'rate', bps: a.salesTaxBps } : { kind: 'none' },
    importDuty: { kind: 'none' },
    sellingPrice: c.resale.price,
    shippingCharged: null,
    marketplaceFee: a.marketplaceFee,
    paymentFee: a.paymentFee,
    shippingCost: a.shippingCost,
    packaging: a.packaging,
    otherExpenses: [],
    purchaseConversionBps: c.buy.currency === a.resultCurrency ? 0 : a.purchaseConversionBps,
    payoutConversionBps: c.resale.price.currency === a.resultCurrency ? 0 : a.payoutConversionBps,
    targets: { roiBps: null, marginBps: null },
  };

  let core;
  try {
    core = computeCore(input);
  } catch (err) {
    if (err instanceof CalcError) {
      return { ...base, outcome: { kind: 'needs_evidence', reasons: [err.code === 'missing_rate' ? 'missing_rate' : 'invalid_input'], detail: err.detail } };
    }
    throw err;
  }

  const d = demandBps(c.sellThroughBps);
  const factors: Factor[] = [
    { key: 'buy_evidence', bps: BUY_EVIDENCE_BPS[verification as Exclude<VerificationStatus, 'expired'>], reason: verification },
    { key: 'recency', bps: recencyBps(age), reason: age <= 1 ? 'within_1_day' : age <= 3 ? 'within_3_days' : age <= 7 ? 'within_7_days' : 'within_14_days' },
    { key: 'resale_basis', bps: RESALE_BASIS_BPS[c.resale.basis], reason: c.resale.basis },
    { key: 'demand', bps: d.bps, reason: d.reason },
  ];
  const confidenceBps = combine(factors);
  const net = core.netProfit;
  const score = net > 0n ? (net * BigInt(confidenceBps)) / 10000n : net;

  return {
    ...base,
    outcome: { kind: 'ranked', currency: a.resultCurrency, netProfit: net, roiBps: core.roiBps, marginBps: core.marginBps, confidenceBps, factors, score },
  };
}

export interface RankFilters {
  minProfitMinor?: bigint | null;
  minRoiBps?: number | null;
  verification?: VerificationStatus[] | null;
}

/**
 * Applies profit/ROI/verification filters and orders ranked opportunities by:
 *  1. score, descending;
 *  2. confidence, descending;
 *  3. fresher evidence first;
 *  4. id.
 * Profit filters can only be met by ranked opportunities — an opportunity without
 * evidence never "passes" a profit filter.
 */
export function rank(items: Evaluated[], f: RankFilters = {}): { ranked: Evaluated[]; needsEvidence: Evaluated[] } {
  const statusOk = (e: Evaluated) => !f.verification?.length || f.verification.includes(e.verification);
  const ranked = items.filter((e) => {
    if (e.outcome.kind !== 'ranked' || !statusOk(e)) return false;
    if (f.minProfitMinor != null && e.outcome.netProfit < f.minProfitMinor) return false;
    if (f.minRoiBps != null && (e.outcome.roiBps === null || e.outcome.roiBps < f.minRoiBps)) return false;
    return true;
  });
  ranked.sort((x, y) => {
    const a = x.outcome as Extract<Evaluated['outcome'], { kind: 'ranked' }>;
    const b = y.outcome as Extract<Evaluated['outcome'], { kind: 'ranked' }>;
    if (a.score !== b.score) return a.score > b.score ? -1 : 1;
    if (a.confidenceBps !== b.confidenceBps) return b.confidenceBps - a.confidenceBps;
    if (x.ageDays !== y.ageDays) return x.ageDays - y.ageDays;
    return x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
  });
  const needsEvidence = items.filter((e) => e.outcome.kind === 'needs_evidence' && statusOk(e) && f.minProfitMinor == null && f.minRoiBps == null);
  return { ranked, needsEvidence };
}
