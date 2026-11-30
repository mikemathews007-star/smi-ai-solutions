// Pure helpers for inventory, purchases, sales and reports (unit-tested).
import { z } from 'zod';

export const CONDITIONS = ['new', 'open_box', 'refurbished', 'used', 'for_parts', 'unknown'] as const;
export const MAX_LINES = 20;

const amount = (key = 'inv.errors.amount') => z.string().trim().regex(/^\d{1,10}(\.\d{1,4})?$/, key);
const optionalAmount = z.union([amount(), z.literal('')]).default('');
const localDateTime = z.string({ error: 'inv.errors.date' }).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'inv.errors.date');
export const rateField = z.union([z.string().trim().regex(/^\d{1,12}(\.\d{1,12})?$/, 'inv.errors.rate').refine((v) => Number(v) > 0, 'inv.errors.rate'), z.literal('')]).default('');

export const purchaseSchema = z.object({
  purchasedAt: localDateTime,
  country: z.string().regex(/^[A-Z]{2}$/, 'validation.countryRequired'),
  retailerId: z.union([z.uuid(), z.literal('')]).default(''),
  currency: z.string().regex(/^[A-Z]{3}$/, 'validation.currencyRequired'),
  tax: optionalAmount,
  shipping: optionalAmount,
  discount: optionalAmount,
  fxRate: rateField,
  orderRef: z.string().trim().max(100).default(''),
  notes: z.string().trim().max(1000).default(''),
});

export interface PurchaseLineInput {
  /** Position in the submitted form (blank rows are skipped, errors still point at the right row). */
  index?: number;
  productId: string;
  code: string;
  name: string;
  quantity: string;
  unitCost: string;
  condition: string;
  storage: string;
}

export interface ParsedLine {
  index: number;
  productId: string | null;
  code: string;
  name: string;
  quantity: number;
  unitCost: string;
  condition: (typeof CONDITIONS)[number];
  storage: string;
}

const LINE_FIELDS = ['productId', 'code', 'name', 'quantity', 'unitCost', 'condition', 'storage'] as const;

/** Reads parallel `line.*` arrays from a form submission. Blank rows are ignored. */
export function readLines(get: (key: string) => string[]): PurchaseLineInput[] {
  const cols = Object.fromEntries(LINE_FIELDS.map((f) => [f, get(`line.${f}`)])) as Record<(typeof LINE_FIELDS)[number], string[]>;
  const n = Math.max(...LINE_FIELDS.map((f) => cols[f].length), 0);
  const out: PurchaseLineInput[] = [];
  for (let i = 0; i < Math.min(n, MAX_LINES); i++) {
    const row = Object.fromEntries(LINE_FIELDS.map((f) => [f, (cols[f][i] ?? '').trim()])) as unknown as PurchaseLineInput;
    if (!row.productId && !row.code && !row.name && !row.unitCost && (!row.quantity || row.quantity === '1')) continue;
    out.push({ ...row, index: i });
  }
  return out;
}

/** Validates lines; errors are keyed `line.<index>.<field>` (index into the submitted rows). */
export function parseLines(rows: PurchaseLineInput[]): { lines: ParsedLine[]; errors: Record<string, string[]> } {
  const errors: Record<string, string[]> = {};
  const lines: ParsedLine[] = [];
  if (!rows.length) errors['line.0.unitCost'] = ['inv.errors.lines'];
  rows.forEach((r, pos) => {
    const i = r.index ?? pos;
    const err = (f: string, key: string) => (errors[`line.${i}.${f}`] = [key]);
    const qty = /^\d{1,6}$/.test(r.quantity) ? Number(r.quantity) : NaN;
    if (!(qty >= 1 && qty <= 100000)) err('quantity', 'inv.errors.quantity');
    if (!/^\d{1,10}(\.\d{1,4})?$/.test(r.unitCost)) err('unitCost', 'inv.errors.amount');
    if (r.productId && !/^[0-9a-f-]{36}$/.test(r.productId)) err('name', 'inv.errors.name');
    if (!r.productId && !r.code && !r.name) err('name', 'inv.errors.name');
    if (r.name.length > 500) err('name', 'inv.errors.name');
    if (r.storage.length > 100) err('storage', 'inv.errors.name');
    const condition = (CONDITIONS as readonly string[]).includes(r.condition) ? (r.condition as ParsedLine['condition']) : 'new';
    lines.push({ index: i, productId: r.productId || null, code: r.code, name: r.name, quantity: qty, unitCost: r.unitCost, condition, storage: r.storage });
  });
  return { lines, errors };
}

/**
 * An exchange rate is needed whenever the currency differs from the reporting
 * currency. A typed rate always wins (it is what the business actually paid);
 * otherwise a stored rate is used; with neither, the form asks for one.
 */
export function rateDecision(currency: string, base: string, typed: string, stored: string | null): { ok: true; rate: string | null } | { ok: false } {
  if (currency === base) return { ok: true, rate: null };
  if (typed) return { ok: true, rate: typed };
  if (stored) return { ok: true, rate: null }; // the database trigger looks the stored rate up itself
  return { ok: false };
}

export const saleSchema = z
  .object({
    itemId: z.uuid({ error: 'salesMod.noStock' }),
    quantity: z.string().trim().regex(/^\d{1,6}$/, 'inv.errors.quantity').refine((v) => Number(v) >= 1, 'inv.errors.quantity'),
    channel: z.enum(['marketplace', 'local', 'wholesale', 'other']),
    marketplaceId: z.union([z.string().regex(/^[A-Z0-9_]{3,20}$/), z.literal('')]).default(''),
    soldAt: localDateTime,
    currency: z.string().regex(/^[A-Z]{3}$/, 'validation.currencyRequired'),
    unitPrice: amount('inv.errors.price'),
    shippingCharged: optionalAmount,
    marketplaceFees: optionalAmount,
    paymentFees: optionalAmount,
    shippingCost: optionalAmount,
    otherCosts: optionalAmount,
    fxRate: rateField,
    orderId: z.string().trim().max(100).default(''),
    notes: z.string().trim().max(1000).default(''),
  })
  .refine((v) => v.channel !== 'marketplace' || v.marketplaceId, { path: ['marketplaceId'], message: 'validation.marketplaceChoose' });

export const PERIODS = ['30', '90', '365', 'all'] as const;
export type Period = (typeof PERIODS)[number];

export function parsePeriod(v: string | undefined): Period {
  return (PERIODS as readonly string[]).includes(v ?? '') ? (v as Period) : '90';
}

export function periodStart(p: Period, now: Date): Date | null {
  return p === 'all' ? null : new Date(now.getTime() - Number(p) * 86_400_000);
}

export type AgeBucket = 'a' | 'b' | 'c' | 'd';
export function ageBucket(days: number): AgeBucket {
  return days <= 30 ? 'a' : days <= 90 ? 'b' : days <= 180 ? 'c' : 'd';
}

/** Return on investment in basis points (profit ÷ cost), half away from zero; null without cost. */
export function roiBps(profit: bigint, cost: bigint): number | null {
  if (cost <= 0n) return null;
  const n = profit * 10000n;
  const q = n / cost;
  const r = n % cost;
  const up = (r < 0n ? -r : r) * 2n >= cost ? (n < 0n ? -1n : 1n) : 0n;
  return Number(q + up);
}
