import 'server-only';
import { estimateResale, summarizeSold } from '@platform/marketplace';
import type { FxRate } from '@platform/profit';
import {
  type Assumptions,
  type Candidate,
  type Evaluated,
  MAX_RANKABLE_AGE_DAYS,
  type PriceSource,
  type ResaleInput,
  type VerificationStatus,
  evaluate,
  rank,
} from '@platform/sourcing';
import type { OnboardedContext } from '@/lib/context';
import { type Sql, withUser } from '@/lib/db';
import { storedRates } from '@/lib/fx';

/** Hard cap per source so one query never scans a country's whole history. */
export const CANDIDATE_LIMIT = 150;
/** Market-data snapshots older than this are not used for resale estimates. */
const STATS_MAX_AGE_DAYS = 7;
const MIN_ACTIVE = 5;

export const STATUSES: VerificationStatus[] = ['verified', 'corroborated', 'unverified', 'disputed'];
export const SOURCES = ['authorized_feed', 'your_team', 'community'] as const;

export interface Filters {
  country: string;
  retailer: string;
  category: string;
  marketplace: string;
  minProfit: string;
  minRoi: string;
  source: '' | PriceSource;
  status: '' | VerificationStatus;
  location: string;
}

const pick = (v: string | undefined, re: RegExp) => (v && re.test(v) ? v : '');

export function parseFilters(sp: Record<string, string | undefined>): Filters {
  return {
    country: pick(sp.country, /^[A-Z]{2}$/),
    retailer: pick(sp.retailer, /^[0-9a-f-]{36}$/),
    category: pick(sp.category, /^[a-z_]{1,40}$/),
    marketplace: pick(sp.marketplace, /^[A-Z0-9_]{3,20}$/),
    minProfit: pick(sp.minProfit?.trim(), /^-?\d{1,9}(\.\d{1,2})?$/),
    minRoi: pick(sp.minRoi?.trim(), /^-?\d{1,5}(\.\d{1,2})?$/),
    source: (SOURCES as readonly string[]).includes(sp.source ?? '') ? (sp.source as PriceSource) : '',
    status: (STATUSES as string[]).includes(sp.status ?? '') ? (sp.status as VerificationStatus) : '',
    location: (sp.location ?? '').trim().slice(0, 60),
  };
}

/** Everything the UI shows for one candidate, next to its evaluation. */
export interface OpportunityRow {
  key: string;
  source: PriceSource;
  productId: string;
  title: string | null;
  category: string | null;
  retailer: string;
  country: string;
  currency: string;
  minorUnit: number;
  priceMinor: string;
  regularMinor: string | null;
  priceType: string;
  stockStatus: string;
  quantitySeen: number | null;
  observedAt: Date;
  storeName: string | null;
  storeNumber: string | null;
  storeLocality: string | null;
  storeRegion: string | null;
  storePostal: string | null;
  provider: string | null;
  discoveryId: string | null;
  observationId: string | null;
  sharedAsDiscovery: boolean;
  resale: (ResaleInput & { minorUnit: number }) | null;
  evaluation: Evaluated;
}

interface RawCandidate extends Omit<OpportunityRow, 'resale' | 'evaluation' | 'source'> {
  source: PriceSource;
  expiresAt: Date | null;
  estimateCurrency: string | null;
  estimateMinor: string | null;
}

const COMMON = `p.title, coalesce(%CAT%, p.category_slug) as category, r.name as retailer, %T.country_code as country,
  %T.currency_code as currency, c.minor_unit as "minorUnit"`;

