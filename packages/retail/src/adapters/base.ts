// Shared behaviour for retailer adapters. Subclasses describe the retailer and
// override only the operations backed by an authorized live source.
import { recognizeGtin } from '../gtin';
import {
  type AdapterContext,
  type AuthorizationState,
  type Availability,
  type Capability,
  type CapabilitySource,
  type CapabilityStatus,
  type IdentifierMatch,
  type PriceQuote,
  type ProductCandidate,
  type Result,
  type RetailerAdapter,
  type RetailerDescriptor,
  type RetailerProductRef,
  type SearchQuery,
  type StoreInfo,
  fail,
  ok,
} from '../types';

/**
 * Authorization capability names (integration_authorizations.capability) that
 * unlock each framework capability through a licensed feed or official API.
 */
export const AUTHORIZATION_FOR: Record<Exclude<Capability, 'identifier_parsing' | 'price_history'>, string> = {
  product_search: 'catalog',
  product_lookup: 'catalog',
  price_collection: 'retail_prices',
  store_locations: 'store_locations',
  inventory_availability: 'inventory',
};

/** Which kind of source an approved authorization provides, per provider. */
export type ProviderKinds = Record<string, 'licensed_feed' | 'official_api'>;

export abstract class BaseRetailerAdapter implements RetailerAdapter {
  abstract readonly descriptor: RetailerDescriptor;
  /** Providers this adapter knows how to use, and what kind of source each is. */
  protected readonly providers: ProviderKinds = {};

  identify(input: string, country: string): IdentifierMatch[] {
    const text = input.trim();
    if (!text) return [];
    const matches: IdentifierMatch[] = [];
    const url = this.parseUrl(text);
    if (url) {
      matches.push(...this.identifyFromUrl(url, country));
      return dedupe(matches);
    }
    matches.push(...recognizeGtin(text));
    const compact = text.replace(/[\s-]/g, '');
    for (const s of this.descriptor.identifierSchemes) {
      if (s.pattern.test(compact)) {
        matches.push({ type: 'RETAILER_SKU', scheme: s.scheme, value: compact, confidence: s.documented ? 'certain' : 'likely', via: 'format' });
      }
    }
    return dedupe(matches);
  }

  /** Override to read product links (no fetching). */
  protected identifyFromUrl(_url: URL, _country: string): IdentifierMatch[] {
    return [];
  }

  parseStoreNumber(input: string): string | null {
    const sn = this.descriptor.storeNumber;
    if (!sn) return null;
    const v = input.trim();
    return sn.pattern.test(v) ? v : null;
  }

  protected parseUrl(text: string): URL | null {
    if (!/^https?:\/\//i.test(text)) return null;
    try {
      const url = new URL(text);
      const host = url.hostname.toLowerCase();
      const known = this.descriptor.markets.some((m) => m.hostnames.includes(host));
      return known ? url : null;
    } catch {
      return null;
    }
  }

  /** Approved sources per capability for this adapter's known providers. */
  protected sourcesFor(capability: keyof typeof AUTHORIZATION_FOR, auth: AuthorizationState): CapabilitySource[] {
    const wanted = AUTHORIZATION_FOR[capability];
    return [
      ...new Set(
        auth.approved
          .filter((a) => a.capability === wanted && this.providers[a.provider])
          .map((a) => this.providers[a.provider]!),
      ),
    ];
  }

  capabilities(auth: AuthorizationState): CapabilityStatus[] {
    const name = this.descriptor.name;
    const search = this.sourcesFor('product_search', auth);
    const prices = this.sourcesFor('price_collection', auth);
    const stores = this.sourcesFor('store_locations', auth);
    const inventory = this.sourcesFor('inventory_availability', auth);
    const authorized = (s: CapabilitySource[]) => (s.length ? ` Also from: ${s.join(', ').replace(/_/g, ' ')}.` : '');
    return [
      { capability: 'identifier_parsing', available: true, sources: ['built_in'], note: `Recognises ${name} item numbers, UPC/EAN/ISBN codes and product links without contacting ${name}.` },
      {
        capability: 'product_search',
        available: search.length > 0,
        sources: search.length ? search : ['none'],
        note: search.length
          ? `Searches ${name} products from authorized data.`
          : `${name}'s catalog cannot be searched: no authorized data source is connected. Search covers products already recorded on this platform.`,
      },
      {
        capability: 'product_lookup',
        available: search.length > 0,
        sources: search.length ? search : ['none'],
        note: search.length ? `Looks up ${name} product details from authorized data.` : `Product details come only from what your team enters.`,
      },
      {
        capability: 'price_collection',
        available: true,
        sources: ['user_submitted', ...prices],
        note: `Prices your team records in store or online, with time and source.${authorized(prices)}`,
      },
      {
        capability: 'store_locations',
        available: true,
        sources: ['user_submitted', ...stores],
        note: `Stores your team adds.${authorized(stores)}`,
      },
      {
        capability: 'inventory_availability',
        available: inventory.length > 0,
        sources: inventory.length ? inventory : ['none'],
        note: inventory.length
          ? `Stock levels as reported by authorized data, with the time they were reported.`
          : `Live inventory is not available: no authorized data source. Shelf counts your team records are shown as observations, not live stock.`,
      },
      {
        capability: 'price_history',
        available: true,
        sources: ['user_submitted', ...prices],
        note: 'Every recorded price is kept with its time and source.',
      },
    ];
  }

  // ---- Live operations: unavailable unless a subclass has an authorized live source.
  async searchProducts(_q: SearchQuery, _ctx: AdapterContext): Promise<Result<ProductCandidate[]>> {
    return this.unavailable('product search');
  }

  async lookupProduct(_ref: RetailerProductRef, _ctx: AdapterContext): Promise<Result<ProductCandidate>> {
    return this.unavailable('product lookup');
  }

  async getPrices(_refs: RetailerProductRef[], _store: string | null, _ctx: AdapterContext): Promise<Result<PriceQuote[]>> {
    return this.unavailable('live prices');
  }

  async findStores(_q: { country: string; postalCode?: string; text?: string }, _ctx: AdapterContext): Promise<Result<StoreInfo[]>> {
    return this.unavailable('store search');
  }

  async getAvailability(_ref: RetailerProductRef, _store: string | null, _ctx: AdapterContext): Promise<Result<Availability>> {
    return ok({
      kind: 'unavailable',
      reason: 'no_authorized_source',
      note: `Live inventory for ${this.descriptor.name} is not available: no authorized data source is connected.`,
    });
  }

  protected unavailable<T>(what: string): Result<T> {
    return fail('capability_unavailable', `${this.descriptor.name} ${what} needs an authorized data source, and none is connected.`, {
      retryable: false,
    });
  }
}

function dedupe(matches: IdentifierMatch[]): IdentifierMatch[] {
  const seen = new Set<string>();
  return matches.filter((m) => {
    const k = `${m.type}:${m.scheme ?? ''}:${m.value}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
