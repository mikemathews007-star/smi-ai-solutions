'use server';

import { allowAction } from '@/lib/rate-limit';
import { decimalToMinor } from '@platform/retail';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { can, getAppContext } from '@/lib/context';
import { classifyDbError, dbErrorKey, withUser } from '@/lib/db';
import { type FormState, fieldErrors, formValues } from '@/lib/validation';

const UUID = /^[0-9a-f-]{36}$/;

async function activeContext(form: FormData, permission: string) {
  const ctx = await getAppContext();
  if (!ctx.active || String(form.get('businessId')) !== ctx.active.businessId) return { error: 'settings.staleBusiness' as const };
  if (!can(ctx, permission)) return { error: 'common.noPermission' as const };
  return { ctx, active: ctx.active };
}

const listSchema = z.object({ name: z.string().trim().min(1, 'intel.errors.watchlistName').max(100, 'validation.nameTooLong') });

export async function createWatchlist(_prev: FormState, form: FormData): Promise<FormState> {
  const s = await activeContext(form, 'watchlists.write');
  if ('error' in s) return { status: 'error', message: s.error };
  if (!(await allowAction(s.ctx.user, 'watch.add'))) return { status: 'error', message: 'common.rateLimited' };
  const raw = formValues(form);
  const parsed = listSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  try {
    await withUser(s.ctx.user, (sql) =>
      sql.exec('insert into watchlists (business_id, name, created_by) values ($1, $2, $3)', [s.active.businessId, parsed.data.name, s.ctx.user.id]),
    );
  } catch (err) {
    const kind = classifyDbError(err);
    if (kind === 'unknown') console.error('create watchlist failed', err);
    return { status: 'error', message: dbErrorKey(kind), values: raw };
  }
  revalidatePath('/watchlists');
  return { status: 'success', message: 'watch.created' };
}

const watchSchema = z.object({
  productId: z.string().regex(UUID),
  watchlistId: z.string({ error: 'watch.needList' }).regex(UUID, 'watch.needList'),
  targetCurrency: z.string().regex(/^[A-Z]{3}$/, 'validation.currencyRequired'),
  target: z.union([z.string().trim().regex(/^\d{1,9}(\.\d{1,4})?$/, 'intel.errors.target'), z.literal('')]).default(''),
  includeCommunity: z.string().optional(),
});

export async function addWatch(_prev: FormState, form: FormData): Promise<FormState> {
  const s = await activeContext(form, 'watchlists.write');
  if ('error' in s) return { status: 'error', message: s.error };
  if (!(await allowAction(s.ctx.user, 'watch.add'))) return { status: 'error', message: 'common.rateLimited' };
  const raw = formValues(form);
  const parsed = watchSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  const d = parsed.data;
  try {
    await withUser(s.ctx.user, async (sql) => {
      const cur = await sql.one<{ minor: number }>('select minor_unit as minor from currencies where code = $1', [d.targetCurrency]);
      if (!cur) throw Object.assign(new Error('currency'), { code: '22023' });
      const target = d.target ? decimalToMinor(d.target, cur.minor) : null;
      await sql.exec(
        `insert into watchlist_items (watchlist_id, business_id, product_id, target_currency, target_buy_price_minor, include_community, created_by)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [d.watchlistId, s.active.businessId, d.productId, target === null ? null : d.targetCurrency, target?.toString() ?? null, d.includeCommunity === 'on', s.ctx.user.id],
      );
    });
  } catch (err) {
    const kind = classifyDbError(err);
    if (kind === 'conflict') return { status: 'error', message: 'watch.duplicate', values: raw };
    if (kind === 'invalid') return { status: 'error', fieldErrors: { target: ['intel.errors.target'] }, values: raw };
    if (kind === 'unknown') console.error('add watch failed', err);
    return { status: 'error', message: dbErrorKey(kind), values: raw };
  }
  revalidatePath('/watchlists');
  return { status: 'success', message: 'watch.added' };
}

export async function removeWatch(form: FormData): Promise<void> {
  const id = String(form.get('itemId') ?? '');
  const s = await activeContext(form, 'watchlists.write');
  if (!('error' in s) && UUID.test(id)) {
    await withUser(s.ctx.user, (sql) => sql.exec('delete from watchlist_items where id = $1 and business_id = $2', [id, s.active.businessId]));
  }
  revalidatePath('/watchlists');
  redirect('/watchlists?notice=watch-removed');
}

export async function deleteWatchlist(form: FormData): Promise<void> {
  const id = String(form.get('watchlistId') ?? '');
  const s = await activeContext(form, 'watchlists.write');
  if (!('error' in s) && UUID.test(id)) {
    await withUser(s.ctx.user, (sql) => sql.exec('delete from watchlists where id = $1 and business_id = $2', [id, s.active.businessId]));
  }
  revalidatePath('/watchlists');
  redirect('/watchlists?notice=watchlist-deleted');
}
