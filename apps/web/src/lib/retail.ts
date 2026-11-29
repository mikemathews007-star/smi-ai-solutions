import 'server-only';
import { type AuthorizationState, type RetailerAdapter, defaultRegistry } from '@platform/retail';
import type { Sql } from '@/lib/db';

/** Adapters enabled on this platform. */
export const registry = defaultRegistry();

export interface RetailerMarketRow {
  retailerId: string;
  slug: string;
  name: string;
  country: string;
  currency: string;
  minorUnit: number;
  adapter: RetailerAdapter;
}

/** Retailer markets that have an adapter (only these can be selected in forms). */
export async function supportedMarkets(sql: Sql): Promise<RetailerMarketRow[]> {
  const rows = await sql.query<Omit<RetailerMarketRow, 'adapter'>>(
    `select r.id as "retailerId", r.slug, r.name, rm.country_code as country, rm.currency_code as currency,
            c.minor_unit as "minorUnit"
     from retailers r join retailer_markets rm on rm.retailer_id = r.id join currencies c on c.code = rm.currency_code
     where rm.is_active order by r.name, rm.country_code`,
  );
  return rows.flatMap((r) => {
    const adapter = registry.forMarket(r.slug, r.country);
    return adapter ? [{ ...r, adapter }] : [];
  });
}

/** Approved authorizations for a retailer (readable by signed-in users). */
export async function authorizationState(sql: Sql, retailerId: string): Promise<AuthorizationState> {
  const approved = await sql.query<{ id: string; provider: string; capability: string }>(
    `select id, provider, capability from integration_authorizations where retailer_id = $1 and status = 'approved'`,
    [retailerId],
  );
  return { approved };
}

/** Human label for an identifier, e.g. "Internet #" or "UPC". */
export function identifierLabel(adapter: RetailerAdapter | undefined, type: string, scheme: string | null): string {
  if (type === 'RETAILER_SKU' && scheme) {
    return adapter?.descriptor.identifierSchemes.find((s) => s.scheme === scheme)?.label ?? scheme;
  }
  return ({ UPC_A: 'UPC', UPC_E: 'UPC-E', EAN_8: 'EAN-8', EAN_13: 'EAN', GTIN_14: 'GTIN-14', ISBN_10: 'ISBN-10', ISBN_13: 'ISBN', MPN: 'Model #' } as Record<string, string>)[type] ?? type;
}
