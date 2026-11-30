// Prices, fees and rates here are ILLUSTRATIVE test inputs, not market data.
import { describe, expect, it } from 'vitest';
import { type Assumptions, type Candidate, type EvaluateContext, evaluate, rank, recencyBps } from '../src/ranking';
import { verificationStatus } from '../src/verification';

const NOW = new Date('2026-11-29T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const A = (n: number, currency = 'USD') => ({ amountMinor: BigInt(n), currency });

const assumptions: Assumptions = {
  resultCurrency: 'USD',
  salesTaxBps: 0,
  shippingCost: A(800),
  packaging: A(100),
  marketplaceFee: { rateBps: 1325, fixed: A(40), appliesToShipping: true },
  paymentFee: { rateBps: 0, fixed: null },
  purchaseConversionBps: 0,
  payoutConversionBps: 0,
};
const ctx: EvaluateContext = { assumptions, minorUnits: { USD: 2, CAD: 2, JPY: 0 }, rates: [], now: NOW };

const cand = (over: Partial<Candidate> & { id: string }): Candidate => ({
  buy: A(2000),
  evidence: { source: 'authorized_feed', observedAt: hoursAgo(12) },
  resale: { price: A(4000), basis: 'your_sales', sampleSize: 6 },
  sellThroughBps: null,
  ...over,
});

describe('verification status', () => {
  it('derives status only from recorded evidence', () => {
    const at = hoursAgo(5);
    expect(verificationStatus({ source: 'authorized_feed', observedAt: at }, NOW)).toBe('verified');
    expect(verificationStatus({ source: 'community', observedAt: at, authorizedMatch: true }, NOW)).toBe('verified');
    expect(verificationStatus({ source: 'community', observedAt: at }, NOW)).toBe('unverified');
    expect(verificationStatus({ source: 'your_team', observedAt: at }, NOW)).toBe('unverified');
    expect(verificationStatus({ source: 'community', observedAt: at, confirms: 1 }, NOW)).toBe('corroborated');
    expect(verificationStatus({ source: 'community', observedAt: at, confirms: 1, disputes: 1 }, NOW)).toBe('corroborated');
    expect(verificationStatus({ source: 'community', observedAt: at, confirms: 1, disputes: 2 }, NOW)).toBe('disputed');
    expect(verificationStatus({ source: 'community', observedAt: at, soldOut: 2 }, NOW)).toBe('expired');
    expect(verificationStatus({ source: 'community', observedAt: at, expiresAt: hoursAgo(1) }, NOW)).toBe('expired');
    expect(verificationStatus({ source: 'community', observedAt: at, withdrawn: true }, NOW)).toBe('expired');
    // Even licensed-feed prices expire with age.
    expect(verificationStatus({ source: 'authorized_feed', observedAt: hoursAgo(15 * 24) }, NOW)).toBe('expired');
  });
});

describe('evaluate', () => {
  it('computes projected profit with the calculator engine and shows every confidence factor', () => {
    // fee = 13.25 % × 40.00 + 0.40 = 5.70; expenses = 5.70 + 8.00 + 1.00 = 14.70
    // net = 40.00 − 20.00 − 14.70 = 5.30; ROI 26.50 %; margin 13.25 %
    // confidence = 1.0 (verified) × 1.0 (≤1 day) × 1.0 (your sales) × 0.8 (demand unknown) = 0.8 → score 4.24
    const e = evaluate(cand({ id: 'a' }), ctx);
    expect(e.provenance).toEqual({ buy: 'verified', resale: 'estimate', profit: 'estimate' });
    expect(e.outcome).toMatchObject({ kind: 'ranked', netProfit: 530n, roiBps: 2650, marginBps: 1325, confidenceBps: 8000, score: 424n });
    if (e.outcome.kind !== 'ranked') throw new Error();
    expect(e.outcome.factors.map((f) => [f.key, f.bps, f.reason])).toEqual([
      ['buy_evidence', 10000, 'verified'],
      ['recency', 10000, 'within_1_day'],
      ['resale_basis', 10000, 'your_sales'],
      ['demand', 8000, 'demand_unknown'],
    ]);
  });

  it('discounts weaker evidence multiplicatively', () => {
    // 0.9 corroborated × 0.9 (2 days) × 0.7 (asking prices) × 0.9 (sell-through 30 %) = 0.5103 → 5.30 × 0.5103 = 2.70
    const e = evaluate(
      cand({ id: 'b', evidence: { source: 'community', observedAt: hoursAgo(48), confirms: 1 }, resale: { price: A(4000), basis: 'active_listings_p25', sampleSize: 12 }, sellThroughBps: 3000 }),
      ctx,
    );
    expect(e.provenance.buy).toBe('user_submitted');
    expect(e.outcome).toMatchObject({ kind: 'ranked', confidenceBps: 5103, score: 270n });
  });

  it('never ranks without a resale estimate or with an expired price', () => {
    expect(evaluate(cand({ id: 'c', resale: null }), ctx).outcome).toEqual({ kind: 'needs_evidence', reasons: ['no_resale_estimate'] });
    expect(evaluate(cand({ id: 'd', evidence: { source: 'community', observedAt: hoursAgo(2), soldOut: 2 } }), ctx).outcome).toEqual({
      kind: 'needs_evidence',
      reasons: ['expired'],
    });
  });

  it('never defaults missing fee settings or cost assumptions', () => {
    expect(evaluate(cand({ id: 'h' }), { ...ctx, assumptions: null }).outcome).toEqual({ kind: 'needs_evidence', reasons: ['no_assumptions'] });
    expect(evaluate(cand({ id: 'h', resale: null }), { ...ctx, assumptions: { ...assumptions, marketplaceFee: null } }).outcome).toEqual({
      kind: 'needs_evidence',
      reasons: ['no_resale_estimate', 'no_fee_settings'],
    });
  });

  it('asks for an exchange rate instead of assuming one', () => {
    const e = evaluate(cand({ id: 'e', buy: A(2500, 'CAD') }), ctx);
    expect(e.outcome).toEqual({ kind: 'needs_evidence', reasons: ['missing_rate'], detail: { from: 'CAD', to: 'USD' } });
    // With a rate it ranks, and the purchase-side conversion cost applies.
    const withRate = evaluate(cand({ id: 'e', buy: A(2500, 'CAD') }), {
      ...ctx,
      assumptions: { ...assumptions, purchaseConversionBps: 300 },
      rates: [{ from: 'CAD', to: 'USD', rate: '0.72', rateDate: '2026-11-28', source: 'user_supplied' }],
    });
    // cost = 25.00 CAD × 0.72 = 18.00 + 3 % = 0.54 → 18.54; net = 40.00 − 18.54 − 14.70 = 6.76
    expect(withRate.outcome).toMatchObject({ kind: 'ranked', netProfit: 676n });
  });

  it('handles zero-decimal currencies exactly', () => {
    const e = evaluate(cand({ id: 'f', buy: A(1500, 'JPY') }), {
      ...ctx,
      rates: [{ from: 'JPY', to: 'USD', rate: '0.0066', rateDate: '2026-11-28', source: 'user_supplied' }],
    });
    // ¥1,500 × 0.0066 = $9.90; net = 40.00 − 9.90 − 14.70 = 15.40
    expect(e.outcome).toMatchObject({ kind: 'ranked', netProfit: 1540n });
  });

  it('does not soften losses with low confidence', () => {
    const e = evaluate(cand({ id: 'g', buy: A(3000), evidence: { source: 'community', observedAt: hoursAgo(2), disputes: 1 } }), ctx);
    // net = 40.00 − 30.00 − 14.70 = −4.70; score stays −4.70
    expect(e.outcome).toMatchObject({ kind: 'ranked', netProfit: -470n, score: -470n });
  });

  it('recency steps', () => {
    expect([0.5, 1, 2, 3, 5, 7, 10, 14].map(recencyBps)).toEqual([10000, 10000, 9000, 9000, 7500, 7500, 5000, 5000]);
  });
});

describe('rank', () => {
  const items = [
    evaluate(cand({ id: 'weak', evidence: { source: 'community', observedAt: hoursAgo(100) }, resale: { price: A(6000), basis: 'user_estimate', sampleSize: null } }), ctx),
    evaluate(cand({ id: 'strong' }), ctx),
    evaluate(cand({ id: 'strong-older', evidence: { source: 'authorized_feed', observedAt: hoursAgo(30) } }), ctx),
    evaluate(cand({ id: 'loss', buy: A(3000) }), ctx),
    evaluate(cand({ id: 'none', resale: null }), ctx),
  ];

  it('orders by evidence-adjusted profit, keeping unproven items apart', () => {
    // weak: net = 60.00 − 20.00 − (7.95 + 0.40 + 9.00) = 22.65; conf 0.7 × 0.75 × 0.5 × 0.8 = 0.21 → 4.75
    // strong: 4.24; strong-older (30 h → 0.9): 3.82; loss: −4.70
    const r = rank(items);
    expect(r.ranked.map((e) => e.id)).toEqual(['weak', 'strong', 'strong-older', 'loss']);
    expect(r.ranked[0]!.outcome).toMatchObject({ score: 475n, confidenceBps: 2100 });
    expect(r.needsEvidence.map((e) => e.id)).toEqual(['none']);
  });

  it('profit and ROI filters only pass ranked items', () => {
    expect(rank(items, { minProfitMinor: 1000n }).ranked.map((e) => e.id)).toEqual(['weak']);
    expect(rank(items, { minProfitMinor: 0n }).needsEvidence).toEqual([]);
    expect(rank(items, { minRoiBps: 2000 }).ranked.map((e) => e.id)).toEqual(['weak', 'strong', 'strong-older']);
    expect(rank(items, { verification: ['verified'] }).ranked.map((e) => e.id)).toEqual(['strong', 'strong-older', 'loss']);
  });
});
