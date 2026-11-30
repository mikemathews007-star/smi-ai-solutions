'use server';

import { decimalToMinor, recognizeGtin } from '@platform/retail';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { can, getAppContext } from '@/lib/context';
import { type Sql, classifyDbError, withUser } from '@/lib/db';
import { storedRates } from '@/lib/fx';
import { CONDITIONS, parseLines, purchaseSchema, rateDecision, readLines } from '@/lib/inventory';
import { supportedMarkets } from '@/lib/retail';
import { resolveCode } from '@/lib/sourcing';
import { zonedLocalToUtc } from '@/lib/time';
import { type FormState, fieldErrors, formValues } from '@/lib/validation';

const UUID = /^[0-9a-f-]{36}$/;

class FieldError extends Error {
  constructor(readonly field: string, readonly key: string) {
    super(key);
  }
}

async function activeContext(form: FormData, permissions: string[]) {
  const ctx = await getAppContext();
  if (!ctx.active || String(form.get('businessId')) !== ctx.active.businessId) return { error: 'settings.staleBusiness' as const };
  if (!permissions.every((p) => can(ctx, p))) return { error: 'common.noPermission' as const };
  return { ctx, active: ctx.active };
}

/** Finds or creates the product for a purchase line. Items without a code become private products. */
async function resolveProduct(
  sql: Sql,
  line: { productId: string | null; code: string; name: string },
  where: { businessId: string; retailerId: string; country: string },
  index: number,
): Promise<string> {
  if (line.productId) {
    const p = await sql.one('select 1 from products where id = $1', [line.productId]);
    if (!p) throw new FieldError(`line.${index}.name`, 'inv.errors.name');
    return line.productId;
  }
  if (!line.code) {
    return (await sql.one<{ id: string }>('select public.register_private_product($1, $2) as id', [where.businessId, line.name]))!.id;
  }
  const market = where.retailerId ? (await supportedMarkets(sql)).find((mk) => mk.retailerId === where.retailerId && mk.country === where.country) : undefined;
  let match: { type: string; value: string; scheme?: string | null; gtin14?: string | null } | null = null;
  if (market) {
    const r = resolveCode(market.adapter, market.country, line.code, 'auto');
    if (r.ok) match = r.match;
  } else {
    match = recognizeGtin(line.code)[0] ?? null;
  }
  if (!match) throw new FieldError(`line.${index}.code`, 'inv.errors.code');
  const existing =
    match.type === 'RETAILER_SKU'
      ? await sql.one<{ id: string }>(
          `select product_id as id from product_identifiers where id_type = 'RETAILER_SKU' and retailer_id = $1
             and country_code = $2 and coalesce(scheme, '') = $3 and upper(value) = upper($4)`,
          [market!.retailerId, market!.country, match.scheme ?? '', match.value],
        )
      : await sql.one<{ id: string }>('select product_id as id from product_identifiers where gtin14 = $1 and not is_restricted_circulation', [match.gtin14]);
  if (existing) return existing.id;
  if (!line.name) throw new FieldError(`line.${index}.name`, 'inv.errors.name');
  return (await sql.one<{ id: string }>(
    `select register_product($1::identifier_type, $2, $3, null, $4, $5, 'manual', $6) as id`,
    [match.type, match.value, line.name, market?.retailerId ?? null, market?.country ?? null, match.scheme ?? null],
  ))!.id;
}

