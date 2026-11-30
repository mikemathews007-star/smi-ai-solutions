// eBay marketplace adapter.
//
// Verified capabilities (see docs/architecture/MARKETPLACES.md):
//  * Browse API item_summary/search — ACTIVE listings by gtin, epid or keywords;
//    price, condition, shipping options, seller feedback, buying options, total.
//    Application token; default 5,000 calls/day per application.
//  * Marketplace Insights API item_sales/search — SOLD data, last 90 days, per
//    listing (lastSoldPrice, lastSoldDate, totalSoldQuantity). LIMITED RELEASE:
//    only callable when the 'sold_data' authorization is approved.
//  * Sell Fulfillment / Finances — the user's own orders and actual fees, with
//    the seller's OAuth consent (mapping in seller-sales.ts).
import {
  type RateLimiter,
  ResilientHttpClient,
  type Result,
  TokenBucketLimiter,
  type TtlCache,
  fail,
  ok,
} from '@platform/retail';
import type {
  ActiveSearchQuery,
  ActiveSearchResult,
  AdapterConfig,
  MarketplaceAdapter,
  MarketplaceCapability,
  MarketplaceDescriptor,
  SearchContext,
  SoldSearchQuery,
  SoldSearchResult,
} from '../types';
import { parseItemSales, parseItemSummary, salesResponseSchema, searchResponseSchema } from './parse';
import { EBAY_BASE_SCOPE, EBAY_INSIGHTS_SCOPE, EbayAppToken } from './token';

export const EBAY_SITES: MarketplaceDescriptor['sites'] = [
  { id: 'EBAY_US', country: 'US', currency: 'USD' },
  { id: 'EBAY_CA', country: 'CA', currency: 'CAD' },
  { id: 'EBAY_GB', country: 'GB', currency: 'GBP' },
  { id: 'EBAY_IE', country: 'IE', currency: 'EUR' },
  { id: 'EBAY_DE', country: 'DE', currency: 'EUR' },
  { id: 'EBAY_AT', country: 'AT', currency: 'EUR' },
  { id: 'EBAY_CH', country: 'CH', currency: 'CHF' },
  { id: 'EBAY_FR', country: 'FR', currency: 'EUR' },
  { id: 'EBAY_IT', country: 'IT', currency: 'EUR' },
  { id: 'EBAY_ES', country: 'ES', currency: 'EUR' },
  { id: 'EBAY_NL', country: 'NL', currency: 'EUR' },
  { id: 'EBAY_PL', country: 'PL', currency: 'PLN' },
  { id: 'EBAY_AU', country: 'AU', currency: 'AUD' },
];

const MINOR_UNITS: Record<string, number> = { USD: 2, CAD: 2, GBP: 2, EUR: 2, CHF: 2, PLN: 2, AUD: 2 };
export const INSIGHTS_WINDOW_DAYS = 90;

export interface EbayAdapterOptions {
  clientId?: string;
  clientSecret?: string;
  environment?: 'production' | 'sandbox';
  /** Override for tests (a local server shaped like the eBay API). */
  baseUrl?: string;
  /** HMAC key for hashing seller usernames. */
  hashKey: string;
  limiter?: RateLimiter;
  cache?: TtlCache<Result<unknown>>;
  /** Cache lifetime for search responses (respect eBay's data-use terms). */
  searchCacheTtlMs?: number;
}

export class EbayAdapter implements MarketplaceAdapter {
  readonly descriptor: MarketplaceDescriptor = { platform: 'ebay', name: 'eBay', sites: EBAY_SITES };
  private readonly http: ResilientHttpClient | null;
  private readonly token: EbayAppToken | null;
  /** API host in use (production, sandbox or a test override). */
  readonly apiBaseUrl: string;