function candidateSql(source: PriceSource, f: Filters, args: unknown[]): string {
  const where: string[] = [];
  const t = source === 'community' ? 'd' : 'pp';
  const add = (v: unknown) => {
    args.push(v);
    return `$${args.length}`;
  };
  if (f.country) where.push(`${t}.country_code = ${add(f.country)}`);
  if (f.retailer) where.push(`${t}.retailer_id = ${add(f.retailer)}::uuid`);
  if (f.category) where.push(`coalesce(${source === 'community' ? 'd.category_slug' : 'null'}, p.category_slug) = ${add(f.category)}`);
  if (f.location) {
    const like = add(`%${f.location.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`);
    where.push(
      source === 'community'
        ? `(d.store_postal_code ilike ${like} or d.store_locality ilike ${like} or d.store_region ilike ${like})`
        : `(a.postal_code ilike ${like} or a.locality ilike ${like} or a.administrative_area ilike ${like} or sub.name ilike ${like})`,
    );
  }
  const extra = where.length ? ` and ${where.join(' and ')}` : '';
  const common = COMMON.replaceAll('%T', t).replace('%CAT%', source === 'community' ? 'd.category_slug' : 'null');
  const store = `l.name as "storeName", l.external_store_id as "storeNumber", a.locality as "storeLocality",
                 coalesce(a.administrative_area, sub.name) as "storeRegion", a.postal_code as "storePostal"`;
  const priceCols = `pp.price_minor::text as "priceMinor", pp.regular_price_minor::text as "regularMinor", pp.price_type as "priceType",
                     pp.stock_status as "stockStatus", pp.quantity_seen as "quantitySeen", pp.observed_at as "observedAt"`;
  const storeJoins = `left join retail_locations l on l.id = pp.retail_location_id
                      left join addresses a on a.id = l.address_id
                      left join country_subdivisions sub on sub.code = a.subdivision_code`;

  if (source === 'community') {
    return `select 'community' as source, 'd:' || d.id as key, d.product_id as "productId", ${common},
              d.buy_price_minor::text as "priceMinor", d.regular_price_minor::text as "regularMinor", d.price_type as "priceType",
              d.stock_status as "stockStatus", d.quantity_seen as "quantitySeen", d.observed_at as "observedAt",
              d.store_name as "storeName", d.store_number as "storeNumber", d.store_locality as "storeLocality",
              d.store_region as "storeRegion", d.store_postal_code as "storePostal", null::text as provider,
              d.id as "discoveryId", null::uuid as "observationId", false as "sharedAsDiscovery", d.expires_at as "expiresAt",
              d.estimate_currency as "estimateCurrency", d.estimate_price_minor::text as "estimateMinor"
       from discoveries d
       join products p on p.id = d.product_id join retailers r on r.id = d.retailer_id join currencies c on c.code = d.currency_code
       where d.visibility = 'community' and d.status = 'active' and d.expires_at > now()
         and d.observed_at > now() - make_interval(days => $2) and not app.discovery_is_mine(d.id) and $1::uuid is not null${extra}
       order by d.observed_at desc limit ${CANDIDATE_LIMIT + 1}`;
  }
  if (source === 'your_team') {
    return `select * from (
       select distinct on (pp.product_id, pp.retailer_id, pp.retail_location_id)
              'your_team' as source, 'o:' || pp.id as key, pp.product_id as "productId", ${common}, ${priceCols}, ${store},
              null::text as provider, dd.id as "discoveryId", pp.id as "observationId", dd.id is not null as "sharedAsDiscovery",
              null::timestamptz as "expiresAt", null::text as "estimateCurrency", null::text as "estimateMinor"
       from product_prices pp
       join products p on p.id = pp.product_id join retailers r on r.id = pp.retailer_id join currencies c on c.code = pp.currency_code
       ${storeJoins}
       left join discoveries dd on dd.price_observation_id = pp.id
       where pp.business_id = $1 and pp.observed_at > now() - make_interval(days => $2)${extra}
       order by pp.product_id, pp.retailer_id, pp.retail_location_id, pp.observed_at desc, pp.created_at desc
     ) x order by "observedAt" desc limit ${CANDIDATE_LIMIT + 1}`;
  }
  // Licensed feed: only rows received under an APPROVED authorization.
  return `select * from (
     select distinct on (pp.product_id, pp.retailer_id, pp.retail_location_id)
            'authorized_feed' as source, 'f:' || pp.id as key, pp.product_id as "productId", ${common}, ${priceCols}, ${store},
            ia.provider, null::uuid as "discoveryId", null::uuid as "observationId", false as "sharedAsDiscovery",
            null::timestamptz as "expiresAt", null::text as "estimateCurrency", null::text as "estimateMinor"
     from product_prices pp
     join integration_authorizations ia on ia.id = pp.integration_authorization_id and ia.status = 'approved'
     join products p on p.id = pp.product_id join retailers r on r.id = pp.retailer_id join currencies c on c.code = pp.currency_code
     ${storeJoins}
     where pp.business_id is null and pp.observed_at > now() - make_interval(days => $2)${extra} and $1::uuid is not null
     order by pp.product_id, pp.retailer_id, pp.retail_location_id, pp.observed_at desc
   ) x order by "observedAt" desc limit ${CANDIDATE_LIMIT + 1}`;
}