export async function recordPurchase(_prev: FormState, form: FormData): Promise<FormState> {
  const s = await activeContext(form, ['purchases.write', 'inventory.write']);
  if ('error' in s) return { status: 'error', message: s.error };
  const { ctx, active } = s;
  const raw = formValues(form, ['line.productId', 'line.code', 'line.name', 'line.quantity', 'line.unitCost', 'line.condition', 'line.storage']);
  const parsed = purchaseSchema.safeParse(raw);
  const rows = readLines((k) => form.getAll(k).map(String));
  const { lines, errors: lineErrors } = parseLines(rows);
  if (!parsed.success || Object.keys(lineErrors).length) {
    return { status: 'error', fieldErrors: { ...(parsed.success ? {} : fieldErrors(parsed.error)), ...lineErrors }, values: raw };
  }
  const d = parsed.data;
  const purchasedAt = zonedLocalToUtc(d.purchasedAt, active.timezone);
  if (!purchasedAt) return { status: 'error', fieldErrors: { purchasedAt: ['inv.errors.date'] }, values: raw };
  if (purchasedAt.getTime() > Date.now() + 5 * 60_000) return { status: 'error', fieldErrors: { purchasedAt: ['inv.errors.future'] }, values: raw };

  let purchaseId: string;
  try {
    purchaseId = await withUser(ctx.user, async (sql) => {
      const cur = await sql.one<{ minor: number }>('select minor_unit as minor from currencies where code = $1 and is_active', [d.currency]);
      if (!cur) throw new FieldError('currency', 'validation.currencyRequired');
      const stored = (await storedRates(sql, purchasedAt))[`${d.currency}>${active.baseCurrency}`];
      const fx = rateDecision(d.currency, active.baseCurrency, d.fxRate, stored?.rate ?? null);
      if (!fx.ok) throw new FieldError('fxRate', 'inv.errors.rateRequired');
      const m = (v: string, field: string) => {
        if (!v) return 0n;
        const x = decimalToMinor(v, cur.minor);
        if (x === null) throw new FieldError(field, 'inv.errors.amount');
        return x;
      };
      const units = lines.map((l) => m(l.unitCost, `line.${l.index}.unitCost`));
      const subtotal = lines.reduce((a, l, i) => a + units[i]! * BigInt(l.quantity), 0n);
      const tax = m(d.tax, 'tax');
      const shipping = m(d.shipping, 'shipping');
      const discount = m(d.discount, 'discount');
      if (subtotal + tax + shipping - discount < 0n) throw new FieldError('discount', 'inv.errors.amount');

      const productIds: string[] = [];
      for (const [i, l] of lines.entries()) {
        productIds.push(await resolveProduct(sql, l, { businessId: active.businessId, retailerId: d.retailerId, country: d.country }, l.index));
      }
      const id = (await sql.one<{ id: string }>(
        `insert into purchases (business_id, retailer_id, country_code, purchased_at, currency_code, subtotal_minor, tax_minor,
           shipping_minor, discount_minor, fx_rate_to_base, order_ref, notes, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
        [
          active.businessId, d.retailerId || null, d.country, purchasedAt, d.currency, subtotal.toString(), tax.toString(),
          shipping.toString(), discount.toString(), fx.rate, d.orderRef || null, d.notes || null, ctx.user.id,
        ],
      ))!.id;
      const locations: Record<string, string> = {};
      for (const [i, l] of lines.entries()) {
        const lineId = (await sql.one<{ id: string }>(
          `insert into purchase_lines (purchase_id, business_id, product_id, quantity, unit_cost_minor, condition)
           values ($1, $2, $3, $4, $5, $6) returning id`,
          [id, active.businessId, productIds[i], l.quantity, units[i]!.toString(), l.condition],
        ))!.id;
        if (l.storage) locations[lineId] = l.storage;
      }
      await sql.query('select public.receive_purchase($1, $2::jsonb)', [id, JSON.stringify(locations)]);
      return id;
    });
  } catch (err) {
    if (err instanceof FieldError) return { status: 'error', fieldErrors: { [err.field]: [err.key] }, values: raw };
    const kind = classifyDbError(err);
    if (kind === 'unknown') console.error('record purchase failed', err);
    return { status: 'error', message: kind === 'permission' ? 'common.noPermission' : 'common.unknownError', values: raw };
  }
  revalidatePath('/', 'layout');
  redirect(`/inventory/purchases/${purchaseId}?notice=purchase-recorded`);
}

// ---------------------------------------------------------------------------
// Lots
// ---------------------------------------------------------------------------
const lotSchema = z.object({
  itemId: z.string().regex(UUID),
  storage: z.string().trim().max(100).default(''),
  condition: z.enum(CONDITIONS),
  ownSku: z.string().trim().max(60).default(''),
});

export async function saveLot(_prev: FormState, form: FormData): Promise<FormState> {
  const s = await activeContext(form, ['inventory.write']);
  if ('error' in s) return { status: 'error', message: s.error };
  const raw = formValues(form);
  const parsed = lotSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  const d = parsed.data;
  try {
    await withUser(s.ctx.user, (sql) =>
      sql.exec('update inventory_items set storage_location = $1, condition = $2, own_sku = $3 where id = $4 and business_id = $5', [
        d.storage || null, d.condition, d.ownSku || null, d.itemId, s.active.businessId,
      ]),
    );
  } catch (err) {
    const kind = classifyDbError(err);
    if (kind === 'conflict') return { status: 'error', fieldErrors: { ownSku: ['validation.duplicate'] }, values: raw };
    if (kind === 'unknown') console.error('save lot failed', err);
    return { status: 'error', message: kind === 'permission' ? 'common.noPermission' : 'common.unknownError', values: raw };
  }
  revalidatePath('/inventory', 'layout');
  return { status: 'success', message: 'inv.detailsSaved', values: raw };
}

const adjustSchema = z.object({
  itemId: z.string().regex(UUID),
  delta: z.string().trim().regex(/^[-−+]?\d{1,6}$/, 'inv.errors.adjust'),
  reason: z.enum(['adjusted', 'written_off', 'returned']),
  note: z.string().trim().max(500).default(''),
});

export async function adjustStock(_prev: FormState, form: FormData): Promise<FormState> {
  const s = await activeContext(form, ['inventory.write']);
  if ('error' in s) return { status: 'error', message: s.error };
  const raw = formValues(form);
  const parsed = adjustSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  const d = parsed.data;
  const delta = Number(d.delta.replace('−', '-'));
  if (!delta) return { status: 'error', fieldErrors: { delta: ['inv.errors.adjust'] }, values: raw };
  if (d.reason === 'written_off' && delta > 0) return { status: 'error', fieldErrors: { delta: ['inv.errors.adjust'] }, values: raw };
  if (d.reason === 'returned' && delta < 0) return { status: 'error', fieldErrors: { delta: ['inv.errors.adjust'] }, values: raw };
  try {
    await withUser(s.ctx.user, (sql) =>
      sql.exec(
        `insert into inventory_movements (business_id, inventory_item_id, quantity_delta, reason, note, created_by) values ($1, $2, $3, $4, $5, $6)`,
        [s.active.businessId, d.itemId, delta, d.reason, d.note || null, s.ctx.user.id],
      ),
    );
  } catch (err) {
    const kind = classifyDbError(err);
    if (kind === 'invalid') return { status: 'error', fieldErrors: { delta: ['inv.errors.negative'] }, values: raw };
    if (kind === 'unknown') console.error('adjust stock failed', err);
    return { status: 'error', message: kind === 'permission' ? 'common.noPermission' : 'common.unknownError', values: raw };
  }
  revalidatePath('/', 'layout');
  return { status: 'success', message: 'inv.adjusted' };
}

const listingSchema = z.object({
  itemId: z.string().regex(UUID),
  listingId: z.union([z.string().regex(UUID), z.literal('')]).default(''),
  marketplaceId: z.string().regex(/^[A-Z0-9_]{3,20}$/, 'validation.marketplaceChoose'),
  price: z.string().trim().regex(/^\d{1,10}(\.\d{1,4})?$/, 'inv.errors.price'),
  quantity: z.string().trim().regex(/^\d{1,6}$/, 'inv.errors.quantity'),
  status: z.enum(['draft', 'active', 'ended', 'sold_out']),
});

export async function saveListing(_prev: FormState, form: FormData): Promise<FormState> {
  const s = await activeContext(form, ['inventory.write']);
  if ('error' in s) return { status: 'error', message: s.error };
  const raw = formValues(form);
  const parsed = listingSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  const d = parsed.data;
  try {
    await withUser(s.ctx.user, async (sql) => {
      const mk = await sql.one<{ currency: string; minor: number }>(
        'select m.currency_code as currency, c.minor_unit as minor from marketplaces m join currencies c on c.code = m.currency_code where m.id = $1',
        [d.marketplaceId],
      );
      if (!mk) throw new FieldError('marketplaceId', 'validation.marketplaceChoose');
      const price = decimalToMinor(d.price, mk.minor);
      if (price === null) throw new FieldError('price', 'inv.errors.price');
      const args = [s.active.businessId, d.itemId, d.marketplaceId, mk.currency, price.toString(), Number(d.quantity), d.status];
      if (d.listingId) {
        await sql.exec(
          `update business_listings set marketplace_id = $3, currency_code = $4, list_price_minor = $5, quantity_listed = $6, status = $7::own_listing_status,
             listed_at = case when $7::text = 'active' then coalesce(listed_at, now()) else listed_at end,
             ended_at = case when $7::text in ('ended', 'sold_out') then coalesce(ended_at, now()) else null end
           where id = $8 and business_id = $1 and inventory_item_id = $2`,
          [...args, d.listingId],
        );
      } else {
        await sql.exec(
          `insert into business_listings (business_id, inventory_item_id, marketplace_id, currency_code, list_price_minor, quantity_listed, status, listed_at)
           values ($1, $2, $3, $4, $5, $6, $7::own_listing_status, case when $7::text = 'active' then now() end)`,
          args,
        );
      }
    });
  } catch (err) {
    if (err instanceof FieldError) return { status: 'error', fieldErrors: { [err.field]: [err.key] }, values: raw };
    const kind = classifyDbError(err);
    if (kind === 'unknown') console.error('save listing failed', err);
    return { status: 'error', message: kind === 'permission' ? 'common.noPermission' : 'common.unknownError', values: raw };
  }
  revalidatePath('/', 'layout');
  return { status: 'success', message: 'inv.listingSaved', values: raw };
}

export async function setArchived(form: FormData): Promise<void> {
  const id = String(form.get('itemId') ?? '');
  const archived = form.get('archived') === '1';
  const s = await activeContext(form, ['inventory.write']);
  if (!UUID.test(id)) redirect('/inventory');
  if (!('error' in s)) {
    await withUser(s.ctx.user, (sql) =>
      sql.exec('update inventory_items set is_archived = $1 where id = $2 and business_id = $3', [archived, id, s.active.businessId]),
    );
  }
  revalidatePath('/', 'layout');
  redirect(`/inventory/${id}?notice=${archived ? 'lot-archived' : 'lot-restored'}`);
}