  constructor(private readonly o: EbayAdapterOptions) {
    const configured = Boolean(o.clientId && o.clientSecret);
    const baseUrl = o.baseUrl ?? (o.environment === 'sandbox' ? 'https://api.sandbox.ebay.com' : 'https://api.ebay.com');
    this.apiBaseUrl = baseUrl;
    // Default application quota is 5,000 calls/day; spread it, with a small burst.
    const limiter = o.limiter ?? new TokenBucketLimiter({ requests: 5000, intervalMs: 24 * 3600 * 1000, burst: 20 });
    this.http = configured
      ? new ResilientHttpClient({ provider: 'ebay', baseUrl, limiter, cache: o.cache, maxWaitMs: 5000 })
      : null;
    this.token = configured && this.http ? new EbayAppToken(this.http, o.clientId!, o.clientSecret!) : null;
  }

  /** Application access token (client credentials), or null when not configured or unavailable. */
  async appToken(): Promise<string | null> {
    if (!this.token) return null;
    const t = await this.token.get([EBAY_BASE_SCOPE]);
    return t.ok ? t.value : null;
  }

  get configured(): boolean {
    return this.http !== null;
  }

  capabilities(config: AdapterConfig): MarketplaceCapability[] {
    const live = config.credentialsConfigured;
    const sold = live && config.approved.includes('sold_data');
    const notConnected = 'eBay API credentials are not configured for this deployment.';
    return [
      { capability: 'product_matching', available: live, source: 'eBay Browse API', note: live ? 'Listings are matched by barcode (GTIN) or eBay catalog id (ePID). Keyword hits are shown as unverified and never used in statistics.' : notConnected },
      { capability: 'active_listings', available: live, source: 'eBay Browse API', note: live ? 'Current asking prices of active listings, with the time they were fetched.' : notConnected },
      { capability: 'seller_competition', available: live, source: 'eBay Browse API', note: live ? 'Distinct sellers, top-seller share and feedback levels in the sampled listings.' : notConnected },
      { capability: 'shipping_costs', available: live, source: 'eBay Browse API', note: live ? 'Shipping options per listing; calculated shipping is priced for your delivery location when eBay provides it, otherwise shown as unknown.' : notConnected },
      {
        capability: 'completed_sales',
        available: sold,
        source: 'eBay Marketplace Insights API',
        note: sold
          ? 'Most recent sale price per listing and units sold over the last 90 days (not every individual transaction).'
          : 'Not available: eBay provides sold-item data only through its limited-release Marketplace Insights API, which requires eBay approval. You can still record sales you observe, and your own sales count.',
      },
      { capability: 'fee_estimates', available: true, source: 'Your fee settings', note: 'Estimated from the fee rates you enter for each marketplace. eBay fees depend on category and account; check eBay’s fee pages.' },
      { capability: 'actual_fees', available: true, source: 'Your sales', note: 'Fees you record on your sales. Automatic import from eBay Finances needs your eBay seller account connected (planned).' },
      { capability: 'demand_indicators', available: live, source: 'eBay Browse API', note: live ? 'Supply, watchers and bids from active listings; sold-through rates only when authorized sold data exists.' : notConnected },
      { capability: 'user_sales_sync', available: false, source: 'eBay Sell Fulfillment & Finances APIs', note: 'Planned: requires connecting your eBay seller account (OAuth).' },
    ];
  }

  private site(id: string) {
    return this.descriptor.sites.find((s) => s.id === id);
  }

