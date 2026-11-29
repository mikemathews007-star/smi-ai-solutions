// Marketplace intelligence contracts.
//
// FOUR KINDS OF PRICE — never mixed, always labelled:
//  1. active_asking     what sellers are asking right now (live listings)
//  2. completed_sale    what items actually sold for — ONLY from an authorized
//                       source (e.g. eBay Marketplace Insights, if approved) or
//                       recorded by the user from a completed listing
//  3. estimated_resale  OUR calculation, with its method and inputs shown
//  4. user_actual_sale  the business's own sales (manual or synced from its
//                       marketplace account)
import type { Result } from '@platform/retail';

export type PriceKind = 'active_asking' | 'completed_sale' | 'estimated_resale' | 'user_actual_sale';

export type ItemCondition = 'new' | 'open_box' | 'refurbished' | 'used' | 'for_parts' | 'unknown';

export interface MarketplaceSite {
  id: string;        // e.g. EBAY_US (matches marketplaces.id)
  country: string;
  currency: string;
}

export interface MarketplaceDescriptor {
  platform: string;  // 'ebay'
  name: string;
  sites: MarketplaceSite[];
}

/** How a listing was tied to a product. Keyword hits are never used for statistics. */
export type MatchMethod = 'gtin' | 'epid' | 'keyword';

export type ProductMatch =
  | { by: 'gtin'; gtin: string }
  | { by: 'epid'; epid: string }
  | { by: 'keyword'; keywords: string };

export interface Shipping {
  /** free | fixed | calculated (depends on buyer location) | unknown */
  type: 'free' | 'fixed' | 'calculated' | 'unknown';
  /** null when not known for the delivery location used. */
  costMinor: bigint | null;
}

/** One active listing — an ASKING price, not a sale. */
export interface ListingObservation {
  kind: 'active_asking';
  marketplaceId: string;
  externalId: string;
  title: string | null;
  matchMethod: MatchMethod;
  epid: string | null;
  condition: ItemCondition;
  conditionId: string | null;
  conditionLabel: string | null;
  buyingOptions: string[];
  currency: string;
  priceMinor: bigint;
  shipping: Shipping;
  /** Keyed hash of the seller id — enough to count distinct sellers, not to identify people. */
  sellerRef: string | null;
  sellerFeedbackScore: number | null;
  sellerFeedbackPercentage: number | null;
  sellerAccountType: string | null;
  bidCount: number | null;
  watchCount: number | null;
  itemCountry: string | null;
  url: string | null;
  createdAt: Date | null;
  endsAt: Date | null;
  categoryIds: string[];
}

export interface ActiveSearchResult {
  /** Total matching listings the marketplace reports (may exceed the sample). */
  total: number;
  listings: ListingObservation[];
  fetchedAt: Date;
  match: ProductMatch;
  /** Location used for shipping costs, e.g. "US 77070". */
  deliveryContext: string | null;
}

/**
 * A completed sale. `listing_last_sale` is what eBay Marketplace Insights
 * returns: the most recent sale of a listing plus how many it sold in the
 * window — NOT every individual transaction.
 */
export interface SoldObservation {
  kind: 'completed_sale';
  observation: 'transaction' | 'listing_last_sale';
  marketplaceId: string;
  externalId: string | null;
  title: string | null;
  condition: ItemCondition;
  currency: string;
  priceMinor: bigint;
  soldAt: Date;
  totalSoldQuantity: number | null;
  windowDays: number | null;
  source: 'ebay_marketplace_insights' | 'user_reported';
}

export interface SoldSearchResult {
  total: number;
  observations: SoldObservation[];
  fetchedAt: Date;
  windowDays: number;
}

export type MarketplaceCapabilityName =
  | 'product_matching'
  | 'active_listings'
  | 'completed_sales'
  | 'seller_competition'
  | 'shipping_costs'
  | 'fee_estimates'
  | 'actual_fees'
  | 'demand_indicators'
  | 'user_sales_sync';

export interface MarketplaceCapability {
  capability: MarketplaceCapabilityName;
  available: boolean;
  source: string;  // plain-language source, e.g. "eBay Browse API"
  note: string;
}

export interface AdapterConfig {
  /** True when API credentials are configured for this deployment. */
  credentialsConfigured: boolean;
  /** Approved integration_authorizations capability names for this platform. */
  approved: string[];
}

export interface SearchContext {
  log?: (entry: import('@platform/retail').IntegrationLogEntry) => void;
}

export interface ActiveSearchQuery {
  marketplaceId: string;
  match: ProductMatch;
  limit?: number;
  /** Buyer location for calculated shipping, e.g. { country: 'US', postalCode: '77070' }. */
  delivery?: { country: string; postalCode?: string };
}

export interface SoldSearchQuery {
  marketplaceId: string;
  match: ProductMatch;
  categoryIds: string[];
  limit?: number;
}

export interface MarketplaceAdapter {
  readonly descriptor: MarketplaceDescriptor;
  capabilities(config: AdapterConfig): MarketplaceCapability[];
  searchActive(query: ActiveSearchQuery, ctx?: SearchContext): Promise<Result<ActiveSearchResult>>;
  /** Returns capability_unavailable unless an authorized sold-data source is approved. */
  searchSold(query: SoldSearchQuery, ctx?: SearchContext): Promise<Result<SoldSearchResult>>;
}
