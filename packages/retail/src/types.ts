// Core contracts of the retailer integration framework.
//
// Separation of concerns:
//  * An ADAPTER knows one retailer: its markets, identifier schemes, how to read
//    product links, and how to obtain data from an AUTHORIZED source (official
//    API or licensed feed). Without an authorized source, it says so.
//  * PLATFORM SERVICES (apps/web + database) record what a business's own people
//    observe — shelf prices, stores, shelf stock — for any retailer. That data is
//    labelled as user-submitted and never presented as live retailer data.

// ---------------------------------------------------------------------------
// Results and errors
// ---------------------------------------------------------------------------
export type RetailerErrorKind =
  | 'capability_unavailable' // no authorized data source for this capability
  | 'not_authorized'         // a source exists but its authorization is not approved/active
  | 'invalid_input'
  | 'not_found'
  | 'rate_limited'           // our own limiter or the upstream said slow down
  | 'timeout'
  | 'circuit_open'           // upstream failing repeatedly; calls paused
  | 'upstream_error'         // 5xx / unexpected status from the source
  | 'parse_error';           // source returned data we could not validate

export interface RetailerError {
  kind: RetailerErrorKind;
  message: string;
  retryable: boolean;
  /** Milliseconds after which a retry is sensible (from Retry-After or the limiter). */
  retryAfterMs?: number;
  /** Upstream HTTP status, when there was one. */
  status?: number;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: RetailerError };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = <T = never>(
  kind: RetailerErrorKind,
  message: string,
  extra: Partial<Omit<RetailerError, 'kind' | 'message'>> = {},
): Result<T> => ({
  ok: false,
  error: { kind, message, retryable: ['rate_limited', 'timeout', 'upstream_error', 'circuit_open'].includes(kind), ...extra },
});

// ---------------------------------------------------------------------------
// Provenance — every piece of data says where it came from and when
// ---------------------------------------------------------------------------
export type SourceKind =
  | 'user_submitted'  // a person on the business's team entered it
  | 'receipt'         // taken from a purchase receipt
  | 'import'          // the business imported its own file
  | 'licensed_feed'   // a feed we are licensed to use (requires approved authorization)
  | 'official_api';   // the retailer's official API (requires approved authorization)

export interface SourceAttribution {
  kind: SourceKind;
  /** Provider name for licensed/official sources, e.g. "impact_affiliate_feed". */
  provider?: string;
  /** integration_authorizations.id that permits this source. */
  authorizationId?: string;
  /** Record id in the source (feed row id, API request id). */
  reference?: string;
}

/** When the fact was true at the retailer vs when we received it. */
export interface Timestamps {
  observedAt: Date;
  fetchedAt: Date;
}

// ---------------------------------------------------------------------------
// Retailer description
// ---------------------------------------------------------------------------
export interface RetailerMarket {
  country: string;   // ISO 3166-1 alpha-2
  currency: string;  // ISO 4217
  website: string;
  /** Hostnames whose product links this adapter can read (no fetching). */
  hostnames: string[];
}

export interface IdentifierScheme {
  /** Stored as product_identifiers.scheme for RETAILER_SKU values. */
  scheme: string;
  label: string;
  /** Format observed on the retailer's pages; not an official specification unless `documented`. */
  pattern: RegExp;
  documented: boolean;
  example?: string;
}

export interface RetailerDescriptor {
  slug: string;        // matches retailers.slug in the database
  name: string;
  markets: RetailerMarket[];
  identifierSchemes: IdentifierScheme[];
  /** Pattern for the retailer's own store numbers, if known. */
  storeNumber?: { pattern: RegExp; label: string; documented: boolean };
}

// ---------------------------------------------------------------------------
// Identification
// ---------------------------------------------------------------------------
export type IdentifierType =
  | 'UPC_A' | 'UPC_E' | 'EAN_8' | 'EAN_13' | 'GTIN_14' | 'ISBN_10' | 'ISBN_13'
  | 'RETAILER_SKU' | 'MPN';

export interface IdentifierMatch {
  type: IdentifierType;
  value: string;
  /** For RETAILER_SKU: which of the retailer's numbering schemes. */
  scheme?: string;
  /** Normalized GTIN-14 for GTIN-family matches. */
  gtin14?: string;
  /** How sure the match is: 'certain' (check digit / URL structure) or 'likely' (format only). */
  confidence: 'certain' | 'likely';
  /** How it was recognised, for display ("from product link", "check digit valid"). */
  via: 'url' | 'check_digit' | 'format';
}