  async searchActive(q: ActiveSearchQuery, ctx: SearchContext = {}): Promise<Result<ActiveSearchResult>> {
    if (!this.http || !this.token) return fail('capability_unavailable', 'eBay API credentials are not configured', { retryable: false });
    const site = this.site(q.marketplaceId);
    if (!site) return fail('invalid_input', `unsupported marketplace ${q.marketplaceId}`, { retryable: false });
    const token = await this.token.get([EBAY_BASE_SCOPE]);
    if (!token.ok) return token;

    const query: Record<string, string> = { limit: String(Math.min(q.limit ?? 50, 200)) };
    if (q.match.by === 'gtin') query.gtin = q.match.gtin;
    else if (q.match.by === 'epid') query.epid = q.match.epid;
    else query.q = q.match.keywords;

    const headers: Record<string, string> = { authorization: `Bearer ${token.value}`, 'X-EBAY-C-MARKETPLACE-ID': site.id };
    let deliveryContext: string | null = null;
    if (q.delivery) {
      const loc = `country=${q.delivery.country}${q.delivery.postalCode ? `,zip=${q.delivery.postalCode}` : ''}`;
      headers['X-EBAY-C-ENDUSERCTX'] = `contextualLocation=${encodeURIComponent(loc)}`;
      deliveryContext = [q.delivery.country, q.delivery.postalCode].filter(Boolean).join(' ');
    }

    const r = await this.http.getJson('/buy/browse/v1/item_summary/search', {
      operation: 'browse.item_summary.search',
      query,
      headers,
      cacheTtlMs: this.o.searchCacheTtlMs,
      log: ctx.log,
    });
    if (!r.ok) return r;
    const body = searchResponseSchema.safeParse(r.value);
    if (!body.success) return fail('parse_error', 'unexpected eBay search response', { retryable: false });
    const minorUnit = MINOR_UNITS[site.currency] ?? 2;
    const listings = (body.data.itemSummaries ?? [])
      .map((raw) => parseItemSummary(raw, { marketplaceId: site.id, currency: site.currency, minorUnit, matchMethod: q.match.by, hashKey: this.o.hashKey }))
      .filter((l): l is NonNullable<typeof l> => l !== null);
    return ok({ total: body.data.total ?? listings.length, listings, fetchedAt: new Date(), match: q.match, deliveryContext });
  }

  async searchSold(q: SoldSearchQuery, ctx: SearchContext & { approved?: boolean } = {}): Promise<Result<SoldSearchResult>> {
    if (!this.http || !this.token) return fail('capability_unavailable', 'eBay API credentials are not configured', { retryable: false });
    if (!ctx.approved) {
      return fail('not_authorized', 'eBay Marketplace Insights (sold data) is a limited-release API and is not approved for this platform', { retryable: false });
    }
    const site = this.site(q.marketplaceId);
    if (!site) return fail('invalid_input', `unsupported marketplace ${q.marketplaceId}`, { retryable: false });
    if (!q.categoryIds.length) return fail('invalid_input', 'eBay requires at least one category for sold-item searches', { retryable: false });
    const token = await this.token.get([EBAY_BASE_SCOPE, EBAY_INSIGHTS_SCOPE]);
    if (!token.ok) return token;
    const query: Record<string, string> = { category_ids: q.categoryIds.slice(0, 3).join(','), limit: String(Math.min(q.limit ?? 50, 200)) };
    if (q.match.by === 'gtin') query.gtin = q.match.gtin;
    else if (q.match.by === 'epid') query.epid = q.match.epid;
    else query.q = q.match.keywords;
    const r = await this.http.getJson('/buy/marketplace_insights/v1_beta/item_sales/search', {
      operation: 'insights.item_sales.search',
      query,
      headers: { authorization: `Bearer ${token.value}`, 'X-EBAY-C-MARKETPLACE-ID': site.id },
      log: ctx.log,
    });
    if (!r.ok) return r;
    const body = salesResponseSchema.safeParse(r.value);
    if (!body.success) return fail('parse_error', 'unexpected eBay sales response', { retryable: false });
    const minorUnit = MINOR_UNITS[site.currency] ?? 2;
    const observations = (body.data.itemSales ?? [])
      .map((raw) => parseItemSales(raw, { marketplaceId: site.id, currency: site.currency, minorUnit, windowDays: INSIGHTS_WINDOW_DAYS }))
      .filter((o): o is NonNullable<typeof o> => o !== null);
    return ok({ total: body.data.total ?? observations.length, observations, fetchedAt: new Date(), windowDays: INSIGHTS_WINDOW_DAYS });
  }
}