interface Marketplace { id: string; name: string; currency: string; minorUnit: number }

async function resaleEvidence(sql: Sql, businessId: string, mk: Marketplace, productIds: string[]) {
  const out = new Map<string, { resale: ResaleInput | null; sellThroughBps: number | null }>();
  if (!productIds.length) return out;
  const sales = await sql.query<{ productId: string; qty: number; unit: string }>(
    `select l.product_id as "productId", l.quantity as qty, l.unit_price_minor::text as unit
     from sales s join sale_lines l on l.sale_id = s.id
     where s.business_id = $1 and s.marketplace_id = $2 and s.currency_code = $3 and l.product_id = any($4::uuid[])`,
    [businessId, mk.id, mk.currency, productIds],
  );
  const sold = await sql.query<{ productId: string; price: string; qty: number | null; soldAt: Date }>(
    `select product_id as "productId", sold_price_minor::text as price, total_sold_quantity as qty, sold_at as "soldAt"
     from marketplace_sales_observations
     where product_id = any($1::uuid[]) and marketplace_id = $2 and currency_code = $3
       and sold_at > now() - interval '90 days' and source = 'ebay_marketplace_insights'`,
    [productIds, mk.id, mk.currency],
  );
  const stats = await sql.query<{ productId: string; p25: string | null; count: number | null; total: number | null }>(
    `select distinct on (product_id) product_id as "productId", fixed_total_p25_minor::text as p25,
            fixed_total_count as count, total_listings as total
     from marketplace_listing_stats
     where product_id = any($1::uuid[]) and marketplace_id = $2 and basis = 'active_listings' and currency_code = $3
       and computed_at > now() - make_interval(days => $4)
     order by product_id, computed_at desc`,
    [productIds, mk.id, mk.currency, STATS_MAX_AGE_DAYS],
  );
  const by = <T extends { productId: string }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) m.set(r.productId, [...(m.get(r.productId) ?? []), r]);
    return m;
  };
  const salesBy = by(sales);
  const soldBy = by(sold);
  const statsBy = new Map(stats.map((s) => [s.productId, s]));

  for (const id of productIds) {
    const yourSales = (salesBy.get(id) ?? []).flatMap((s) => Array.from({ length: Math.min(s.qty, 50) }, () => BigInt(s.unit)));
    const soldRows = soldBy.get(id) ?? [];
    const st = statsBy.get(id);
    // Same order as the Market page: your sales → authorized completed sales → asking-price lower quartile.
    const est = estimateResale({ currency: mk.currency, yourSales, completedSales: soldRows.map((r) => BigInt(r.price)), activeTotals: [] });
    let resale: ResaleInput | null = null;
    if (est) resale = { price: { amountMinor: est.valueMinor, currency: mk.currency }, basis: est.method === 'your_sales_median' ? 'your_sales' : 'completed_sales', sampleSize: est.sampleSize };
    else if (st?.p25 && (st.count ?? 0) >= MIN_ACTIVE) resale = { price: { amountMinor: BigInt(st.p25), currency: mk.currency }, basis: 'active_listings_p25', sampleSize: st.count };

    let sellThroughBps: number | null = null;
    if (soldRows.length && st?.total !== null && st?.total !== undefined) {
      const s = summarizeSold(soldRows.map((r) => ({ kind: 'completed_sale', observation: 'listing_last_sale', marketplaceId: mk.id, externalId: null, title: null, condition: 'unknown', currency: mk.currency, priceMinor: BigInt(r.price), soldAt: r.soldAt, totalSoldQuantity: r.qty, windowDays: 90, source: 'ebay_marketplace_insights' })), mk.currency);
      const denom = s.totalSoldQuantity + st.total;
      if (denom > 0) sellThroughBps = Math.round((s.totalSoldQuantity * 10000) / denom);
    }
    out.set(id, { resale, sellThroughBps });
  }
  return out;
}

