// Licensed feed import: validate → normalize → write through a sink.
// The sink (PostgreSQL in production) re-checks the authorization in the
// database, where a trigger also refuses automated prices without one.
import { toGtin14 } from '../gtin';
import type { IdentifierType, RetailerAdapter } from '../types';
import { decimalToMinor } from './money';
import { type FeedRecord, type StoreRecord, feedRecordSchema, storeRecordSchema } from './schema';

export interface FeedImportOptions {
  provider: string;            // e.g. 'homedepot_affiliate_feed'
  authorizationId: string;     // integration_authorizations.id
  country: string;             // retailer market
  sourceType: 'vendor_feed' | 'partner_feed';
}

export interface NormalizedPrice {
  recordId: string;
  retailerSku?: { scheme: string; value: string };
  gtin?: { type: IdentifierType; value: string; gtin14: string };
  mpn?: string;
  title?: string;
  brand?: string;
  currency: string;
  priceMinor: bigint;
  regularPriceMinor: bigint | null;
  priceType: FeedRecord['priceType'];
  storeNumber: string | null;
  availability: { status: 'in_stock' | 'limited' | 'out_of_stock' | 'unknown'; quantity: number | null } | null;
  observedAt: Date;
}

export interface AuthorizationCheck {
  /** Approved for retail_prices (required to import anything). */
  prices: boolean;
  /** Approved for inventory (required to keep stock levels). */
  inventory: boolean;
  /** Approved for store_locations (required to import stores). */
  stores: boolean;
}

export interface FeedSink {
  checkAuthorization(retailerSlug: string, opts: FeedImportOptions): Promise<AuthorizationCheck>;
  writePrices(retailerSlug: string, rows: NormalizedPrice[], opts: FeedImportOptions): Promise<Array<'inserted' | 'duplicate' | { rejected: string }>>;
  writeStores(retailerSlug: string, rows: StoreRecord[], opts: FeedImportOptions): Promise<number>;
  logRun(entry: { provider: string; operation: string; ok: boolean; metadata: Record<string, number | string> }): Promise<void>;
}

export interface ImportSummary {
  received: number;
  inserted: number;
  duplicates: number;
  rejected: Array<{ index: number; reason: string }>;
  /** Records whose stock levels were discarded because inventory is not authorized. */
  availabilityDropped: number;
}

export class FeedNotAuthorizedError extends Error {}

const GTIN_TYPE: Record<number, IdentifierType> = { 8: 'EAN_8', 12: 'UPC_A', 13: 'EAN_13', 14: 'GTIN_14' };

export function normalizeRecord(
  raw: unknown,
  adapter: RetailerAdapter,
  opts: Pick<FeedImportOptions, 'country'>,
  minorUnit: number,
  now: Date = new Date(),
): { ok: true; row: NormalizedPrice } | { ok: false; reason: string } {
  const parsed = feedRecordSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: parsed.error.issues.map((i) => `${i.path.join('.') || 'record'}: ${i.message}`).join('; ') };
  const r = parsed.data;

  const market = adapter.descriptor.markets.find((m) => m.country === opts.country);
  if (!market) return { ok: false, reason: `retailer has no ${opts.country} market` };
  if (r.currency !== market.currency) return { ok: false, reason: `currency ${r.currency} does not match market currency ${market.currency}` };

  if (r.retailerSku && !adapter.descriptor.identifierSchemes.some((s) => s.scheme === r.retailerSku!.scheme)) {
    return { ok: false, reason: `unknown SKU scheme ${r.retailerSku.scheme}` };
  }
  let gtin: NormalizedPrice['gtin'];
  if (r.gtin) {
    const type = /^97[89]\d{10}$/.test(r.gtin) ? 'ISBN_13' : GTIN_TYPE[r.gtin.length];
    const gtin14 = type ? toGtin14(type, r.gtin) : null;
    if (!type || !gtin14) return { ok: false, reason: `invalid GTIN ${r.gtin}` };
    gtin = { type, value: r.gtin, gtin14 };
  }

  const priceMinor = decimalToMinor(r.price, minorUnit);
  if (priceMinor === null) return { ok: false, reason: `price ${r.price} has more decimals than ${r.currency} allows` };
  const regularPriceMinor = r.regularPrice ? decimalToMinor(r.regularPrice, minorUnit) : null;
  if (r.regularPrice && regularPriceMinor === null) return { ok: false, reason: `invalid regular price ${r.regularPrice}` };

  let storeNumber: string | null = null;
  if (r.storeNumber) {
    storeNumber = adapter.parseStoreNumber(r.storeNumber);
    if (!storeNumber) return { ok: false, reason: `invalid store number ${r.storeNumber}` };
  }

  const observedAt = new Date(r.observedAt);
  if (observedAt.getTime() > now.getTime() + 5 * 60_000) return { ok: false, reason: 'observedAt is in the future' };

  return {
    ok: true,
    row: {
      recordId: r.recordId,
      retailerSku: r.retailerSku,
      gtin,
      mpn: r.mpn,
      title: r.title,
      brand: r.brand,
      currency: r.currency,
      priceMinor,
      regularPriceMinor,
      priceType: r.priceType,
      storeNumber,
      availability: r.availability ? { status: r.availability.status, quantity: r.availability.quantity ?? null } : null,
      observedAt,
    },
  };
}