// ---------------------------------------------------------------------------
// Capabilities
// ---------------------------------------------------------------------------
export type Capability =
  | 'identifier_parsing'
  | 'product_search'
  | 'product_lookup'
  | 'price_collection'
  | 'store_locations'
  | 'inventory_availability'
  | 'price_history';

export type CapabilitySource =
  | 'built_in'        // pure logic, no data access needed (e.g. parsing)
  | 'user_submitted'  // available through the business's own entries
  | 'licensed_feed'
  | 'official_api'
  | 'none';

export interface CapabilityStatus {
  capability: Capability;
  available: boolean;
  sources: CapabilitySource[];
  /** Plain-language explanation shown in the UI. */
  note: string;
}

/** Authorization facts the adapter needs (loaded from integration_authorizations). */
export interface AuthorizationState {
  /** Approved authorizations for this retailer, by capability. */
  approved: Array<{ id: string; provider: string; capability: string }>;
}

// ---------------------------------------------------------------------------
// Data returned by adapters
// ---------------------------------------------------------------------------
export interface RetailerProductRef {
  country: string;
  identifier: IdentifierMatch;
}

export interface ProductCandidate {
  ref: RetailerProductRef;
  title: string | null;
  brand: string | null;
  url: string | null;
  source: SourceAttribution;
  timestamps: Timestamps;
}

export interface PriceQuote {
  ref: RetailerProductRef;
  storeNumber: string | null; // null = online / not store-specific
  currency: string;
  priceMinor: bigint;
  regularPriceMinor: bigint | null;
  priceType: 'regular' | 'sale' | 'clearance' | 'member' | 'unknown';
  source: SourceAttribution;
  timestamps: Timestamps;
}

export interface StoreInfo {
  storeNumber: string;
  name: string;
  country: string;
  timezone: string | null;
  address: { line1?: string; locality?: string; region?: string; postalCode?: string } | null;
  source: SourceAttribution;
}

/**
 * Inventory availability. `unavailable` is a first-class answer: the UI must
 * show it, never an empty or guessed stock level.
 */
export type Availability =
  | { kind: 'unavailable'; reason: 'no_authorized_source' | 'not_authorized' | 'source_error'; note: string }
  | {
      kind: 'reported';
      status: 'in_stock' | 'limited' | 'out_of_stock' | 'unknown';
      quantity: number | null;
      storeNumber: string | null;
      source: SourceAttribution;
      timestamps: Timestamps;
    };

export interface AdapterContext {
  authorization: AuthorizationState;
  /** Called for every outbound request/attempt (sanitized), e.g. to write integration_logs. */
  log?: (entry: IntegrationLogEntry) => void;
}

export interface IntegrationLogEntry {
  provider: string;
  operation: string;
  result: 'success' | 'client_error' | 'server_error' | 'rate_limited' | 'timeout' | 'network_error' | 'rejected';
  httpStatus?: number;
  durationMs?: number;
  attempt?: number;
  metadata?: Record<string, string | number | boolean | null>;
}

export interface SearchQuery {
  country: string;
  text: string;
  limit?: number;
}

/** The contract every retailer integration implements. */
export interface RetailerAdapter {
  readonly descriptor: RetailerDescriptor;

  /** Recognise identifiers / product links in free text. Pure; never fetches. */
  identify(input: string, country: string): IdentifierMatch[];

  /** Recognise a store number (or store page link). Pure. */
  parseStoreNumber(input: string): string | null;

  /** Link to the product on the retailer's site, for people to open (never fetched). */
  productUrl?(country: string, identifier: { scheme?: string | null; value: string }): string | null;

  /** What this adapter can do right now, given authorizations. */
  capabilities(auth: AuthorizationState): CapabilityStatus[];

  searchProducts(query: SearchQuery, ctx: AdapterContext): Promise<Result<ProductCandidate[]>>;
  lookupProduct(ref: RetailerProductRef, ctx: AdapterContext): Promise<Result<ProductCandidate>>;
  getPrices(refs: RetailerProductRef[], storeNumber: string | null, ctx: AdapterContext): Promise<Result<PriceQuote[]>>;
  getAvailability(ref: RetailerProductRef, storeNumber: string | null, ctx: AdapterContext): Promise<Result<Availability>>;
  findStores(query: { country: string; postalCode?: string; text?: string }, ctx: AdapterContext): Promise<Result<StoreInfo[]>>;
}
