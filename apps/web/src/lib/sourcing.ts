// Pure helpers for the sourcing screens (unit-tested).
import { type IdentifierMatch, type RetailerAdapter, recognizeGtin } from '@platform/retail';
import { z } from 'zod';

export type CodeResolution = { ok: true; match: IdentifierMatch } | { ok: false; error: string };

/**
 * Turns what the user typed/pasted into exactly one identifier.
 * codeType: 'auto' | 'GTIN' | a retailer scheme (e.g. 'hd_internet_number').
 */
export function resolveCode(adapter: RetailerAdapter, country: string, code: string, codeType: string): CodeResolution {
  const text = code.trim();
  if (codeType === 'auto') {
    const matches = adapter.identify(text, country);
    if (matches.length === 0) return { ok: false, error: 'sourcing.errors.codeUnrecognised' };
    const certain = matches.filter((m) => m.confidence === 'certain');
    if (certain.length === 1) return { ok: true, match: certain[0]! };
    if (matches.length === 1) return { ok: true, match: matches[0]! };
    return { ok: false, error: 'sourcing.errors.codeAmbiguous' };
  }
  if (codeType === 'GTIN') {
    const g = recognizeGtin(text);
    return g.length >= 1 ? { ok: true, match: g[0]! } : { ok: false, error: 'sourcing.errors.codeInvalid' };
  }
  const scheme = adapter.descriptor.identifierSchemes.find((s) => s.scheme === codeType);
  if (!scheme) return { ok: false, error: 'sourcing.errors.codeInvalid' };
  // A product link for this scheme is still read structurally.
  const fromLink = adapter.identify(text, country).find((m) => m.scheme === scheme.scheme && m.via === 'url');
  if (fromLink) return { ok: true, match: fromLink };
  const value = text.replace(/[\s-]/g, '');
  // The user chose the type explicitly; observed formats are not official, so
  // accept any plausible value rather than refusing a real number.
  return /^[A-Za-z0-9]{1,64}$/.test(value)
    ? { ok: true, match: { type: 'RETAILER_SKU', scheme: scheme.scheme, value, confidence: 'likely', via: 'format' } }
    : { ok: false, error: 'sourcing.errors.codeInvalid' };
}

const decimal = /^\d{1,13}(\.\d{1,4})?$/;

export const recordPriceSchema = z.object({
  market: z.string().regex(/^[a-z0-9-]+:[A-Z]{2}$/),
  code: z.string({ error: 'sourcing.errors.codeUnrecognised' }).trim().min(1, 'sourcing.errors.codeUnrecognised').max(500),
  codeType: z.string().regex(/^[A-Za-z_]+$/).default('auto'),
  title: z.string().trim().max(500).default(''),
  brand: z.string().trim().max(200).default(''),
  extraUpc: z.string().trim().max(20).default(''),
  storeId: z.union([z.uuid(), z.literal('')]).default(''),
  price: z.string({ error: 'sourcing.errors.priceInvalid' }).trim().regex(decimal, 'sourcing.errors.priceInvalid'),
  regularPrice: z.union([z.string().trim().regex(decimal, 'sourcing.errors.priceInvalid'), z.literal('')]).default(''),
  priceType: z.enum(['regular', 'sale', 'clearance', 'unknown']).default('unknown'),
  shelfStock: z.enum(['not_checked', 'in_stock', 'limited', 'out_of_stock']).default('not_checked'),
  quantitySeen: z.string().trim().regex(/^\d{0,6}$/, 'sourcing.errors.quantityInvalid').default(''),
  observedAt: z.string({ error: 'sourcing.errors.observedInvalid' }).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'sourcing.errors.observedInvalid'),
  notes: z.string().trim().max(2000).default(''),
});

export const addStoreSchema = z.object({
  market: z.string().regex(/^[a-z0-9-]+:[A-Z]{2}$/),
  storeNumber: z.string().trim().min(1, 'sourcing.storeErrors.numberInvalid').max(300),
  storeName: z.string().trim().min(1, 'sourcing.storeErrors.nameRequired').max(200),
  addressLine1: z.string().trim().min(1, 'sourcing.storeErrors.addressRequired').max(200),
  city: z.string().trim().min(1, 'sourcing.storeErrors.addressRequired').max(100),
  region: z.string().trim().max(100).default(''),
  postalCode: z.string().trim().max(20).default(''),
  storeTimezone: z.string().regex(/^[A-Za-z_]+(\/[A-Za-z0-9_+\-]+)*$/, 'validation.timezoneRequired'),
});
