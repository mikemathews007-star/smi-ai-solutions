// Persisting marketplace API results into the shared cache, as the narrow
// `marketplace_writer` role (no access to tenant data). Each call runs in its
// own transaction on a server-side connection.
import type pg from 'pg';
import type { ActiveSummary } from './analytics';
import type { ActiveSearchResult, SoldObservation } from './types';
import type { IntegrationLogEntry } from '@platform/retail';

type Client = pg.Client | pg.PoolClient;

async function asWriter<T>(client: Client, fn: () => Promise<T>): Promise<T> {
  await client.query('begin');
  try {
    await client.query("select set_config('request.jwt.claims', '', true)");
    await client.query('set local role marketplace_writer');
    const r = await fn();
    await client.query('commit');
    return r;
  } catch (e) {
    await client.query('rollback').catch(() => {});
    throw e;
  }
}

/** Upserts listings and appends a statistics snapshot (the market's price history). */
export async function saveActiveSearch(
  client: Client,
  args: { productId: string | null; result: ActiveSearchResult; summary: ActiveSummary; marketplaceId: string; ttlMs: number },
): Promise<void> {
  const { productId, result, summary, marketplaceId } = args;
  const expiresAt = new Date(result.fetchedAt.getTime() + args.ttlMs);
  const tiedProduct = result.match.by === 'keyword' ? null : productId;
  await asWriter(client, async () => {
    for (const l of result.listings) {
      await client.query(
        `insert into marketplace_listings (marketplace_id, external_listing_id, product_id, title, condition, condition_id,
           listing_format, buying_options, currency_code, price_minor, shipping_type, shipping_minor, shipping_cost_type,
           quantity_available, seller_ref_hash, seller_feedback_score, seller_feedback_percentage, seller_account_type,
           bid_count, watch_count, item_country_code, item_web_url, item_created_at, item_ends_at, listing_status, source,
           first_seen_at, last_seen_at, expires_at, match_method)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,null,$14,$15,$16,$17,$18,$19,
                 (select code from countries where code = $20),$21,$22,$23,'active','ebay_browse',$24,$24,$25,$26)
         on conflict (marketplace_id, external_listing_id) do update set
           title = excluded.title, condition = excluded.condition, condition_id = excluded.condition_id,
           listing_format = excluded.listing_format, buying_options = excluded.buying_options,
           price_minor = excluded.price_minor, shipping_type = excluded.shipping_type, shipping_minor = excluded.shipping_minor,
           shipping_cost_type = excluded.shipping_cost_type, seller_feedback_score = excluded.seller_feedback_score,
           seller_feedback_percentage = excluded.seller_feedback_percentage, bid_count = excluded.bid_count,
           watch_count = excluded.watch_count, item_ends_at = excluded.item_ends_at, listing_status = 'active',
           last_seen_at = excluded.last_seen_at, expires_at = excluded.expires_at,
           -- a keyword hit never overrides a barcode/catalog match
           product_id = case when excluded.match_method = 'keyword' then marketplace_listings.product_id else excluded.product_id end,
           match_method = case when excluded.match_method = 'keyword' then marketplace_listings.match_method else excluded.match_method end`,
        [
          marketplaceId, l.externalId, tiedProduct, l.title, l.condition, l.conditionId,
          l.buyingOptions.includes('AUCTION') ? 'auction' : l.buyingOptions.includes('FIXED_PRICE') ? 'fixed_price' : 'unknown',
          l.buyingOptions, l.currency, l.priceMinor.toString(), l.shipping.type, l.shipping.costMinor?.toString() ?? null,
          l.shipping.type === 'calculated' ? 'CALCULATED' : l.shipping.type === 'unknown' ? null : 'FIXED',
          l.sellerRef, l.sellerFeedbackScore, l.sellerFeedbackPercentage, l.sellerAccountType,
          l.bidCount, l.watchCount, l.itemCountry, l.url, l.createdAt, l.endsAt, result.fetchedAt, expiresAt, result.match.by,
        ],
      );
    }
    if (tiedProduct && result.match.by !== 'keyword') {
      await client.query(
        `insert into marketplace_listing_stats (product_id, marketplace_id, basis, condition, currency_code, sample_size, seller_count,
           price_min_minor, price_p25_minor, price_median_minor, price_p75_minor, price_max_minor, computed_at, source,
           match_method, total_listings, total_median_minor, shipping_known_count, free_shipping_count, auction_count,
           top_seller_share_bps, watch_count_total, fixed_total_p25_minor, fixed_total_count)
         values ($1, $2, 'active_listings', 'unknown', $3, $4, $5, $6, $7, $8, $9, $10, $11, 'ebay_browse', $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)`,
        [
          tiedProduct, marketplaceId, summary.currency, summary.sampleSize, summary.competition.sellerCount,
          summary.min?.toString() ?? null, summary.p25?.toString() ?? null, summary.median?.toString() ?? null,
          summary.p75?.toString() ?? null, summary.max?.toString() ?? null, result.fetchedAt, result.match.by,
          result.total, summary.totalMedian?.toString() ?? null, summary.shippingKnownCount, summary.freeShippingCount,
          summary.auctionCount, summary.competition.topSellerShareBps, summary.watchCountTotal,
          summary.fixedTotalP25?.toString() ?? null, summary.fixedTotalCount,
        ],
      );
    }
  });
}

/** Stores authorized sold observations (the DB requires an approved sold_data authorization). */
export async function saveSoldObservations(
  client: Client,
  args: { productId: string; authorizationId: string; observations: SoldObservation[] },
): Promise<number> {
  return asWriter(client, async () => {
    let n = 0;
    for (const o of args.observations) {
      const r = await client.query(
        `insert into marketplace_sales_observations (marketplace_id, product_id, external_listing_id, condition, currency_code,
           sold_price_minor, quantity, sold_at, source, source_ref, integration_authorization_id, observation_kind,
           total_sold_quantity, window_days)
         values ($1, $2, $3, $4, $5, $6, 1, $7, 'ebay_marketplace_insights', $8, $9, 'listing_last_sale', $10, $11)
         on conflict do nothing`,
        [
          o.marketplaceId, args.productId, o.externalId, o.condition, o.currency, o.priceMinor.toString(), o.soldAt,
          `${o.externalId}:${o.soldAt.toISOString()}`, args.authorizationId, o.totalSoldQuantity, o.windowDays,
        ],
      );
      n += r.rowCount ?? 0;
    }
    return n;
  });
}

/** Records an API call against a business (for per-business quotas and audit). */
export async function logMarketplaceCall(client: Client, businessId: string | null, e: IntegrationLogEntry): Promise<void> {
  await asWriter(client, () =>
    client.query(
      `insert into integration_logs (business_id, provider, operation, direction, result, http_status, duration_ms, metadata)
       values ($1, $2, $3, 'outbound', $4, $5, $6, $7)`,
      [businessId, e.provider, e.operation, e.result, e.httpStatus ?? null, e.durationMs ?? null, JSON.stringify({ attempt: e.attempt ?? 1 })],
    ),
  );
}

/** Outbound calls attributed to a business since the start of the UTC day. */
export async function callsToday(client: Client, businessId: string, provider: string): Promise<number> {
  return asWriter(client, async () => {
    const r = await client.query<{ n: number }>(
      `select count(*)::int as n from integration_logs
       where business_id = $1 and provider = $2 and direction = 'outbound' and occurred_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`,
      [businessId, provider],
    );
    return r.rows[0]!.n;
  });
}
