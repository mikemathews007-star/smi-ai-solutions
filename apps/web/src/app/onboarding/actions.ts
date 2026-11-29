'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { requireAuthUser } from '@/lib/auth';
import { ACTIVE_BUSINESS_COOKIE } from '@/lib/context';
import { activeBusinessCookie } from '@/lib/cookies';
import { classifyDbError, withUser } from '@/lib/db';
import { saveMarkets } from '@/lib/markets';
import { referenceSets } from '@/lib/options';
import { getReferenceData } from '@/lib/reference';
import { checkReference, type FormState, fieldErrors, formValues, onboardingSchema } from '@/lib/validation';

export async function completeOnboarding(_prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireAuthUser();
  const raw = formValues(form, ['sourcingCountries', 'marketplaces']);
  const parsed = onboardingSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };

  const refErrors = checkReference(parsed.data, referenceSets(await getReferenceData()));
  if (Object.keys(refErrors).length) return { status: 'error', fieldErrors: refErrors, values: raw };
  const d = parsed.data;

  let result: string | null;
  try {
    result = await withUser(user, async (sql) => {
      const existing = await sql.one<{ done: boolean }>(
        'select onboarding_completed_at is not null as done from users where id = $1',
        [user.id],
      );
      if (existing?.done) return null;

      await sql.exec(
        `insert into users (id, email, display_name, locale, timezone, home_country, preferred_currency)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (id) do update set display_name = excluded.display_name, locale = excluded.locale,
           timezone = excluded.timezone, home_country = excluded.home_country,
           preferred_currency = excluded.preferred_currency`,
        [user.id, user.email, d.displayName, d.locale, d.timezone, d.homeCountry, d.preferredCurrency],
      );
      const biz = await sql.one<{ id: string }>(
        `insert into businesses (name, kind, base_currency, home_country, default_locale, timezone, created_by)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [d.businessName, d.kind, d.baseCurrency, d.businessCountry, d.locale, d.businessTimezone, user.id],
      );
      await saveMarkets(sql, biz!.id, d.sourcingCountries, d.marketplaces);
      await sql.exec('update users set onboarding_completed_at = now() where id = $1', [user.id]);
      return biz!.id;
    });
  } catch (err) {
    console.error('onboarding failed', err);
    const kind = classifyDbError(err);
    return { status: 'error', message: kind === 'permission' ? 'common.noPermission' : 'common.unknownError', values: raw };
  }

  if (result !== null) (await cookies()).set(ACTIVE_BUSINESS_COOKIE, result, activeBusinessCookie());
  redirect('/dashboard');
}
