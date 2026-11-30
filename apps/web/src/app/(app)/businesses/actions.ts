'use server';

import { allowAction } from '@/lib/rate-limit';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { requireAuthUser } from '@/lib/auth';
import { activeBusinessCookie } from '@/lib/cookies';
import { ACTIVE_BUSINESS_COOKIE } from '@/lib/context';
import { classifyDbError, withUser } from '@/lib/db';
import { saveMarkets } from '@/lib/markets';
import { referenceSets } from '@/lib/options';
import { getReferenceData } from '@/lib/reference';
import { businessSchema, checkReference, type FormState, fieldErrors, formValues, marketsSchema } from '@/lib/validation';

const createSchema = businessSchema.extend(marketsSchema.shape);

/** Any signed-in user may create a business; they become its owner (DB trigger). */
export async function createBusiness(_prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireAuthUser();
  if (!(await allowAction(user, 'business.create'))) return { status: 'error', message: 'common.rateLimited' };
  const raw = formValues(form, ['sourcingCountries', 'marketplaces']);
  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) return { status: 'error', fieldErrors: fieldErrors(parsed.error), values: raw };
  const refErrors = checkReference(parsed.data, referenceSets(await getReferenceData()));
  if (Object.keys(refErrors).length) return { status: 'error', fieldErrors: refErrors, values: raw };

  const d = parsed.data;
  let id: string;
  try {
    id = await withUser(user, async (sql) => {
      const locale = (await sql.one<{ locale: string }>('select locale from users where id = $1', [user.id]))?.locale ?? 'en-US';
      const biz = await sql.one<{ id: string }>(
        `insert into businesses (name, kind, base_currency, home_country, default_locale, timezone, created_by)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [d.businessName, d.kind, d.baseCurrency, d.businessCountry, locale, d.businessTimezone, user.id],
      );
      await saveMarkets(sql, biz!.id, d.sourcingCountries, d.marketplaces);
      return biz!.id;
    });
  } catch (err) {
    if (classifyDbError(err) === 'unknown') console.error('create business failed', err);
    return { status: 'error', message: 'common.unknownError', values: raw };
  }
  (await cookies()).set(ACTIVE_BUSINESS_COOKIE, id, activeBusinessCookie());
  redirect('/dashboard?notice=business-created');
}
