'use server';

import { allowAction } from '@/lib/rate-limit';
import { type IntegrationLogEntry, decimalToMinor } from '@platform/retail';
import { summarizeActive } from '@platform/marketplace';
import { callsToday, logMarketplaceCall, saveActiveSearch, saveSoldObservations } from '@platform/marketplace/pg';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { can, getAppContext } from '@/lib/context';
import { classifyDbError, dbErrorKey, withServerClient, withUser } from '@/lib/db';
import { getEnv } from '@/lib/env';
import { LISTING_TTL_MS, ebay } from '@/lib/marketplace';
import { zonedLocalToUtc } from '@/lib/time';
import { marketLookupCap } from '@/lib/billing';
import { type FormState, fieldErrors, formValues } from '@/lib/validation';

const UUID = /^[0-9a-f-]{36}$/;
const MARKETPLACE = /^[A-Z0-9_]{3,20}$/;

async function activeContext(form: FormData, permission: string) {
  const ctx = await getAppContext();
  if (!ctx.active || String(form.get('businessId')) !== ctx.active.businessId) return { error: 'settings.staleBusiness' as const };
  if (!can(ctx, permission)) return { error: 'common.noPermission' as const };
  return { ctx, active: ctx.active };
}

/**
 * Fetches active eBay listings for a product by barcode, stores them in the
 * shared cache and appends a statistics snapshot. Cache-first: a recent
 * snapshot is reused to conserve the eBay quota; each business has a daily cap.
 */
export async function refreshMarket(form: FormData): Promise<void> {
  const productId = String(form.get('productId') ?? '');
  const marketplaceId = String(form.get('marketplaceId') ?? '');
  if (!UUID.test(productId) || !MARKETPLACE.test(marketplaceId)) redirect('/sourcing');
  const back = (notice: string) => `/sourcing/products/${productId}/market?mp=${marketplaceId}&notice=${notice}`;
  const s = await activeContext(form, 'sourcing.write');
  if ('error' in s) redirect(back('market-unavailable'));
  const { ctx, active } = s;
  const env = getEnv();
  const adapter = ebay();
  if (!adapter.configured) redirect(back('market-unavailable'));

  const info = await withUser(ctx.user, async (sql) => ({
    gtin: await sql.one<{ value: string }>(
      `select value from product_identifiers where product_id = $1 and gtin14 is not null and not is_restricted_circulation
       order by array_position(array['UPC_A','EAN_13','GTIN_13','GTIN_12','ISBN_13','EAN_8','GTIN_14','UPC_E','ISBN_10']::identifier_type[], id_type)
       limit 1`,
      [productId],
    ),
    lastFetched: (await sql.one<{ at: Date | null }>(
      `select max(computed_at) as at from marketplace_listing_stats where product_id = $1 and marketplace_id = $2 and basis = 'active_listings'`,
      [productId, marketplaceId],
    ))?.at,
    market: await sql.one<{ country: string; currency: string }>(
      'select country_code as country, currency_code as currency from marketplaces where id = $1 and is_active',
      [marketplaceId],
    ),
    soldAuth: await sql.one<{ id: string }>(
      "select id from integration_authorizations where provider = 'ebay' and capability = 'sold_data' and marketplace_id = $1 and status = 'approved'",
      [marketplaceId],
    ),
  }));
  if (!info.market) redirect(back('market-unavailable'));
  if (!info.gtin) redirect(back('market-no-barcode'));
  if (info.lastFetched && Date.now() - info.lastFetched.getTime() < env.EBAY_REFRESH_MIN_AGE_MINUTES * 60_000) {
    redirect(back('market-fresh'));
  }
  const used = await withServerClient((c) => callsToday(c, active.businessId, 'ebay'));
  const cap = await withUser(ctx.user, (sql) => marketLookupCap(sql, active.businessId, env.EBAY_DAILY_CALLS_PER_BUSINESS));
  if (used >= cap) redirect(back('market-quota'));

  const calls: IntegrationLogEntry[] = [];
  const result = await adapter.searchActive(
    { marketplaceId, match: { by: 'gtin', gtin: info.gtin!.value }, limit: 100, delivery: { country: info.market!.country } },
    { log: (e) => calls.push(e) },
  );
  await withServerClient(async (c) => {
    for (const e of calls) await logMarketplaceCall(c, active.businessId, e);
    if (result.ok) {
      const summary = summarizeActive(result.value.listings, result.value.total, info.market!.currency);
      await saveActiveSearch(c, { productId, result: result.value, summary, marketplaceId, ttlMs: LISTING_TTL_MS });
    }
  });
  if (!result.ok) {
    console.error('eBay refresh failed', result.error.kind, result.error.status);
    redirect(back('market-failed'));
  }

  // Sold data only through an approved Marketplace Insights authorization.
  if (info.soldAuth) {
    const categories = mostCommon(result.value.listings.flatMap((l) => l.categoryIds));
    if (categories.length) {
      const soldCalls: IntegrationLogEntry[] = [];
      const sold = await adapter.searchSold(
        { marketplaceId, match: { by: 'gtin', gtin: info.gtin!.value }, categoryIds: categories.slice(0, 1) },
        { approved: true, log: (e) => soldCalls.push(e) },
      );
      await withServerClient(async (c) => {
        for (const e of soldCalls) await logMarketplaceCall(c, active.businessId, e);
        if (sold.ok) await saveSoldObservations(c, { productId, authorizationId: info.soldAuth!.id, observations: sold.value.observations });
      });
    }
  }
  revalidatePath(`/sourcing/products/${productId}/market`);
  redirect(back('market-refreshed'));
}

