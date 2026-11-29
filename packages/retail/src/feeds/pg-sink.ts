// PostgreSQL sink for licensed feeds. Runs in trusted server code (worker /
// CLI) as `service_role`; the database still enforces the authorization gate
// with triggers, so a bug here cannot write unlicensed data.
import type pg from 'pg';
import type { StoreRecord } from './schema';
import type { AuthorizationCheck, FeedImportOptions, FeedSink, NormalizedPrice } from './import';

type Client = pg.Client | pg.PoolClient;

export class PgFeedSink implements FeedSink {
  constructor(private readonly client: Client) {}

  private async tx<T>(fn: () => Promise<T>): Promise<T> {
    await this.client.query('begin');
    try {
      await this.client.query("select set_config('request.jwt.claims', '', true)");
      await this.client.query('set local role service_role');
      const r = await fn();
      await this.client.query('commit');
      return r;
    } catch (e) {
      await this.client.query('rollback').catch(() => {});
      throw e;
    }
  }

  private async retailer(slug: string): Promise<string> {
    const r = await this.client.query<{ id: string }>('select id from retailers where slug = $1', [slug]);
    if (!r.rows[0]) throw new Error(`retailer ${slug} is not in the database`);
    return r.rows[0].id;
  }

  async checkAuthorization(retailerSlug: string, opts: FeedImportOptions): Promise<AuthorizationCheck> {
    return this.tx(async () => {
      const retailerId = await this.retailer(retailerSlug);
      const own = await this.client.query<{ capability: string }>(
        `select capability from integration_authorizations
         where id = $1 and provider = $2 and retailer_id = $3 and status = 'approved'`,
        [opts.authorizationId, opts.provider, retailerId],
      );
      if (!own.rows[0]) return { prices: false, inventory: false, stores: false };
      const all = await this.client.query<{ capability: string }>(
        `select capability from integration_authorizations
         where provider = $1 and retailer_id = $2 and status = 'approved'`,
        [opts.provider, retailerId],
      );
      const caps = new Set(all.rows.map((r) => r.capability));
      return {
        prices: own.rows[0].capability === 'retail_prices',
        inventory: caps.has('inventory'),
        stores: own.rows[0].capability === 'store_locations' || caps.has('store_locations'),
      };
    });
  }

  async writePrices(retailerSlug: string, rows: NormalizedPrice[], opts: FeedImportOptions) {
    return this.tx(async () => {
      const retailerId = await this.retailer(retailerSlug);
      const out: Array<'inserted' | 'duplicate' | { rejected: string }> = [];
      for (const row of rows) {
        await this.client.query('savepoint rec');
        try {
          const productId = await this.resolveProduct(retailerId, opts.country, row);
          let locationId: string | null = null;
          if (row.storeNumber) {
            const loc = await this.client.query<{ id: string }>(
              `select id from retail_locations
               where retailer_id = $1 and country_code = $2 and external_store_id = $3 and business_id is null`,
              [retailerId, opts.country, row.storeNumber],
            );
            if (!loc.rows[0]) {
              await this.client.query('rollback to savepoint rec');
              out.push({ rejected: `unknown store ${row.storeNumber} (import the store directory first)` });
              continue;
            }
            locationId = loc.rows[0].id;
          }
          const res = await this.client.query(
            `insert into product_prices (product_id, retailer_id, country_code, retail_location_id, currency_code,
               price_minor, regular_price_minor, price_type, stock_status, quantity_reported, source_type, source_ref,
               integration_authorization_id, observed_at)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
             on conflict (integration_authorization_id, source_ref)
               where integration_authorization_id is not null and source_ref is not null
             do nothing`,
            [
              productId, retailerId, opts.country, locationId, row.currency,
              row.priceMinor.toString(), row.regularPriceMinor?.toString() ?? null, row.priceType,
              row.availability?.status ?? 'unknown', row.availability?.quantity ?? null,
              opts.sourceType, row.recordId, opts.authorizationId, row.observedAt,
            ],
          );
          await this.client.query('release savepoint rec');
          out.push(res.rowCount ? 'inserted' : 'duplicate');
        } catch (e) {
          await this.client.query('rollback to savepoint rec');
          const msg = (e as Error).message;
          // Authorization failures abort the whole import: they are not per-record problems.
          if ((e as { code?: string }).code === '42501') throw e;
          out.push({ rejected: msg });
        }
      }
      return out;
    });
  }

