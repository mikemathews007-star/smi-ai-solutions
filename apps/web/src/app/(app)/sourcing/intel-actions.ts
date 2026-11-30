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

const amount = z.string().trim().regex(/^\d{1,9}(\.\d{1,4})?$/, 'intel.errors.amount');
const optionalAmount = z.union([amount, z.literal('')]).default('');

// ---------------------------------------------------------------------------
// Sourcing assumptions
// ---------------------------------------------------------------------------
const assumptionsSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/, 'validation.currencyRequired'),
  shipping: amount,
  packaging: amount,
  tax: z.string().trim().regex(/^\d{1,2}(\.\d{1,2})?$/, 'intel.errors.percent').refine((v) => Number(v) <= 50, 'intel.errors.percent'),
  maxAge: z.string().trim().regex(/^\d{1,2}$/, 'intel.errors.days').refine((v) => Number(v) >= 1 && Number(v) <= 30, 'intel.errors.days'),
});

export async function saveAssumptions(_prev: FormState, form: FormData): Promise<FormState> {
  const s = await activeContext(form, 'business.update');
  if ('error' in s) return { status: 'error', message: s.error };
  const raw = formValues(form);
  const parsed = assumptionsSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  const d = parsed.data;
  try {
    await withUser(s.ctx.user, async (sql) => {
      const cur = await sql.one<{ minor: number }>('select minor_unit as minor from currencies where code = $1 and is_active', [d.currency]);
      if (!cur) throw Object.assign(new Error('currency'), { code: '22023' });
      const shipping = decimalToMinor(d.shipping, cur.minor);
      const packaging = decimalToMinor(d.packaging, cur.minor);
      if (shipping === null || packaging === null) throw Object.assign(new Error('amount'), { code: '22023' });
      await sql.exec(
        `insert into business_sourcing_defaults (business_id, currency_code, sales_tax_bps, shipping_cost_minor, packaging_minor, max_age_days, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (business_id) do update set currency_code = excluded.currency_code, sales_tax_bps = excluded.sales_tax_bps,
           shipping_cost_minor = excluded.shipping_cost_minor, packaging_minor = excluded.packaging_minor,
           max_age_days = excluded.max_age_days, updated_by = excluded.updated_by`,
        [s.active.businessId, d.currency, Number(decimalToMinor(d.tax, 2)), shipping.toString(), packaging.toString(), Number(d.maxAge), s.ctx.user.id],
      );
    });
  } catch (err) {
    const kind = classifyDbError(err);
    if (kind === 'invalid') return { status: 'error', fieldErrors: { shipping: ['intel.errors.amount'] }, values: raw };
    if (kind === 'unknown') console.error('save assumptions failed', err);
    return { status: 'error', message: dbErrorKey(kind), values: raw };
  }
  revalidatePath('/', 'layout');
  return { status: 'success', message: 'intel.assumptionsSaved', values: raw };
}

// ---------------------------------------------------------------------------
// Discoveries
// ---------------------------------------------------------------------------
const discoverySchema = z.object({
  observationId: z.string().regex(UUID, 'intel.errors.observation'),
  visibility: z.enum(['business', 'community'], { error: 'intel.errors.observation' }),
  marketplaceId: z.union([z.string().regex(/^[A-Z0-9_]{3,20}$/), z.literal('')]).default(''),
  estimate: optionalAmount,
  category: z.union([z.string().regex(/^[a-z_]{1,40}$/), z.literal('')]).default(''),
  notes: z.string().trim().max(1000).default(''),
});