function mostCommon(xs: string[]): string[] {
  const counts = new Map<string, number>();
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([x]) => x);
}

// ---------------------------------------------------------------------------
// Actual user sales (manual entry)
// ---------------------------------------------------------------------------
const money = z.union([z.string().trim().regex(/^\d{1,13}(\.\d{1,4})?$/, 'market.saleErrors.amount'), z.literal('')]).default('');

const saleSchema = z.object({
  productId: z.string().regex(UUID),
  marketplaceId: z.string().regex(MARKETPLACE),
  soldAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'sourcing.errors.observedInvalid'),
  quantity: z.string().trim().regex(/^[1-9]\d{0,4}$/, 'market.saleErrors.quantity'),
  unitPrice: z.string().trim().regex(/^\d{1,13}(\.\d{1,4})?$/, 'market.saleErrors.amount'),
  shippingCharged: money,
  marketplaceFees: money,
  shippingCost: money,
  otherCosts: money,
  destinationCountry: z.string().regex(/^[A-Z]{2}$/, 'validation.countryRequired'),
  orderId: z.string().trim().max(100).default(''),
});

export async function recordSale(_prev: FormState, form: FormData): Promise<FormState> {
  const s = await activeContext(form, 'sales.write');
  if ('error' in s) return { status: 'error', message: s.error };
  const { ctx, active } = s;
  if (!(await allowAction(ctx.user, 'sale.record'))) return { status: 'error', message: 'common.rateLimited' };
  const raw = formValues(form);
  const parsed = saleSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  const d = parsed.data;
  const soldAt = zonedLocalToUtc(d.soldAt, active.timezone);
  if (!soldAt) return { status: 'error', fieldErrors: { soldAt: ['sourcing.errors.observedInvalid'] }, values: raw };
  if (soldAt.getTime() > Date.now() + 5 * 60_000) return { status: 'error', fieldErrors: { soldAt: ['market.saleErrors.future'] }, values: raw };

  try {
    await withUser(ctx.user, async (sql) => {
      const mk = await sql.one<{ currency: string; minor: number }>(
        `select m.currency_code as currency, c.minor_unit as minor from marketplaces m join currencies c on c.code = m.currency_code
         where m.id = $1 and m.is_active`,
        [d.marketplaceId],
      );
      if (!mk) throw Object.assign(new Error('marketplace'), { code: '22023' });
      const amt = (v: string) => (v ? decimalToMinor(v, mk.minor) : 0n);
      const unit = amt(d.unitPrice);
      const parts = [unit, amt(d.shippingCharged), amt(d.marketplaceFees), amt(d.shippingCost), amt(d.otherCosts)];
      if (parts.some((p) => p === null)) throw Object.assign(new Error('amount'), { field: 'unitPrice' });
      const [u, ship, fees, shipCost, other] = parts as bigint[];
      const qty = Number(d.quantity);
      const sale = await sql.one<{ id: string }>(
        `insert into sales (business_id, channel, marketplace_id, external_order_id, sold_at, destination_country, currency_code,
           item_subtotal_minor, shipping_charged_minor, marketplace_fees_minor, shipping_cost_minor, other_costs_minor,
           fees_are_actual, source, created_by)
         values ($1, 'marketplace', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, false, 'manual', $12) returning id`,
        [
          active.businessId, d.marketplaceId, d.orderId || null, soldAt, d.destinationCountry, mk.currency,
          (u! * BigInt(qty)).toString(), ship!.toString(), fees!.toString(), shipCost!.toString(), other!.toString(), ctx.user.id,
        ],
      );
      await sql.exec(
        'insert into sale_lines (sale_id, business_id, product_id, quantity, unit_price_minor) values ($1, $2, $3, $4, $5)',
        [sale!.id, active.businessId, d.productId, qty, u!.toString()],
      );
    });
  } catch (err) {
    if ((err as { field?: string }).field) return { status: 'error', fieldErrors: { unitPrice: ['market.saleErrors.amount'] }, values: raw };
    const kind = classifyDbError(err);
    if (kind === 'conflict') return { status: 'error', fieldErrors: { orderId: ['market.saleErrors.duplicate'] }, values: raw };
    if (kind === 'unknown') console.error('record sale failed', err);
    return { status: 'error', message: dbErrorKey(kind), values: raw };
  }
  redirect(`/sourcing/products/${d.productId}/market?mp=${d.marketplaceId}&notice=sale-recorded`);
}

