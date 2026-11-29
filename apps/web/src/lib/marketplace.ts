import 'server-only';
import { EbayAdapter } from '@platform/marketplace';
import { type Result, TtlCache } from '@platform/retail';
import { getEnv } from '@/lib/env';

let adapter: EbayAdapter | undefined;

/** The eBay adapter, configured from server-side environment variables only. */
export function ebay(): EbayAdapter {
  if (!adapter) {
    const env = getEnv();
    const configured = Boolean(env.EBAY_CLIENT_ID && env.EBAY_CLIENT_SECRET && env.MARKETPLACE_HASH_KEY);
    adapter = new EbayAdapter({
      clientId: configured ? env.EBAY_CLIENT_ID : undefined,
      clientSecret: configured ? env.EBAY_CLIENT_SECRET : undefined,
      environment: env.EBAY_ENVIRONMENT,
      baseUrl: env.EBAY_API_BASE_URL,
      hashKey: env.MARKETPLACE_HASH_KEY ?? 'not-configured',
      cache: new TtlCache<Result<unknown>>(500),
      searchCacheTtlMs: 15 * 60 * 1000,
    });
  }
  return adapter;
}

export const LISTING_TTL_MS = 6 * 3600 * 1000;