export async function submitDiscovery(_prev: FormState, form: FormData): Promise<FormState> {
  const s = await activeContext(form, 'sourcing.write');
  if ('error' in s) return { status: 'error', message: s.error };
  if (!(await allowAction(s.ctx.user, 'discovery.submit'))) return { status: 'error', message: 'common.rateLimited' };
  const raw = formValues(form);
  const parsed = discoverySchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  const d = parsed.data;
  let id: string | null = null;
  try {
    id = await withUser(s.ctx.user, async (sql) => {
      let estCurrency: string | null = null;
      let estMinor: string | null = null;
      if (d.estimate && d.marketplaceId) {
        const mk = await sql.one<{ currency: string; minor: number }>(
          'select m.currency_code as currency, c.minor_unit as minor from marketplaces m join currencies c on c.code = m.currency_code where m.id = $1',
          [d.marketplaceId],
        );
        if (mk) {
          estCurrency = mk.currency;
          estMinor = decimalToMinor(d.estimate, mk.minor)?.toString() ?? null;
          if (estMinor === null) estCurrency = null;
        }
      }
      const row = await sql.one<{ id: string; productId: string }>(
        `insert into discoveries (business_id, submitted_by, price_observation_id, visibility, target_marketplace_id,
           estimate_currency, estimate_price_minor, category_slug, notes)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id, product_id as "productId"`,
        [s.active.businessId, s.ctx.user.id, d.observationId, d.visibility, d.marketplaceId || null, estCurrency, estMinor, d.category || null, d.notes || null],
      );
      // The submitter's category choice also fills the shared catalogue if it is still empty.
      if (row && d.category) await sql.query('select public.set_product_category($1, $2)', [row.productId, d.category]);
      return row?.id ?? null;
    });
  } catch (err) {
    const kind = classifyDbError(err);
    if (kind === 'conflict') return { status: 'error', message: 'intel.errors.alreadyShared', values: raw };
    if (kind === 'invalid') return { status: 'error', message: 'intel.errors.observation', values: raw };
    if (kind === 'unknown') console.error('submit discovery failed', err);
    return { status: 'error', message: dbErrorKey(kind), values: raw };
  }
  if (!id) return { status: 'error', message: 'common.unknownError', values: raw };
  revalidatePath('/sourcing', 'layout');
  redirect(`/sourcing/discoveries/${id}?notice=discovery-submitted`);
}

export async function reportDiscovery(form: FormData): Promise<void> {
  const id = String(form.get('discoveryId') ?? '');
  if (!UUID.test(id)) redirect('/sourcing/opportunities');
  const back = (notice: string) => redirect(`/sourcing/discoveries/${id}?notice=${notice}`);
  const kind = String(form.get('kind') ?? '');
  if (!['confirm', 'dispute', 'sold_out'].includes(kind)) back('report-failed');
  const s = await activeContext(form, 'sourcing.write');
  if ('error' in s) back('report-failed');
  const { ctx, active } = s as Exclude<typeof s, { error: string }>;
  if (!(await allowAction(ctx.user, 'discovery.report'))) back('rate-limited');
  const obs = String(form.get('observationId') ?? '');
  let result = 'reported';
  try {
    await withUser(ctx.user, (sql) =>
      sql.exec(
        `insert into discovery_reports (discovery_id, business_id, user_id, kind, price_observation_id) values ($1, $2, $3, $4, $5)`,
        [id, active.businessId, ctx.user.id, kind, kind === 'confirm' && UUID.test(obs) ? obs : null],
      ),
    );
  } catch (err) {
    const k = classifyDbError(err);
    if (k === 'unknown') console.error('report discovery failed', err);
    result = k === 'conflict' ? 'report-duplicate' : 'report-failed';
  }
  revalidatePath('/sourcing', 'layout');
  back(result === 'reported' ? 'discovery-reported' : result);
}

export async function withdrawDiscovery(form: FormData): Promise<void> {
  const id = String(form.get('discoveryId') ?? '');
  if (!UUID.test(id)) redirect('/sourcing/opportunities');
  const s = await activeContext(form, 'sourcing.write');
  if ('error' in s) redirect(`/sourcing/discoveries/${id}?notice=report-failed`);
  await withUser(s.ctx.user, (sql) =>
    sql.exec("update discoveries set status = 'withdrawn' where id = $1 and app.discovery_is_mine(id)", [id]),
  );
  revalidatePath('/sourcing', 'layout');
  redirect(`/sourcing/discoveries/${id}?notice=discovery-withdrawn`);
}

export async function setCategory(form: FormData): Promise<void> {
  const productId = String(form.get('productId') ?? '');
  const slug = String(form.get('category') ?? '');
  if (!UUID.test(productId)) redirect('/sourcing');
  const s = await activeContext(form, 'sourcing.write');
  if ('error' in s || !/^[a-z_]{1,40}$/.test(slug)) redirect(`/sourcing/products/${productId}`);
  await withUser(s.ctx.user, (sql) => sql.query('select public.set_product_category($1, $2)', [productId, slug]));
  revalidatePath(`/sourcing/products/${productId}`);
  redirect(`/sourcing/products/${productId}?notice=category-set`);
}
