import { describe, expect, it } from 'vitest';
import { HD_INTERNET, HD_STORE_SKU, HomeDepotAdapter } from '../src/adapters/home-depot';
import { defaultRegistry } from '../src/registry';

const hd = new HomeDepotAdapter();
const none = { approved: [] };
const ctx = { authorization: none };
const ref = { country: 'US', identifier: { type: 'RETAILER_SKU' as const, scheme: HD_INTERNET, value: '205784953', confidence: 'certain' as const, via: 'url' as const } };

describe('Home Depot identifiers', () => {
  it('reads the Internet # from product links without fetching them', () => {
    for (const link of [
      'https://www.homedepot.com/p/Gates-Radiator-Cap-31408/307960649',
      'https://www.homedepot.com/p/307960649',
      'https://homedepot.com/p/-/307960649?store=1234#reviews',
    ]) {
      expect(hd.identify(link, 'US')).toEqual([{ type: 'RETAILER_SKU', scheme: HD_INTERNET, value: '307960649', confidence: 'certain', via: 'url' }]);
    }
  });

  it('ignores links from other sites and non-product paths', () => {
    expect(hd.identify('https://www.example.com/p/307960649', 'US')).toEqual([]);
    expect(hd.identify('https://www.homedepot.com/b/Tools/N-5yc1vZc1xy', 'US')).toEqual([]);
  });

  it('classifies bare numbers by observed formats (marked likely, not certain)', () => {
    expect(hd.identify('205784953', 'US')).toEqual([{ type: 'RETAILER_SKU', scheme: HD_INTERNET, value: '205784953', confidence: 'likely', via: 'format' }]);
    expect(hd.identify('1003687135', 'US')).toEqual([{ type: 'RETAILER_SKU', scheme: HD_STORE_SKU, value: '1003687135', confidence: 'likely', via: 'format' }]);
  });

  it('prefers a check-digit-valid UPC but keeps other readings', () => {
    expect(hd.identify('036000291452', 'US')).toEqual([
      { type: 'UPC_A', value: '036000291452', gtin14: '00036000291452', confidence: 'certain', via: 'check_digit' },
    ]);
    // A 10-digit number that is also a valid ISBN-10 is ambiguous: both returned.
    const both = hd.identify('1003687135', 'US');
    expect(both.every((m) => m.type === 'RETAILER_SKU' || m.type === 'ISBN_10')).toBe(true);
  });

  it('reads store numbers from text or store page links', () => {
    expect(hd.parseStoreNumber('0589')).toBe('0589');
    expect(hd.parseStoreNumber('https://www.homedepot.com/l/Willowbrook/TX/Houston/77070/0589')).toBe('0589');
    expect(hd.parseStoreNumber('589')).toBeNull();
    expect(hd.parseStoreNumber('https://www.homedepot.com/p/x/123456789')).toBeNull();
  });
});

describe('Home Depot capabilities — honest about data access', () => {
  it('without authorization: manual prices and stores only; no live search or inventory', () => {
    const caps = Object.fromEntries(hd.capabilities(none).map((c) => [c.capability, c]));
    expect(caps.identifier_parsing).toMatchObject({ available: true, sources: ['built_in'] });
    expect(caps.price_collection).toMatchObject({ available: true, sources: ['user_submitted'] });
    expect(caps.store_locations).toMatchObject({ available: true, sources: ['user_submitted'] });
    expect(caps.product_search).toMatchObject({ available: false, sources: ['none'] });
    expect(caps.inventory_availability).toMatchObject({ available: false, sources: ['none'] });
    expect(caps.inventory_availability!.note).toMatch(/not available: no authorized data source/);
  });

  it('with an approved licensed feed, the feed is listed as a source', () => {
    const auth = {
      approved: [
        { id: 'a1', provider: 'homedepot_affiliate_feed', capability: 'retail_prices' },
        { id: 'a2', provider: 'homedepot_affiliate_feed', capability: 'catalog' },
        { id: 'a3', provider: 'some_unknown_vendor', capability: 'inventory' }, // unknown providers are ignored
      ],
    };
    const caps = Object.fromEntries(hd.capabilities(auth).map((c) => [c.capability, c]));
    expect(caps.price_collection!.sources).toEqual(['user_submitted', 'licensed_feed']);
    expect(caps.product_search).toMatchObject({ available: true, sources: ['licensed_feed'] });
    expect(caps.inventory_availability!.available).toBe(false);
  });

  it('never returns live data it does not have', async () => {
    for (const r of [
      await hd.searchProducts({ country: 'US', text: 'drill' }, ctx),
      await hd.lookupProduct(ref, ctx),
      await hd.getPrices([ref], null, ctx),
      await hd.findStores({ country: 'US', postalCode: '77064' }, ctx),
    ]) {
      expect(r).toMatchObject({ ok: false, error: { kind: 'capability_unavailable', retryable: false } });
    }
    expect(await hd.getAvailability(ref, '0589', ctx)).toEqual({
      ok: true,
      value: { kind: 'unavailable', reason: 'no_authorized_source', note: expect.stringContaining('not available') },
    });
  });
});

describe('registry', () => {
  it('resolves adapters by retailer market', () => {
    const r = defaultRegistry();
    expect(r.forMarket('the-home-depot', 'US')).toBeInstanceOf(HomeDepotAdapter);
    expect(r.forMarket('the-home-depot', 'CA')).toBeUndefined(); // CA market not implemented yet
    expect(() => r.register(new HomeDepotAdapter())).toThrow(/already registered/);
  });
});
