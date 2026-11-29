// The Home Depot (United States).
//
// Data access, as researched on 2026-11-29 (see docs/architecture/RETAILERS.md):
//  * No public Home Depot product, price or inventory API was found.
//  * Home Depot runs an affiliate program through Impact, described as including
//    a daily product data feed. If that feed is approved and its terms permit
//    our use, it plugs in as provider `homedepot_affiliate_feed` (licensed feed).
//  * No scraping: nothing in this adapter fetches homedepot.com.
//
// Identifier formats below were OBSERVED on product pages (Internet # 9 digits;
// Store SKU usually 10 digits starting "100", sometimes 6 digits). Home Depot
// does not publish a specification, so matches are marked `likely`, except
// numbers read from the structure of a product link.
import type { IdentifierMatch, RetailerDescriptor } from '../types';
import { BaseRetailerAdapter } from './base';

export const HOME_DEPOT_SLUG = 'the-home-depot';
export const HD_INTERNET = 'hd_internet_number';
export const HD_STORE_SKU = 'hd_store_sku';

export class HomeDepotAdapter extends BaseRetailerAdapter {
  readonly descriptor: RetailerDescriptor = {
    slug: HOME_DEPOT_SLUG,
    name: 'The Home Depot',
    markets: [
      { country: 'US', currency: 'USD', website: 'https://www.homedepot.com', hostnames: ['www.homedepot.com', 'homedepot.com'] },
    ],
    identifierSchemes: [
      { scheme: HD_INTERNET, label: 'Internet #', pattern: /^\d{9}$/, documented: false, example: '205784953' },
      { scheme: HD_STORE_SKU, label: 'Store SKU #', pattern: /^(100\d{7}|\d{6})$/, documented: false, example: '1003687135' },
    ],
    storeNumber: { pattern: /^\d{4}$/, label: 'Store #', documented: false },
  };

  protected override readonly providers = { homedepot_affiliate_feed: 'licensed_feed' as const };

  /**
   * Product links look like https://www.homedepot.com/p/<slug>/<Internet #> or
   * /p/<Internet #>. Only the path is read; the page is never requested.
   */
  protected override identifyFromUrl(url: URL): IdentifierMatch[] {
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] !== 'p') return [];
    const last = parts.at(-1) ?? '';
    return /^\d{9}$/.test(last)
      ? [{ type: 'RETAILER_SKU', scheme: HD_INTERNET, value: last, confidence: 'certain', via: 'url' }]
      : [];
  }

  productUrl(country: string, identifier: { scheme?: string | null; value: string }): string | null {
    return country === 'US' && identifier.scheme === HD_INTERNET && /^\d{9}$/.test(identifier.value)
      ? `https://www.homedepot.com/p/${identifier.value}`
      : null;
  }

  /** Store pages end in the store number: /l/<name>/<state>/<city>/<zip>/<store #>. */
  override parseStoreNumber(input: string): string | null {
    const url = this.parseUrl(input.trim());
    if (url) {
      const parts = url.pathname.split('/').filter(Boolean);
      const last = parts.at(-1) ?? '';
      return parts[0] === 'l' && /^\d{4}$/.test(last) ? last : null;
    }
    return super.parseStoreNumber(input);
  }
}
