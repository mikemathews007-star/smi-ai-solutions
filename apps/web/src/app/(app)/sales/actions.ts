'use server';

import { allowAction } from '@/lib/rate-limit';
import { decimalToMinor } from '@platform/retail';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { can, getAppContext } from '@/lib/context';
import { classifyDbError, dbErrorKey, withUser } from '@/lib/db';
import { storedRates } from '@/lib/fx';
import { rateDecision, saleSchema } from '@/lib/inventory';
import { zonedLocalToUtc } from '@/lib/time';
import { type FormState, fieldErrors, formValues } from '@/lib/validation';

class FieldError extends Error {
  constructor(readonly field: string, readonly key: string) {
    super(key);
  }
}

async function activeContext(form: FormData) {
  const ctx = await getAppContext();
  if (!ctx.active || String(form.get('businessId')) !== ctx.active.businessId) return { error: 'settings.staleBusiness' as const };
  if (!can(ctx, 'sales.write')) return { error: 'common.noPermission' as const };
  return { ctx, active: ctx.active };
}

export async function recordSale(_prev: FormState, form: FormData): Promise<FormState> {
  const s = await activeContext(form);
  if ('error' in s) return { status: 'error', message: s.error };
  const { ctx, active } = s;
  if (!(await allowAction(ctx.user, 'sale.record'))) return { status: 'error', message: 'common.rateLimited' };
  const raw = formValues(form);
  const parsed = saleSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  const d = parsed.data;
  const soldAt = zonedLocalToUtc(d.soldAt, active.timezone);
  if (!soldAt) return { status: 'error', fieldErrors: { soldAt: ['inv.errors.date'] }, values: raw };
  if (soldAt.getTime() > Date.now() + 5 * 60_000) return { status: 'error', fieldErrors: { soldAt: ['inv.errors.future'] }, values: raw };

  let saleId: string;
  try {
    saleId = await withUser(ctx.user, async (sql) => {
      const cur = await sql.one<{ minor: number }>('select minor_unit as minor from currencies where code = $1 and is_active', [d.currency]);
      if (!cur) throw new FieldError('currency', 'validation.currencyRequired');
      const item = await sql.one<{ productId: string; onHand: number }>(
        'select product_id as "productId", quantity_on_hand as "onHand" from inventory_items where id = $1 and business_id = $2',
        [d.itemId, active.businessId],
      );
      if (!item) throw new FieldError('itemId', 'salesMod.noStock');
      const qty = Number(d.quantity);
      if (qty > item.onHand) throw new FieldError('quantity', 'inv.errors.negative');
      const stored = (await storedRates(sql, soldAt))[`${d.currency}>${active.baseCurrency}`];
      const fx = rateDecision(d.currency, active.baseCurrency, d.fxRate, stored?.rate ?? null);
      if (!fx.ok) throw new FieldError('fxRate', 'inv.errors.rateRequired');
      const m = (v: string, field: string) => {
        if (!v) return 0n;
        const x = decimalToMinor(v, cur.minor);
        if (x === null) throw new FieldError(field, 'inv.errors.amount');
        return x;
      };
      const unit = m(d.unitPrice, 'unitPrice');
      const id = (await sql.one<{ id: string }>(
        `insert into sales (business_id, channel, marketplace_id, external_order_id, sold_at, currency_code, item_subtotal_minor,
           shipping_charged_minor, marketplace_fees_minor, payment_fees_minor, shipping_cost_minor, other_costs_minor,
           fx_rate_to_base, notes, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) returning id`,
        [
          active.businessId, d.channel, d.channel === 'marketplace' ? d.marketplaceId : null, d.orderId || null, soldAt, d.currency,
          (unit * BigInt(qty)).toString(), m(d.shippingCharged, 'shippingCharged').toString(), m(d.marketplaceFees, 'marketplaceFees').toString(),
          m(d.paymentFees, 'paymentFees').toString(), m(d.shippingCost, 'shippingCost').toString(), m(d.otherCosts, 'otherCosts').toString(),
          fx.rate, d.notes || null, ctx.user.id,
        ],
      ))!.id;
      await sql.exec(
        `insert into sale_lines (sale_id, business_id, product_id, inventory_item_id, quantity, unit_price_minor) values ($1, $2, $3, $4, $5, $6)`,
        [id, active.businessId, item.productId, d.itemId, qty, unit.toString()],
      );
      return id;
    });
  } catch (err) {
    if (err instanceof FieldError) return { status: 'error', fieldErrors: { [err.field]: [err.key] }, values: raw };
    const kind = classifyDbError(err);
    if (kind === 'conflict') return { status: 'error', fieldErrors: { orderId: ['validation.duplicate'] }, values: raw };
    if (kind === 'invalid') return { status: 'error', fieldErrors: { quantity: ['inv.errors.negative'] }, values: raw };
    if (kind === 'unknown') console.error('record sale failed', err);
    return { status: 'error', message: dbErrorKey(kind), values: raw };
  }
  revalidatePath('/', 'layout');
  redirect(`/sales/${saleId}?notice=sale-saved`);
}

export async function deleteSale(form: FormData): Promise<void> {
  const id = String(form.get('saleId') ?? '');
  const s = await activeContext(form);
  if (!/^[0-9a-f-]{36}$/.test(id) || 'error' in s) redirect('/sales');
  // Deleting the sale cascades to its lines; the ledger trigger puts the units back in stock.
  await withUser(s.ctx.user, (sql) => sql.exec('delete from sales where id = $1 and business_id = $2', [id, s.active.businessId]));
  revalidatePath('/', 'layout');
  redirect('/sales?notice=sale-deleted');
}
