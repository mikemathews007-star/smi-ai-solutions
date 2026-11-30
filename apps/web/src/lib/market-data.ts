import 'server-only';
import {
  type ActiveSummary,
  type DemandIndicator,
  type FeeEstimate,
  type ListingObservation,
  type MarketplaceCapability,
  type ResaleEstimate,
  actualFeeRateBps,
  demandIndicators,
  estimateFees,
  estimateResale,
  median,
  summarizeActive,
  summarizeSold,
} from '@platform/marketplace';
import { callsToday } from '@platform/marketplace/pg';
import { getEnv } from '@/lib/env';
import { type DbUser, withServerClient, withUser } from '@/lib/db';
import { ebay } from '@/lib/marketplace';
import { marketLookupCap } from '@/lib/billing';

export interface MarketplaceRow {
  id: string;
  name: string;
  country: string;
  currency: string;
  minorUnit: number;
  isActive: boolean;
}

export interface ListingRow {
  id: string;
  title: string | null;
  condition: ListingObservation['condition'];
  conditionLabel: string | null;
  priceMinor: string;
  shippingType: string;
  shippingMinor: string | null;
  sellerFeedbackScore: number | null;
  sellerFeedbackPercentage: string | null;
  buyingOptions: string[];
  url: string | null;
  lastSeenAt: Date;
  matchMethod: string;
}

export interface StatsRow {
  computedAt: Date;
  totalListings: number | null;
  sampleSize: number;
  medianMinor: string | null;
  p25Minor: string | null;
  p75Minor: string | null;
  minMinor: string | null;
  maxMinor: string | null;
  totalMedianMinor: string | null;
  sellerCount: number | null;
}

export interface MarketData {
  product: { id: string; title: string | null };
  gtin: { type: string; value: string } | null;
  marketplace: MarketplaceRow;
  marketplaces: MarketplaceRow[];
  capabilities: MarketplaceCapability[];
  configured: boolean;
  soldApproved: boolean;
  listings: ListingRow[];
  stats: StatsRow[];
  active: ActiveSummary | null;
  sold: ReturnType<typeof summarizeSold> | null;
  yourSales: { orders: number; units: number; medianUnitMinor: bigint | null; lastSoldAt: Date | null; feeRateBps: number | null; feeSales: number };
  estimate: ResaleEstimate | null;
  demand: DemandIndicator[];
  feeProfile: { finalValueFeeBps: number; perOrderFeeMinor: bigint; promotedListingBps: number; otherFeeBps: number; feeAppliesToShipping: boolean } | null;
  fees: FeeEstimate | null;
  callsLeft: number | null;
}

const GTIN_TYPES = ['UPC_A', 'EAN_13', 'GTIN_13', 'GTIN_12', 'ISBN_13', 'EAN_8', 'GTIN_14', 'UPC_E', 'ISBN_10'];

function toObservation(r: ListingRow, marketplaceId: string, currency: string, sellerRef: string | null): ListingObservation {
  return {
    kind: 'active_asking',
    marketplaceId,
    externalId: r.id,
    title: r.title,
    matchMethod: r.matchMethod as ListingObservation['matchMethod'],
    epid: null,
    condition: r.condition,
    conditionId: null,
    conditionLabel: r.conditionLabel,
    buyingOptions: r.buyingOptions,
    currency,
    priceMinor: BigInt(r.priceMinor),
    shipping: {
      type: r.shippingType as ListingObservation['shipping']['type'],
      costMinor: r.shippingMinor === null ? null : BigInt(r.shippingMinor),
    },
    sellerRef,
    sellerFeedbackScore: r.sellerFeedbackScore,
    sellerFeedbackPercentage: r.sellerFeedbackPercentage === null ? null : Number(r.sellerFeedbackPercentage),
    sellerAccountType: null,
    bidCount: null,
    watchCount: null,
    itemCountry: null,
    url: r.url,
    createdAt: null,
    endsAt: null,
    categoryIds: [],
  };
}