/** Imports price/availability records. Throws FeedNotAuthorizedError if not approved. */
export async function importPriceFeed(
  records: unknown[],
  adapter: RetailerAdapter,
  opts: FeedImportOptions,
  sink: FeedSink,
  minorUnit: number,
): Promise<ImportSummary> {
  const auth = await sink.checkAuthorization(adapter.descriptor.slug, opts);
  if (!auth.prices) {
    await sink.logRun({ provider: opts.provider, operation: 'feed.prices', ok: false, metadata: { reason: 'not_authorized' } });
    throw new FeedNotAuthorizedError(`${opts.provider} is not approved to supply ${adapter.descriptor.name} prices`);
  }

  const summary: ImportSummary = { received: records.length, inserted: 0, duplicates: 0, rejected: [], availabilityDropped: 0 };
  const valid: Array<{ index: number; row: NormalizedPrice }> = [];
  records.forEach((raw, index) => {
    const n = normalizeRecord(raw, adapter, opts, minorUnit);
    if (!n.ok) summary.rejected.push({ index, reason: n.reason });
    else {
      if (n.row.availability && !auth.inventory) {
        n.row.availability = null; // never keep stock levels we are not licensed to use
        summary.availabilityDropped += 1;
      }
      valid.push({ index, row: n.row });
    }
  });

  const BATCH = 500;
  for (let i = 0; i < valid.length; i += BATCH) {
    const batch = valid.slice(i, i + BATCH);
    const results = await sink.writePrices(adapter.descriptor.slug, batch.map((b) => b.row), opts);
    results.forEach((res, j) => {
      if (res === 'inserted') summary.inserted += 1;
      else if (res === 'duplicate') summary.duplicates += 1;
      else summary.rejected.push({ index: batch[j]!.index, reason: res.rejected });
    });
  }

  await sink.logRun({
    provider: opts.provider,
    operation: 'feed.prices',
    ok: summary.rejected.length === 0,
    metadata: {
      received: summary.received,
      inserted: summary.inserted,
      duplicates: summary.duplicates,
      rejected: summary.rejected.length,
      availability_dropped: summary.availabilityDropped,
    },
  });
  return summary;
}

/** Imports a store directory. Requires an approved store_locations authorization. */
export async function importStoreFeed(
  records: unknown[],
  adapter: RetailerAdapter,
  opts: FeedImportOptions,
  sink: FeedSink,
): Promise<{ written: number; rejected: Array<{ index: number; reason: string }> }> {
  const auth = await sink.checkAuthorization(adapter.descriptor.slug, opts);
  if (!auth.stores) throw new FeedNotAuthorizedError(`${opts.provider} is not approved to supply ${adapter.descriptor.name} stores`);
  const rejected: Array<{ index: number; reason: string }> = [];
  const rows: StoreRecord[] = [];
  records.forEach((raw, index) => {
    const p = storeRecordSchema.safeParse(raw);
    if (!p.success) return rejected.push({ index, reason: p.error.issues.map((i) => i.message).join('; ') });
    if (!adapter.parseStoreNumber(p.data.storeNumber)) return rejected.push({ index, reason: `invalid store number ${p.data.storeNumber}` });
    rows.push(p.data);
  });
  const written = rows.length ? await sink.writeStores(adapter.descriptor.slug, rows, opts) : 0;
  await sink.logRun({ provider: opts.provider, operation: 'feed.stores', ok: rejected.length === 0, metadata: { written, rejected: rejected.length } });
  return { written, rejected };
}
