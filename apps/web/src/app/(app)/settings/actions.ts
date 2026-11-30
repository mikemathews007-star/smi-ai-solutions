'use server';

import { revalidatePath } from 'next/cache';
import { requireAuthUser } from '@/lib/auth';
import { can, getAppContext } from '@/lib/context';
import { classifyDbError, dbErrorKey, withUser } from '@/lib/db';
import { saveMarkets } from '@/lib/markets';
import { referenceSets } from '@/lib/options';
import { getReferenceData } from '@/lib/reference';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import {
  businessSchema,
  changePasswordSchema,
  checkReference,
  type FormState,
  fieldErrors,
  formValues,
  marketsSchema,
  profileSchema,
} from '@/lib/validation';

function failure(err: unknown, values?: Record<string, unknown>): FormState {
  if ((err as { code?: string } | null)?.code === 'PLN10') {
    return { status: 'error', fieldErrors: { baseCurrency: ['settings.baseCurrencyLocked'] }, values };
  }
  const kind = classifyDbError(err);
  if (kind === 'unknown') console.error('settings update failed', err);
  return { status: 'error', message: dbErrorKey(kind), values };
}

export async function updateProfile(_prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireAuthUser();
  const raw = formValues(form);
  const parsed = profileSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  const refErrors = checkReference(parsed.data, referenceSets(await getReferenceData()));
  if (Object.keys(refErrors).length) return { status: 'error', fieldErrors: refErrors, values: raw };

  const d = parsed.data;
  try {
    await withUser(user, (sql) =>
      sql.exec(
        `update users set display_name = $2, locale = $3, timezone = $4, home_country = $5, preferred_currency = $6 where id = $1`,
        [user.id, d.displayName, d.locale, d.timezone, d.homeCountry, d.preferredCurrency],
      ),
    );
  } catch (err) {
    return failure(err, raw);
  }
  revalidatePath('/', 'layout');
  return { status: 'success', message: 'common.saved', values: raw };
}

export async function changePassword(_prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireAuthUser();
  const parsed = changePasswordSchema.safeParse(formValues(form));
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error) };

  const supabase = await createSupabaseServerClient();
  // Re-authenticate with the current password before allowing a change.
  const check = await supabase.auth.signInWithPassword({ email: user.email, password: parsed.data.currentPassword });
  if (check.error) {
    if (check.error.status === 429) return { status: 'error', message: 'auth.rateLimited' };
    return { status: 'error', fieldErrors: { currentPassword: ['settings.currentPasswordWrong'] } };
  }
  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) return { status: 'error', message: error.code === 'same_password' ? 'validation.passwordUnchanged' : 'common.unknownError' };
  await supabase.auth.signOut({ scope: 'others' });
  return { status: 'success', message: 'settings.passwordChanged' };
}

/** Business settings apply to the active business only, and need business.update. */
async function activeBusinessFor(form: FormData): Promise<{ ctx: Awaited<ReturnType<typeof getAppContext>>; error?: FormState }> {
  const ctx = await getAppContext();
  if (!ctx.active || String(form.get('businessId')) !== ctx.active.businessId) {
    return { ctx, error: { status: 'error', message: 'settings.staleBusiness' } };
  }
  if (!can(ctx, 'business.update')) return { ctx, error: { status: 'error', message: 'common.noPermission' } };
  return { ctx };
}

export async function updateBusiness(_prev: FormState, form: FormData): Promise<FormState> {
  const { ctx, error } = await activeBusinessFor(form);
  if (error) return error;
  const raw = formValues(form);
  const parsed = businessSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  const refErrors = checkReference(parsed.data, referenceSets(await getReferenceData()));
  if (Object.keys(refErrors).length) return { status: 'error', fieldErrors: refErrors, values: raw };

  const d = parsed.data;
  try {
    const changed = await withUser(ctx.user, (sql) =>
      sql.exec(
        `update businesses set name = $2, kind = $3, home_country = $4, base_currency = $5, timezone = $6 where id = $1`,
        [ctx.active!.businessId, d.businessName, d.kind, d.businessCountry, d.baseCurrency, d.businessTimezone],
      ),
    );
    if (changed === 0) return { status: 'error', message: 'common.noPermission', values: raw };
  } catch (err) {
    return failure(err, raw);
  }
  revalidatePath('/', 'layout');
  return { status: 'success', message: 'common.saved', values: raw };
}

export async function updateMarkets(_prev: FormState, form: FormData): Promise<FormState> {
  const { ctx, error } = await activeBusinessFor(form);
  if (error) return error;
  const raw = formValues(form, ['sourcingCountries', 'marketplaces']);
  const parsed = marketsSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  const refErrors = checkReference(parsed.data, referenceSets(await getReferenceData()));
  if (Object.keys(refErrors).length) return { status: 'error', fieldErrors: refErrors, values: raw };

  try {
    await withUser(ctx.user, (sql) => saveMarkets(sql, ctx.active!.businessId, parsed.data.sourcingCountries, parsed.data.marketplaces));
  } catch (err) {
    return failure(err, raw);
  }
  revalidatePath('/', 'layout');
  return { status: 'success', message: 'common.saved', values: raw };
}
