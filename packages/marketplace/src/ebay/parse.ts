// Parsing eBay Browse / Marketplace Insights responses. Field names follow
// eBay's published OpenAPI specifications (buy_browse_v1, buy_marketplace_insights_v1_beta).
// Unknown or missing values stay null — nothing is filled in.
import { createHmac } from 'node:crypto';
import { decimalToMinor } from '@platform/retail';
import { z } from 'zod';
import { ebayConditionGroup } from '../conditions';
import type { ListingObservation, MatchMethod, Shipping, SoldObservation } from '../types';

const amount = z.object({ value: z.string().optional(), currency: z.string().optional() }).partial().optional();

export const itemSummarySchema = z
  .object({
    itemId: z.string(),
    title: z.string().optional(),
    price: amount,
    condition: z.string().optional(),
    conditionId: z.string().optional(),
    buyingOptions: z.array(z.string()).optional(),
    bidCount: z.number().optional(),
    watchCount: z.number().optional(),
    epid: z.string().optional(),
    itemWebUrl: z.string().optional(),
    itemCreationDate: z.string().optional(),
    itemEndDate: z.string().optional(),
    itemLocation: z.object({ country: z.string().optional() }).partial().optional(),
    categories: z.array(z.object({ categoryId: z.string().optional() }).partial()).optional(),
    seller: z
      .object({
        username: z.string().optional(),
        feedbackScore: z.number().optional(),
        feedbackPercentage: z.string().optional(),
        sellerAccountType: z.string().optional(),
      })
      .partial()
      .optional(),
    shippingOptions: z
      .array(z.object({ shippingCost: amount, shippingCostType: z.string().optional() }).partial())
      .optional(),
  })
  .passthrough();

export const searchResponseSchema = z
  .object({ total: z.number().optional(), itemSummaries: z.array(z.unknown()).optional() })
  .passthrough();

export const itemSalesSchema = z
  .object({
    itemId: z.string().optional(),
    title: z.string().optional(),
    conditionId: z.string().optional(),
    lastSoldPrice: amount,
    lastSoldDate: z.string().optional(),
    totalSoldQuantity: z.number().optional(),
  })
  .passthrough();

export const salesResponseSchema = z
  .object({ total: z.number().optional(), itemSales: z.array(z.unknown()).optional() })
  .passthrough();

const minor = (a: { value?: string; currency?: string } | undefined, minorUnit: number) =>
  a?.value !== undefined ? decimalToMinor(a.value, minorUnit) : null;

const date = (s?: string) => {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
};

export function sellerRef(username: string | undefined, key: string): string | null {
  return username ? createHmac('sha256', key).update(username.toLowerCase()).digest('hex') : null;
}

/** Cheapest shipping option for the delivery context (null cost = unknown). */
export function parseShipping(opts: z.infer<typeof itemSummarySchema>['shippingOptions'], minorUnit: number): Shipping {
  if (!opts?.length) return { type: 'unknown', costMinor: null };
  let best: Shipping | null = null;
  for (const o of opts) {
    const cost = minor(o.shippingCost, minorUnit);
    const kind = (o.shippingCostType ?? '').toUpperCase();
    const s: Shipping =
      cost === 0n ? { type: 'free', costMinor: 0n }
      : cost !== null ? { type: kind === 'CALCULATED' ? 'calculated' : 'fixed', costMinor: cost }
      : { type: kind === 'CALCULATED' ? 'calculated' : 'unknown', costMinor: null };
    if (!best || (s.costMinor !== null && (best.costMinor === null || s.costMinor < best.costMinor))) best = s;
  }
  return best!;
}

export function parseItemSummary(
  raw: unknown,
  ctx: { marketplaceId: string; currency: string; minorUnit: number; matchMethod: MatchMethod; hashKey: string },
): ListingObservation | null {
  const p = itemSummarySchema.safeParse(raw);
  if (!p.success) return null;
  const i = p.data;
  // Only prices in the marketplace currency are comparable; converted prices are skipped.
  if (i.price?.currency !== ctx.currency) return null;
  const price = minor(i.price, ctx.minorUnit);
  if (price === null) return null;
  const pct = i.seller?.feedbackPercentage !== undefined ? Number(i.seller.feedbackPercentage) : null;
  return {
    kind: 'active_asking',
    marketplaceId: ctx.marketplaceId,
    externalId: i.itemId,
    title: i.title ?? null,
    matchMethod: ctx.matchMethod,
    epid: i.epid ?? null,
    condition: ebayConditionGroup(i.conditionId),
    conditionId: i.conditionId ?? null,
    conditionLabel: i.condition ?? null,
    buyingOptions: i.buyingOptions ?? [],
    currency: ctx.currency,
    priceMinor: price,
    shipping: parseShipping(i.shippingOptions, ctx.minorUnit),
    sellerRef: sellerRef(i.seller?.username, ctx.hashKey),
    sellerFeedbackScore: i.seller?.feedbackScore ?? null,
    sellerFeedbackPercentage: pct !== null && Number.isFinite(pct) ? pct : null,
    sellerAccountType: i.seller?.sellerAccountType ?? null,
    bidCount: i.bidCount ?? null,
    watchCount: i.watchCount ?? null,
    itemCountry: i.itemLocation?.country ?? null,
    url: i.itemWebUrl?.startsWith('https://') ? i.itemWebUrl : null,
    createdAt: date(i.itemCreationDate),
    endsAt: date(i.itemEndDate),
    categoryIds: (i.categories ?? []).map((c) => c.categoryId).filter((c): c is string => Boolean(c)),
  };
}

export function parseItemSales(
  raw: unknown,
  ctx: { marketplaceId: string; currency: string; minorUnit: number; windowDays: number },
): SoldObservation | null {
  const p = itemSalesSchema.safeParse(raw);
  if (!p.success) return null;
  const s = p.data;
  if (s.lastSoldPrice?.currency !== ctx.currency) return null;
  const price = minor(s.lastSoldPrice, ctx.minorUnit);
  const soldAt = date(s.lastSoldDate);
  if (price === null || !soldAt) return null;
  return {
    kind: 'completed_sale',
    observation: 'listing_last_sale',
    marketplaceId: ctx.marketplaceId,
    externalId: s.itemId ?? null,
    title: s.title ?? null,
    condition: ebayConditionGroup(s.conditionId),
    currency: ctx.currency,
    priceMinor: price,
    soldAt,
    totalSoldQuantity: s.totalSoldQuantity ?? null,
    windowDays: ctx.windowDays,
    source: 'ebay_marketplace_insights',
  };
}
