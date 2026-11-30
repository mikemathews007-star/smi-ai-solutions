import { describe, expect, it } from 'vitest';
import { demandIndicators, estimateResale, median, quantile, summarizeActive } from '../src/analytics';
import { actualFeeRateBps, bps, estimateFees } from '../src/fees';
import type { ListingObservation } from '../src/types';

const L = (o: Partial<ListingObservation>): ListingObservation => ({
  kind: 'active_asking', marketplaceId: 'EBAY_US', externalId: Math.random().toString(), title: null, matchMethod: 'gtin',
  epid: null, condition: 'new', conditionId: '1000', conditionLabel: 'New', buyingOptions: ['FIXED_PRICE'], currency: 'USD',
  priceMinor: 1000n, shipping: { type: 'unknown', costMinor: null }, sellerRef: 'a', sellerFeedbackScore: 50,
  sellerFeedbackPercentage: 99, sellerAccountType: 'INDIVIDUAL', bidCount: null, watchCount: null, itemCountry: 'US',
  url: null, createdAt: null, endsAt: null, categoryIds: [], ...o,
});

describe('quantiles', () => {
  it('computes median and nearest-rank quantiles on bigints', () => {
    expect(median([3n, 1n, 2n])).toBe(2n);
    expect(median([1n, 2n, 3n, 4n])).toBe(2n); // (2+3)/2 floored in minor units
    expect(quantile([10n, 20n, 30n, 40n], 0.25)).toBe(10n);
    expect(median([])).toBeNull();
  });
});

describe('summarizeActive', () => {
  const listings = [
    L({ priceMinor: 12999n, sellerRef: 's1', sellerFeedbackScore: 15000, sellerAccountType: 'BUSINESS', shipping: { type: 'free', costMinor: 0n }, watchCount: 12 }),
    L({ priceMinor: 13900n, sellerRef: 's2', sellerFeedbackScore: 250, shipping: { type: 'fixed', costMinor: 1250n } }),
    L({ priceMinor: 9500n, sellerRef: 's1', sellerFeedbackScore: 15000, sellerAccountType: 'BUSINESS', condition: 'used', buyingOptions: ['AUCTION'], bidCount: 4 }),
    L({ priceMinor: 100n, matchMethod: 'keyword', sellerRef: 's9' }), // unverified: excluded
    L({ priceMinor: 5000n, currency: 'GBP' }),                         // other currency: excluded
  ];

  it('excludes keyword hits and other currencies; reports asking-price spread and shipping', () => {
    const s = summarizeActive(listings, 37, 'USD');
    expect(s).toMatchObject({ basis: 'active_listings', sampleSize: 3, totalListings: 37, min: 9500n, median: 12999n, max: 13900n, shippingKnownCount: 2, freeShippingCount: 1, auctionCount: 1, watchCountTotal: 12 });
    expect(s.totalMedian).toBe((12999n + 15150n) / 2n);
    // Fixed-price with known shipping only (the auction has unknown shipping): 12999, 15150 → p25 = 12999.
    expect(s).toMatchObject({ fixedTotalP25: 12999n, fixedTotalCount: 2 });
  });

  it('describes seller competition', () => {
    const c = summarizeActive(listings, 37, 'USD').competition;
    expect(c).toMatchObject({ sellerCount: 2, topSellerShareBps: 6667, businessSellers: 1, individualSellers: 1 });
    expect(c.feedback).toMatchObject({ under1k: 1, atLeast10k: 1 });
  });

  it('can filter by condition', () => {
    expect(summarizeActive(listings, 37, 'USD', 'used').sampleSize).toBe(1);
  });
});

describe('demand indicators', () => {
  const active = summarizeActive([L({ watchCount: 5 })], 40, 'USD');
  it('reports supply and interest without inventing sales', () => {
    const d = demandIndicators({ active, listings: [L({ bidCount: 3, buyingOptions: ['AUCTION'] })] });
    expect(d.map((i) => i.key)).toEqual(['active_supply', 'watchers', 'auction_bids']);
    expect(d.find((i) => i.key === 'sell_through')).toBeUndefined();
  });
  it('adds sold-based indicators only with authorized sold data', () => {
    const d = demandIndicators({ active, sold: { totalSoldQuantity: 10, windowDays: 90 }, yourSales: { units: 2, windowDays: 90 } });
    expect(d.find((i) => i.key === 'sell_through')).toMatchObject({ value: 2000, unit: 'bps', source: 'authorized_sold_data' });
    expect(d.find((i) => i.key === 'your_sales')).toMatchObject({ value: 2, source: 'your_sales' });
  });
});

describe('estimateResale', () => {
  const none = { currency: 'USD', yourSales: [], completedSales: [], activeTotals: [] };
  it('returns nothing without enough evidence', () => {
    expect(estimateResale(none)).toBeNull();
    expect(estimateResale({ ...none, activeTotals: [1n, 2n, 3n, 4n] })).toBeNull();
  });
  it('prefers your sales, then authorized completed sales, then asking prices (labelled)', () => {
    expect(estimateResale({ ...none, yourSales: [100n, 120n, 140n], completedSales: [1n, 1n, 1n] })).toMatchObject({ method: 'your_sales_median', valueMinor: 120n, kind: 'estimated_resale' });
    expect(estimateResale({ ...none, completedSales: [200n, 100n, 300n] })).toMatchObject({ method: 'completed_sales_median', valueMinor: 200n });
    const a = estimateResale({ ...none, activeTotals: [500n, 100n, 300n, 200n, 400n] })!;
    expect(a).toMatchObject({ method: 'active_listings_p25', valueMinor: 200n, confidence: 'low' });
    expect(a.caveats.join(' ')).toMatch(/ASKING prices/);
  });
});

describe('fees', () => {
  const profile = { currency: 'USD', finalValueFeeBps: 1325, perOrderFeeMinor: 40n, promotedListingBps: 200, otherFeeBps: 0, feeAppliesToShipping: true };
  it('estimates from the user fee settings, with exact rounding', () => {
    const f = estimateFees(profile, 12999n, 1250n);
    // 13.25% of 142.49 = 18.879925 → 18.88; promoted 2% of 129.99 = 2.5998 → 2.60
    expect(f).toMatchObject({ kind: 'estimate', basis: 'user_fee_settings', finalValueFeeMinor: 1888n, promotedMinor: 260n, perOrderFeeMinor: 40n, totalMinor: 2188n });
    expect(estimateFees({ ...profile, feeAppliesToShipping: false }, 12999n, 1250n).finalValueFeeMinor).toBe(1722n);
    expect(bps(1n, 5000)).toBe(1n); // half rounds up
  });
  it('derives the actual fee rate from real sales', () => {
    expect(actualFeeRateBps([{ grossMinor: 10000n, feesMinor: 1330n }, { grossMinor: 5000n, feesMinor: 700n }])).toBe(1353);
    expect(actualFeeRateBps([])).toBeNull();
  });
});
