import { HomeDepotAdapter } from './adapters/home-depot';
import type { RetailerAdapter } from './types';

/** Adapters by retailer slug (retailers.slug). */
export class AdapterRegistry {
  private adapters = new Map<string, RetailerAdapter>();

  register(adapter: RetailerAdapter): this {
    const slug = adapter.descriptor.slug;
    if (this.adapters.has(slug)) throw new Error(`adapter already registered for ${slug}`);
    this.adapters.set(slug, adapter);
    return this;
  }

  get(slug: string): RetailerAdapter | undefined {
    return this.adapters.get(slug);
  }

  /** The adapter for a retailer market, if this platform supports it. */
  forMarket(slug: string, country: string): RetailerAdapter | undefined {
    const a = this.adapters.get(slug);
    return a?.descriptor.markets.some((m) => m.country === country) ? a : undefined;
  }

  list(): RetailerAdapter[] {
    return [...this.adapters.values()];
  }
}

/** The adapters enabled on this platform. Add new retailers here (see RETAILERS.md). */
export function defaultRegistry(): AdapterRegistry {
  return new AdapterRegistry().register(new HomeDepotAdapter());
}
