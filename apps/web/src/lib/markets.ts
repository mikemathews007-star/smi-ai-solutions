import 'server-only';
import type { Sql } from '@/lib/db';

/** Replaces a business's sourcing countries and marketplaces (runs under the caller's RLS). */
export async function saveMarkets(sql: Sql, businessId: string, sourcingCountries: string[], marketplaces: string[]): Promise<void> {
  await sql.exec('delete from business_sourcing_countries where business_id = $1', [businessId]);
  await sql.exec('delete from business_marketplaces where business_id = $1', [businessId]);
  for (const c of new Set(sourcingCountries)) {
    await sql.exec('insert into business_sourcing_countries (business_id, country_code) values ($1, $2)', [businessId, c]);
  }
  let first = true;
  for (const mp of new Set(marketplaces)) {
    await sql.exec('insert into business_marketplaces (business_id, marketplace_id, is_primary) values ($1, $2, $3)', [businessId, mp, first]);
    first = false;
  }
}