export async function loadMarketData(user: DbUser, businessId: string, productId: string, wantedMarketplace?: string): Promise<MarketData | null> {
  const env = getEnv();
  const adapter = ebay();
  const data = await withUser(user, async (sql) => {
    const product = await sql.one<{ id: string; title: string | null }>('select id, title from products where id = $1', [productId]);
    if (!product) return null;
    const ids = await sql.query<{ type: string; value: string }>(
      `select id_type as type, value from product_identifiers where product_id = $1 and gtin14 is not null and not is_restricted_circulation`,
      [productId],
    );
    const gtin = GTIN_TYPES.map((t) => ids.find((i) => i.type === t)).find(Boolean) ?? null;

    const marketplaces = await sql.query<MarketplaceRow>(
      `select m.id, m.name, m.country_code as country, m.currency_code as currency, c.minor_unit as "minorUnit", m.is_active as "isActive"
       from marketplaces m join currencies c on c.code = m.currency_code
       where m.platform = 'ebay' and m.is_active
       order by (m.id in (select marketplace_id from business_marketplaces where business_id = $1 and is_primary)) desc, m.name`,
      [businessId],
    );
    const marketplace = marketplaces.find((mk) => mk.id === wantedMarketplace) ?? marketplaces[0];
    if (!marketplace) return null;

    const listingRows = await sql.query<ListingRow & { sellerRef: string | null; sellerAccountType: string | null; watchCount: number | null; bidCount: number | null }>(
      `select external_listing_id as id, title, condition, condition_id as "conditionLabel", price_minor::text as "priceMinor",
              shipping_type as "shippingType", shipping_minor::text as "shippingMinor", seller_feedback_score as "sellerFeedbackScore",
              seller_feedback_percentage::text as "sellerFeedbackPercentage", buying_options as "buyingOptions", item_web_url as url,
              last_seen_at as "lastSeenAt", match_method as "matchMethod", seller_ref_hash as "sellerRef",
              seller_account_type as "sellerAccountType", watch_count as "watchCount", bid_count as "bidCount"
       from marketplace_listings
       where product_id = $1 and marketplace_id = $2 and listing_status = 'active' and expires_at > now()
         and match_method in ('gtin', 'epid') and currency_code = $3
       order by price_minor + coalesce(shipping_minor, 0) limit 100`,
      [productId, marketplace.id, marketplace.currency],
    );
    const stats = await sql.query<StatsRow>(
      `select computed_at as "computedAt", total_listings as "totalListings", sample_size as "sampleSize",
              price_median_minor::text as "medianMinor", price_p25_minor::text as "p25Minor", price_p75_minor::text as "p75Minor",
              price_min_minor::text as "minMinor", price_max_minor::text as "maxMinor", total_median_minor::text as "totalMedianMinor",
              seller_count as "sellerCount"
       from marketplace_listing_stats
       where product_id = $1 and marketplace_id = $2 and basis = 'active_listings'
       order by computed_at desc limit 30`,
      [productId, marketplace.id],
    );
    const soldRows = await sql.query<{ price: string; soldAt: Date; qty: number | null; kind: string; source: string }>(
      `select sold_price_minor::text as price, sold_at as "soldAt", total_sold_quantity as qty, observation_kind as kind, source
       from marketplace_sales_observations
       where product_id = $1 and marketplace_id = $2 and currency_code = $3 and sold_at > now() - interval '90 days'
         and source = 'ebay_marketplace_insights'`,
      [productId, marketplace.id, marketplace.currency],
    );
    const sales = await sql.query<{ saleId: string; qty: number; unit: string; gross: string; fees: string; soldAt: Date }>(
      `select s.id as "saleId", l.quantity as qty, l.unit_price_minor::text as unit,
              (s.item_subtotal_minor + s.shipping_charged_minor)::text as gross, s.marketplace_fees_minor::text as fees, s.sold_at as "soldAt"
       from sales s join sale_lines l on l.sale_id = s.id
       where s.business_id = $1 and l.product_id = $2 and s.marketplace_id = $3 and s.currency_code = $4`,
      [businessId, productId, marketplace.id, marketplace.currency],
    );
    const allMarketplaceSales = await sql.query<{ gross: string; fees: string }>(
      `select (item_subtotal_minor + shipping_charged_minor)::text as gross, marketplace_fees_minor::text as fees
       from sales where business_id = $1 and marketplace_id = $2 and currency_code = $3 and marketplace_fees_minor > 0`,
      [businessId, marketplace.id, marketplace.currency],
    );
    const fee = await sql.one<{ fvf: number; perOrder: string; promoted: number; other: number; ship: boolean }>(
      `select final_value_fee_bps as fvf, per_order_fee_minor::text as "perOrder", promoted_listing_bps as promoted,
              other_fee_bps as other, fee_applies_to_shipping as ship
       from business_fee_profiles where business_id = $1 and marketplace_id = $2`,
      [businessId, marketplace.id],
    );
    const soldApproved = Boolean(
      await sql.one(
        "select 1 from integration_authorizations where provider = 'ebay' and capability = 'sold_data' and marketplace_id = $1 and status = 'approved'",
        [marketplace.id],
      ),
    );
    return { product, gtin, marketplaces, marketplace, listingRows, stats, soldRows, sales, allMarketplaceSales, fee, soldApproved };
  });
  if (!data) return null;

  const { marketplace } = data;
  const observations = data.listingRows.map((r) => ({
    ...toObservation(r, marketplace.id, marketplace.currency, r.sellerRef),
    sellerAccountType: r.sellerAccountType,
    watchCount: r.watchCount,
    bidCount: r.bidCount,
  }));
  const latest = data.stats[0];
  const active = observations.length ? summarizeActive(observations, latest?.totalListings ?? observations.length, marketplace.currency) : null;
  const sold = data.soldRows.length
    ? summarizeSold(
        data.soldRows.map((r) => ({
          kind: 'completed_sale', observation: r.kind as 'listing_last_sale', marketplaceId: marketplace.id, externalId: null, title: null,
          condition: 'unknown', currency: marketplace.currency, priceMinor: BigInt(r.price), soldAt: r.soldAt,
          totalSoldQuantity: r.qty, windowDays: 90, source: 'ebay_marketplace_insights',
        })),
        marketplace.currency,
      )
    : null;

  const unitPrices = data.sales.flatMap((s) => Array.from({ length: Math.min(s.qty, 50) }, () => BigInt(s.unit)));
  const since = Date.now() - 90 * 86400e3;
  const yourSales = {
    orders: new Set(data.sales.map((s) => s.saleId)).size,
    units: data.sales.reduce((a, s) => a + s.qty, 0),
    medianUnitMinor: median(unitPrices),
    lastSoldAt: data.sales.reduce<Date | null>((a, s) => (!a || s.soldAt > a ? s.soldAt : a), null),
    feeRateBps: actualFeeRateBps(data.allMarketplaceSales.map((s) => ({ grossMinor: BigInt(s.gross), feesMinor: BigInt(s.fees) }))),
    feeSales: data.allMarketplaceSales.length,
  };

  const estimate = estimateResale({
    currency: marketplace.currency,
    yourSales: unitPrices,
    completedSales: data.soldRows.map((r) => BigInt(r.price)),
    activeTotals: observations
      .filter((o) => o.buyingOptions.includes('FIXED_PRICE') && o.shipping.costMinor !== null)
      .map((o) => o.priceMinor + o.shipping.costMinor!),
  });
  const demand = demandIndicators({
    active,
    listings: observations,
    sold: sold ? { totalSoldQuantity: sold.totalSoldQuantity, windowDays: 90 } : null,
    yourSales: {
      units: data.sales.filter((s) => s.soldAt.getTime() >= since).reduce((a, s) => a + s.qty, 0),
      windowDays: 90,
    },
  });

  const feeProfile = data.fee
    ? { finalValueFeeBps: data.fee.fvf, perOrderFeeMinor: BigInt(data.fee.perOrder), promotedListingBps: data.fee.promoted, otherFeeBps: data.fee.other, feeAppliesToShipping: data.fee.ship }
    : null;
  const fees = feeProfile && estimate ? estimateFees({ currency: marketplace.currency, ...feeProfile }, estimate.valueMinor, 0n) : null;

  let callsLeft: number | null = null;
  if (adapter.configured) {
    const used = await withServerClient((c) => callsToday(c, businessId, 'ebay'));
    const cap = await withUser(user, (sql) => marketLookupCap(sql, businessId, env.EBAY_DAILY_CALLS_PER_BUSINESS));
    callsLeft = Math.max(0, cap - used);
  }

  return {
    product: data.product,
    gtin: data.gtin,
    marketplace,
    marketplaces: data.marketplaces,
    capabilities: adapter.capabilities({ credentialsConfigured: adapter.configured, approved: data.soldApproved ? ['sold_data'] : [] }),
    configured: adapter.configured,
    soldApproved: data.soldApproved,
    listings: data.listingRows,
    stats: data.stats,
    active,
    sold,
    yourSales,
    estimate,
    demand,
    feeProfile,
    fees,
    callsLeft,
  };
}