// ---------------------------------------------------------------------------
// Fee settings
// ---------------------------------------------------------------------------
const pct = z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$/, 'market.rateInvalid');
const feeSchema = z.object({
  marketplaceId: z.string().regex(MARKETPLACE),
  fvfRate: pct,
  perOrder: z.string().trim().regex(/^\d{1,6}(\.\d{1,2})?$/, 'market.saleErrors.amount'),
  promotedRate: z.union([pct, z.literal('')]).default(''),
  otherRate: z.union([pct, z.literal('')]).default(''),
  appliesToShipping: z.string().optional(),
  sourceNote: z.string().trim().max(500).default(''),
});

const toBps = (v: string) => (v ? Number(decimalToMinor(v, 2)) : 0);

export async function saveFeeProfile(_prev: FormState, form: FormData): Promise<FormState> {
  const s = await activeContext(form, 'business.update');
  if ('error' in s) return { status: 'error', message: s.error };
  const { ctx, active } = s;
  const raw = formValues(form);
  const parsed = feeSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  const d = parsed.data;
  try {
    await withUser(ctx.user, async (sql) => {
      const mk = await sql.one<{ currency: string; minor: number }>(
        `select m.currency_code as currency, c.minor_unit as minor from marketplaces m join currencies c on c.code = m.currency_code where m.id = $1`,
        [d.marketplaceId],
      );
      if (!mk) throw Object.assign(new Error('marketplace'), { code: '22023' });
      await sql.exec(
        `insert into business_fee_profiles (business_id, marketplace_id, currency_code, final_value_fee_bps, per_order_fee_minor,
           promoted_listing_bps, other_fee_bps, fee_applies_to_shipping, source_note, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         on conflict (business_id, marketplace_id) do update set
           final_value_fee_bps = excluded.final_value_fee_bps, per_order_fee_minor = excluded.per_order_fee_minor,
           promoted_listing_bps = excluded.promoted_listing_bps, other_fee_bps = excluded.other_fee_bps,
           fee_applies_to_shipping = excluded.fee_applies_to_shipping, source_note = excluded.source_note,
           updated_by = excluded.updated_by`,
        [
          active.businessId, d.marketplaceId, mk.currency, toBps(d.fvfRate), decimalToMinor(d.perOrder, mk.minor)!.toString(),
          toBps(d.promotedRate), toBps(d.otherRate), d.appliesToShipping === 'on', d.sourceNote || null, ctx.user.id,
        ],
      );
    });
  } catch (err) {
    const kind = classifyDbError(err);
    if (kind === 'invalid') return { status: 'error', fieldErrors: { fvfRate: ['market.rateInvalid'] }, values: raw };
    if (kind === 'unknown') console.error('save fees failed', err);
    return { status: 'error', message: dbErrorKey(kind), values: raw };
  }
  revalidatePath('/', 'layout');
  return { status: 'success', message: 'market.feesSaved', values: raw };
}
