// Normalized licensed-feed record. Provider-specific feeds (e.g. an affiliate
// product feed) are mapped into this shape by a small mapper written against
// that provider's published specification — never guessed.
import { z } from 'zod';

const decimal = z.string().regex(/^\d{1,15}(\.\d+)?$/, 'must be a decimal string like "19.98"');

export const feedRecordSchema = z
  .object({
    recordId: z.string().min(1).max(200),
    retailerSku: z.object({ scheme: z.string().regex(/^[a-z_]+$/), value: z.string().min(1).max(64) }).optional(),
    gtin: z.string().regex(/^\d{8,14}$/).optional(),
    mpn: z.string().min(1).max(64).optional(),
    title: z.string().min(1).max(500).optional(),
    brand: z.string().min(1).max(200).optional(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    price: decimal,
    regularPrice: decimal.optional(),
    priceType: z.enum(['regular', 'sale', 'clearance', 'member', 'unknown']).default('unknown'),
    /** Retailer store number; omit for online / national prices. */
    storeNumber: z.string().min(1).max(20).nullish(),
    availability: z
      .object({
        status: z.enum(['in_stock', 'limited', 'out_of_stock', 'unknown']),
        quantity: z.number().int().min(0).nullish(),
      })
      .optional(),
    /** When the price/stock was true at the retailer (ISO 8601 with offset). */
    observedAt: z.iso.datetime({ offset: true }),
  })
  .refine((r) => r.retailerSku || r.gtin, { message: 'a retailer SKU or GTIN is required' });

export type FeedRecord = z.infer<typeof feedRecordSchema>;

export const storeRecordSchema = z.object({
  storeNumber: z.string().min(1).max(20),
  name: z.string().min(1).max(200),
  timezone: z.string().min(1),
  address: z.object({
    line1: z.string().min(1),
    locality: z.string().min(1),
    region: z.string().optional(),
    postalCode: z.string().optional(),
  }),
});
export type StoreRecord = z.infer<typeof storeRecordSchema>;
