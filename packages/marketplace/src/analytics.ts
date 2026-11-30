// Turning observations into intelligence. Every number says what it is built
// from; nothing here fills gaps with assumptions.
import type { ItemCondition, ListingObservation, SoldObservation } from './types';

/** Nearest-rank quantile of a sorted bigint array (q in [0,1]). */
export function quantile(sorted: bigint[], q: number): bigint | null {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[idx]!;
}

export function median(values: bigint[]): bigint | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2n;
}

const sortBig = (xs: bigint[]) => [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

export interface ActiveSummary {
  basis: 'active_listings';
  currency: string;
  condition: ItemCondition | 'all';
  sampleSize: number;
  totalListings: number;
  /** Item price only. */
  min: bigint | null;
  p25: bigint | null;
  median: bigint | null;
  p75: bigint | null;
  max: bigint | null;
  /** Item + shipping, only over listings whose shipping cost is known. */
  totalMedian: bigint | null;
  shippingKnownCount: number;
  /** Lower quartile of item + shipping over FIXED-PRICE listings with known shipping (the resale-estimate input). */
  fixedTotalP25: bigint | null;
  fixedTotalCount: number;
  freeShippingCount: number;
  auctionCount: number;
  watchCountTotal: number | null;
  competition: Competition;
}

export interface Competition {
  sellerCount: number;
  /** Share of sampled listings held by the seller with the most listings. */
  topSellerShareBps: number | null;
  businessSellers: number;
  individualSellers: number;
  feedback: { under100: number; under1k: number; under10k: number; atLeast10k: number; unknown: number };
}

/**
 * Summary of ACTIVE (asking) listings matched by barcode or catalog id.
 * Keyword matches are excluded — they may be different products.
 */
export function summarizeActive(
  listings: ListingObservation[],
  totalListings: number,
  currency: string,
  condition: ItemCondition | 'all' = 'all',
): ActiveSummary {
  const pool = listings.filter(
    (l) => l.matchMethod !== 'keyword' && l.currency === currency && (condition === 'all' || l.condition === condition),
  );
  const prices = sortBig(pool.map((l) => l.priceMinor));
  const totals = pool.filter((l) => l.shipping.costMinor !== null).map((l) => l.priceMinor + l.shipping.costMinor!);
  const fixedTotals = sortBig(
    pool.filter((l) => l.buyingOptions.includes('FIXED_PRICE') && l.shipping.costMinor !== null).map((l) => l.priceMinor + l.shipping.costMinor!),
  );
  const watch = pool.map((l) => l.watchCount).filter((w): w is number => w !== null);
  return {
    basis: 'active_listings',
    currency,
    condition,
    sampleSize: pool.length,
    totalListings,
    min: prices[0] ?? null,
    p25: quantile(prices, 0.25),
    median: median(prices),
    p75: quantile(prices, 0.75),
    max: prices.at(-1) ?? null,
    totalMedian: median(totals),
    shippingKnownCount: totals.length,
    fixedTotalP25: quantile(fixedTotals, 0.25),
    fixedTotalCount: fixedTotals.length,
    freeShippingCount: pool.filter((l) => l.shipping.type === 'free').length,
    auctionCount: pool.filter((l) => l.buyingOptions.includes('AUCTION')).length,
    watchCountTotal: watch.length ? watch.reduce((a, b) => a + b, 0) : null,
    competition: competition(pool),
  };
}

export function competition(listings: ListingObservation[]): Competition {
  const bySeller = new Map<string, ListingObservation[]>();
  for (const l of listings) if (l.sellerRef) bySeller.set(l.sellerRef, [...(bySeller.get(l.sellerRef) ?? []), l]);
  const sellers = [...bySeller.values()].map((ls) => ls[0]!);
  const top = Math.max(0, ...[...bySeller.values()].map((ls) => ls.length));
  const fb = { under100: 0, under1k: 0, under10k: 0, atLeast10k: 0, unknown: 0 };
  for (const s of sellers) {
    const f = s.sellerFeedbackScore;
    if (f === null) fb.unknown++;
    else if (f < 100) fb.under100++;
    else if (f < 1000) fb.under1k++;
    else if (f < 10000) fb.under10k++;
    else fb.atLeast10k++;
  }
  return {
    sellerCount: bySeller.size,
    topSellerShareBps: listings.length && bySeller.size ? Math.round((top * 10000) / listings.length) : null,
    businessSellers: sellers.filter((s) => s.sellerAccountType === 'BUSINESS').length,
    individualSellers: sellers.filter((s) => s.sellerAccountType === 'INDIVIDUAL').length,
    feedback: fb,
  };
}

// ---------------------------------------------------------------------------
// Demand indicators — each with its source and caveat
// ---------------------------------------------------------------------------
export interface DemandIndicator {
  key: 'active_supply' | 'watchers' | 'auction_bids' | 'sold_in_window' | 'sell_through' | 'your_sales';
  value: number;
  /** For ratios: basis points. */
  unit: 'count' | 'bps';
  source: 'marketplace_listings' | 'authorized_sold_data' | 'your_sales';
  caveat: string;
}

export function demandIndicators(input: {
  active?: ActiveSummary | null;
  listings?: ListingObservation[];
  sold?: { totalSoldQuantity: number; windowDays: number } | null;
  yourSales?: { units: number; windowDays: number } | null;
}): DemandIndicator[] {
  const out: DemandIndicator[] = [];
  if (input.active) {
    out.push({ key: 'active_supply', value: input.active.totalListings, unit: 'count', source: 'marketplace_listings', caveat: 'Listings currently for sale (supply), not sales.' });
    if (input.active.watchCountTotal !== null) {
      out.push({ key: 'watchers', value: input.active.watchCountTotal, unit: 'count', source: 'marketplace_listings', caveat: 'Watchers on the sampled listings; interest, not purchases.' });
    }
  }
  const bids = (input.listings ?? []).filter((l) => l.matchMethod !== 'keyword' && (l.bidCount ?? 0) > 0);
  if (bids.length) {
    out.push({ key: 'auction_bids', value: bids.reduce((a, l) => a + (l.bidCount ?? 0), 0), unit: 'count', source: 'marketplace_listings', caveat: 'Bids on active auctions in the sample.' });
  }
  if (input.sold) {
    out.push({ key: 'sold_in_window', value: input.sold.totalSoldQuantity, unit: 'count', source: 'authorized_sold_data', caveat: `Units sold in the last ${input.sold.windowDays} days, as reported by the authorized source.` });
    if (input.active && input.active.totalListings + input.sold.totalSoldQuantity > 0) {
      out.push({
        key: 'sell_through',
        value: Math.round((input.sold.totalSoldQuantity * 10000) / (input.sold.totalSoldQuantity + input.active.totalListings)),
        unit: 'bps',
        source: 'authorized_sold_data',
        caveat: 'Sold ÷ (sold + currently listed). Approximate: listing counts and sold units are not the same unit.',
      });
    }
  }
  if (input.yourSales && input.yourSales.units > 0) {
    out.push({ key: 'your_sales', value: input.yourSales.units, unit: 'count', source: 'your_sales', caveat: `Units your business sold in the last ${input.yourSales.windowDays} days.` });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Estimated resale price — a labelled calculation, never an observation
// ---------------------------------------------------------------------------
export interface ResaleEvidence {
  currency: string;
  /** The business's own sale prices per unit (most reliable). */
  yourSales: bigint[];
  /** Completed sale prices from an authorized source. */
  completedSales: bigint[];
  /** Active fixed-price asking prices incl. known shipping, matched by gtin/epid. */
  activeTotals: bigint[];
}

export interface ResaleEstimate {
  kind: 'estimated_resale';
  currency: string;
  valueMinor: bigint;
  method: 'your_sales_median' | 'completed_sales_median' | 'active_listings_p25';
  sampleSize: number;
  confidence: 'low' | 'medium' | 'high';
  caveats: string[];
}

const MIN_SALES = 3;
const MIN_ACTIVE = 5;

/**
 * Picks the strongest available evidence, in order: your own sales → authorized
 * completed sales → the lower quartile of active asking prices. Returns null
 * when there is not enough evidence; it never extrapolates.
 */
export function estimateResale(e: ResaleEvidence): ResaleEstimate | null {
  const conf = (n: number, hi: number, mid: number) => (n >= hi ? 'high' : n >= mid ? 'medium' : 'low') as ResaleEstimate['confidence'];
  if (e.yourSales.length >= MIN_SALES) {
    return { kind: 'estimated_resale', currency: e.currency, valueMinor: median(e.yourSales)!, method: 'your_sales_median', sampleSize: e.yourSales.length, confidence: conf(e.yourSales.length, 10, 5), caveats: ['Median of your own recorded sales; past results may not repeat.'] };
  }
  if (e.completedSales.length >= MIN_SALES) {
    return { kind: 'estimated_resale', currency: e.currency, valueMinor: median(e.completedSales)!, method: 'completed_sales_median', sampleSize: e.completedSales.length, confidence: conf(e.completedSales.length, 20, 8), caveats: ['Median of completed sales from an authorized source.'] };
  }
  if (e.activeTotals.length >= MIN_ACTIVE) {
    return {
      kind: 'estimated_resale',
      currency: e.currency,
      valueMinor: quantile(sortBig(e.activeTotals), 0.25)!,
      method: 'active_listings_p25',
      sampleSize: e.activeTotals.length,
      confidence: 'low',
      caveats: [
        'Based on ASKING prices of active listings (lower quartile, including shipping), not on completed sales.',
        'Items often sell below asking prices; treat as an upper-bound guide.',
      ],
    };
  }
  return null;
}

/** Summary of authorized completed-sale observations. */
export function summarizeSold(obs: SoldObservation[], currency: string) {
  const pool = obs.filter((o) => o.currency === currency);
  const prices = sortBig(pool.map((o) => o.priceMinor));
  return {
    basis: 'sold_observations' as const,
    sampleSize: pool.length,
    median: median(prices),
    min: prices[0] ?? null,
    max: prices.at(-1) ?? null,
    totalSoldQuantity: pool.reduce((a, o) => a + (o.totalSoldQuantity ?? 1), 0),
    lastSoldAt: pool.reduce<Date | null>((a, o) => (!a || o.soldAt > a ? o.soldAt : a), null),
  };
}