  private async resolveProduct(retailerId: string, country: string, row: NormalizedPrice): Promise<string> {
    let productId: string | undefined;
    if (row.gtin) {
      const r = await this.client.query<{ product_id: string }>(
        'select product_id from product_identifiers where gtin14 = $1 and not is_restricted_circulation limit 1',
        [row.gtin.gtin14],
      );
      productId = r.rows[0]?.product_id;
    }
    if (!productId && row.retailerSku) {
      const r = await this.client.query<{ product_id: string }>(
        `select product_id from product_identifiers
         where id_type = 'RETAILER_SKU' and retailer_id = $1 and country_code = $2
           and coalesce(scheme, '') = $3 and upper(value) = upper($4)`,
        [retailerId, country, row.retailerSku.scheme, row.retailerSku.value],
      );
      productId = r.rows[0]?.product_id;
    }
    if (!productId) {
      const p = await this.client.query<{ id: string }>(
        "insert into products (title, brand, created_via) values ($1, $2, 'vendor_feed') returning id",
        [row.title ?? null, row.brand ?? null],
      );
      productId = p.rows[0]!.id;
    } else if (row.title) {
      await this.client.query('update products set title = $2 where id = $1 and title is null', [productId, row.title]);
    }
    // Attach identifiers the product does not have yet (conflicts are left alone).
    if (row.gtin) {
      await this.client.query(
        `insert into product_identifiers (product_id, id_type, value)
         select $1, $2::identifier_type, $3
         where not exists (select 1 from product_identifiers where gtin14 = $4)`,
        [productId, row.gtin.type, row.gtin.value, row.gtin.gtin14],
      );
    }
    if (row.retailerSku) {
      await this.client.query(
        `insert into product_identifiers (product_id, id_type, value, retailer_id, country_code, scheme)
         select $1, 'RETAILER_SKU', $2, $3, $4, $5
         where not exists (
           select 1 from product_identifiers where id_type = 'RETAILER_SKU' and retailer_id = $3
             and country_code = $4 and coalesce(scheme, '') = $5 and upper(value) = upper($2))`,
        [productId, row.retailerSku.value, retailerId, country, row.retailerSku.scheme],
      );
    }
    return productId;
  }

  async writeStores(retailerSlug: string, rows: StoreRecord[], opts: FeedImportOptions): Promise<number> {
    return this.tx(async () => {
      const retailerId = await this.retailer(retailerSlug);
      let written = 0;
      for (const s of rows) {
        const existing = await this.client.query<{ id: string; address_id: string | null }>(
          `select id, address_id from retail_locations
           where retailer_id = $1 and country_code = $2 and external_store_id = $3 and business_id is null`,
          [retailerId, opts.country, s.storeNumber],
        );
        const addr = await this.client.query<{ id: string }>(
          `insert into addresses (country_code, address_line1, locality, administrative_area, postal_code, timezone)
           values ($1, $2, $3, $4, $5, $6) returning id`,
          [opts.country, s.address.line1, s.address.locality, s.address.region ?? null, s.address.postalCode ?? null, s.timezone],
        );
        if (existing.rows[0]) {
          await this.client.query('update retail_locations set name = $2, address_id = $3, timezone = $4 where id = $1', [
            existing.rows[0].id, s.name, addr.rows[0]!.id, s.timezone,
          ]);
        } else {
          await this.client.query(
            `insert into retail_locations (retailer_id, country_code, external_store_id, name, address_id, timezone)
             values ($1, $2, $3, $4, $5, $6)`,
            [retailerId, opts.country, s.storeNumber, s.name, addr.rows[0]!.id, s.timezone],
          );
        }
        written += 1;
      }
      return written;
    });
  }

  async logRun(entry: { provider: string; operation: string; ok: boolean; metadata: Record<string, number | string> }) {
    await this.tx(() =>
      this.client.query(
        `insert into integration_logs (provider, operation, direction, result, metadata)
         values ($1, $2, 'inbound', $3, $4)`,
        [entry.provider, entry.operation, entry.ok ? 'success' : 'rejected', JSON.stringify(entry.metadata)],
      ),
    );
  }
}