export interface OpportunityData {
  filters: Filters;
  marketplaces: Marketplace[];
  marketplace: Marketplace | null;
  assumptions: { currency: string; minorUnit: number; shippingMinor: string; packagingMinor: string; taxBps: number; maxAgeDays: number } | null;
  feeSaved: boolean;
  resultCurrency: string;
  resultMinorUnit: number;
  ranked: OpportunityRow[];
  needsEvidence: OpportunityRow[];
  needsHidden: number;
  truncated: boolean;
  options: {
    countries: string[];
    retailers: Array<{ id: string; name: string }>;
    categories: string[];
  };
}

export async function loadOpportunities(ctx: OnboardedContext, filters: Filters, now = new Date()): Promise<OpportunityData> {
  const biz = ctx.active;
  return withUser(ctx.user, async (sql) => {
    const marketplaces = await sql.query<Marketplace & { primary: boolean }>(
      `select m.id, m.name, m.currency_code as currency, c.minor_unit as "minorUnit", bm.is_primary as primary
       from business_marketplaces bm join marketplaces m on m.id = bm.marketplace_id join currencies c on c.code = m.currency_code
       where bm.business_id = $1 and m.is_active order by bm.is_primary desc, m.name`,
      [biz.businessId],
    );
    const marketplace = marketplaces.find((x) => x.id === filters.marketplace) ?? marketplaces[0] ?? null;
    const defaults = await sql.one<{ currency: string; minorUnit: number; shippingMinor: string; packagingMinor: string; taxBps: number; maxAgeDays: number }>(
      `select d.currency_code as currency, c.minor_unit as "minorUnit", d.shipping_cost_minor::text as "shippingMinor",
              d.packaging_minor::text as "packagingMinor", d.sales_tax_bps as "taxBps", d.max_age_days as "maxAgeDays"
       from business_sourcing_defaults d join currencies c on c.code = d.currency_code where d.business_id = $1`,
      [biz.businessId],
    );
    const fee = marketplace
      ? await sql.one<{ fvf: number; perOrder: string; promoted: number; other: number; ship: boolean }>(
          `select final_value_fee_bps as fvf, per_order_fee_minor::text as "perOrder", promoted_listing_bps as promoted,
                  other_fee_bps as other, fee_applies_to_shipping as ship
           from business_fee_profiles where business_id = $1 and marketplace_id = $2`,
          [biz.businessId, marketplace.id],
        )
      : null;
    const result = await sql.one<{ minor: number }>('select minor_unit as minor from currencies where code = $1', [biz.baseCurrency]);
    const minors = await sql.query<{ code: string; minor: number }>('select code, minor_unit as minor from currencies');

    const maxAge = Math.min(defaults?.maxAgeDays ?? 7, MAX_RANKABLE_AGE_DAYS);
    const sources: PriceSource[] = filters.source ? [filters.source] : ['authorized_feed', 'your_team', 'community'];
    let truncated = false;
    const raw: RawCandidate[] = [];
    for (const src of sources) {
      const args: unknown[] = [biz.businessId, maxAge];
      const rows = await sql.query<RawCandidate>(candidateSql(src, filters, args), args);
      if (rows.length > CANDIDATE_LIMIT) truncated = true;
      raw.push(...rows.slice(0, CANDIDATE_LIMIT));
    }

    const discoveryIds = raw.filter((r) => r.source === 'community').map((r) => r.discoveryId!);
    const evidence = discoveryIds.length
      ? await sql.query<{ id: string; confirms: number; disputes: number; soldOut: number; match: boolean }>(
          `select discovery_id as id, confirms, disputes, sold_out as "soldOut", authorized_match as match from app.discovery_evidence($1::uuid[])`,
          [discoveryIds],
        )
      : [];
    const evBy = new Map(evidence.map((e) => [e.id, e]));
    const productIds = [...new Set(raw.map((r) => r.productId))];
    const resale = marketplace ? await resaleEvidence(sql, biz.businessId, marketplace, productIds) : new Map();

    const rates = await storedRates(sql, now);
    const fxRates: FxRate[] = Object.entries(rates)
      .filter(([k]) => k.endsWith(`>${biz.baseCurrency}`))
      .map(([k, r]) => ({ from: k.split('>')[0]!, to: biz.baseCurrency, rate: r.rate, rateDate: r.rateDate, source: 'database', provider: r.provider }));

    const assumptions: Assumptions | null = defaults && marketplace
      ? {
          resultCurrency: biz.baseCurrency,
          salesTaxBps: defaults.taxBps,
          shippingCost: { amountMinor: BigInt(defaults.shippingMinor), currency: defaults.currency },
          packaging: { amountMinor: BigInt(defaults.packagingMinor), currency: defaults.currency },
          marketplaceFee: fee
            ? { rateBps: fee.fvf + fee.promoted + fee.other, fixed: { amountMinor: BigInt(fee.perOrder), currency: marketplace.currency }, appliesToShipping: fee.ship }
            : null,
          // eBay's fee includes payment processing; conversion fees are not estimated here (see the calculator).
          paymentFee: { rateBps: 0, fixed: null },
          purchaseConversionBps: 0,
          payoutConversionBps: 0,
        }
      : null;
    const minorUnits = Object.fromEntries(minors.map((x) => [x.code, x.minor]));

    const rows: OpportunityRow[] = raw.map((r) => {
      const ev = r.discoveryId && r.source === 'community' ? evBy.get(r.discoveryId) : undefined;
      let res: ResaleInput | null = resale.get(r.productId)?.resale ?? null;
      if (!res && marketplace && r.estimateMinor && r.estimateCurrency === marketplace.currency) {
        res = { price: { amountMinor: BigInt(r.estimateMinor), currency: r.estimateCurrency }, basis: 'user_estimate', sampleSize: null };
      }
      const candidate: Candidate = {
        id: r.key,
        buy: { amountMinor: BigInt(r.priceMinor), currency: r.currency },
        evidence: {
          source: r.source,
          observedAt: r.observedAt,
          expiresAt: r.expiresAt,
          confirms: ev?.confirms ?? 0,
          disputes: ev?.disputes ?? 0,
          soldOut: ev?.soldOut ?? 0,
          authorizedMatch: ev?.match ?? false,
        },
        resale: res,
        sellThroughBps: resale.get(r.productId)?.sellThroughBps ?? null,
      };
      const evaluation = evaluate(candidate, { assumptions, minorUnits, rates: fxRates, now });
      const { expiresAt: _e, estimateCurrency: _c, estimateMinor: _m, ...display } = r;
      return { ...display, resale: res ? { ...res, minorUnit: minorUnits[res.price.currency] ?? 2 } : null, evaluation };
    });

    const mult = 10 ** (result?.minor ?? 2);
    const ranking = rank(
      rows.map((r) => r.evaluation),
      {
        minProfitMinor: filters.minProfit ? BigInt(Math.round(Number(filters.minProfit) * mult)) : null,
        minRoiBps: filters.minRoi ? Math.round(Number(filters.minRoi) * 100) : null,
        verification: filters.status ? [filters.status] : null,
      },
    );
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const needsAll = rows.filter((r) => r.evaluation.outcome.kind === 'needs_evidence' && (!filters.status || r.evaluation.verification === filters.status));

    const options = {
      countries: (await sql.query<{ code: string }>(
        `select distinct country_code as code from (
           select country_code from retailer_markets
           union select home_country from businesses where id = $1) x order by 1`,
        [biz.businessId],
      )).map((x) => x.code),
      retailers: await sql.query<{ id: string; name: string }>('select id, name from retailers order by name'),
      categories: (await sql.query<{ slug: string }>('select slug from product_categories order by sort_order')).map((x) => x.slug),
    };

    return {
      filters,
      marketplaces,
      marketplace,
      assumptions: defaults ?? null,
      feeSaved: Boolean(fee),
      resultCurrency: biz.baseCurrency,
      resultMinorUnit: result?.minor ?? 2,
      ranked: ranking.ranked.map((e) => byKey.get(e.id)!),
      needsEvidence: ranking.needsEvidence.map((e) => byKey.get(e.id)!),
      needsHidden: ranking.needsEvidence.length ? 0 : needsAll.length,
      truncated,
      options,
    };
  });
}
