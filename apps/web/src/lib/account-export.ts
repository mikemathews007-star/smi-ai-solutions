import 'server-only';
import type { DbUser } from '@/lib/db';
import { withUser } from '@/lib/db';

/**
 * Business tables included in a data export (right of access / portability).
 * Fixed list — never built from input. Rows are read under the user's RLS.
 */
const BUSINESS_TABLES = [
  'business_sourcing_countries', 'business_marketplaces', 'business_fee_profiles', 'business_sourcing_defaults',
  'retail_locations', 'product_prices', 'purchases', 'purchase_lines', 'inventory_items', 'inventory_movements',
  'business_listings', 'sales', 'sale_lines', 'expenses', 'watchlists', 'watchlist_items', 'price_alerts',
  'profit_calculations', 'subscriptions', 'billing_invoices',
] as const;

export async function buildAccountExport(user: DbUser) {
  return withUser(user, async (sql) => {
    const profile = await sql.one(
      `select id, email::text as email, display_name, locale, timezone, preferred_currency, home_country, created_at, updated_at
       from users where id = $1`,
      [user.id],
    );
    const memberships = await sql.query<{ business_id: string; name: string; role: string; status: string; joined_at: Date | null }>(
      `select m.business_id, b.name, m.role, m.status, m.joined_at from business_memberships m join businesses b on b.id = m.business_id
       where m.user_id = $1 order by b.name`,
      [user.id],
    );
    const notifications = await sql.query('select type, title, body, data, created_at, read_at from notifications order by created_at');
    const discoveries = await sql.query(
      `select d.id, d.visibility, d.status, d.product_id, d.retailer_id, d.country_code, d.currency_code, d.buy_price_minor,
              d.observed_at, d.store_name, d.notes, d.estimate_currency, d.estimate_price_minor, d.created_at
       from discoveries d where app.discovery_is_mine(d.id) order by d.created_at`,
    );
    const owned: Record<string, unknown> = {};
    for (const m of memberships.filter((x) => x.role === 'owner' && x.status === 'active')) {
      const business = await sql.one('select * from businesses where id = $1', [m.business_id]);
      const tables: Record<string, unknown[]> = {};
      for (const t of BUSINESS_TABLES) {
        // Identifiers are constants from the list above; the business id is a bound parameter.
        tables[t] = await sql.query(`select * from public.${t} where business_id = $1`, [m.business_id]);
      }
      const products = await sql.query(
        `select p.id, p.title, p.brand, p.category_slug, p.owner_business_id is not null as private
         from products p where p.id in (
           select product_id from purchase_lines where business_id = $1
           union select product_id from product_prices where business_id = $1
           union select product_id from sale_lines where business_id = $1)`,
        [m.business_id],
      );
      owned[m.business_id] = { business, products, ...tables };
    }
    return {
      format: 'arbitrage-platform-export',
      version: 1,
      exportedAt: new Date().toISOString(),
      notice: 'Personal data held about you, and the full records of businesses you own. Amounts are integer minor units (e.g. cents).',
      profile,
      memberships,
      notifications,
      discoveriesSubmitted: discoveries,
      ownedBusinesses: owned,
    };
  });
}
