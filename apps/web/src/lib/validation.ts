// Input validation shared by server actions and unit tests. Error messages are
// i18n keys (see lib/i18n), translated where they are displayed.
import { z } from 'zod';

const COUNTRY = /^[A-Z]{2}$/;
const CURRENCY = /^[A-Z]{3}$/;
const LOCALE = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$/;
const TIMEZONE = /^[A-Za-z_]+(\/[A-Za-z0-9_+\-]+)*$/;

export const email = z
  .string({ error: 'validation.emailRequired' })
  .trim()
  .toLowerCase()
  .min(1, 'validation.emailRequired')
  .max(320, 'validation.emailInvalid')
  .pipe(z.email('validation.emailInvalid'));

// bcrypt (used by Supabase Auth) only considers the first 72 bytes.
export const newPassword = z
  .string({ error: 'validation.passwordRequired' })
  .min(8, 'validation.passwordTooShort')
  .refine((p) => new TextEncoder().encode(p).length <= 72, 'validation.passwordTooLong')
  .refine((p) => p.trim().length > 0, 'validation.passwordTooShort');

const confirmMatches = <T extends { password: string; confirmPassword: string }>(s: z.ZodType<T>) =>
  s.refine((v) => v.password === v.confirmPassword, { path: ['confirmPassword'], message: 'validation.passwordsDontMatch' });

export const loginSchema = z.object({
  email,
  password: z.string({ error: 'validation.passwordRequired' }).min(1, 'validation.passwordRequired'),
});

export const signupSchema = confirmMatches(z.object({ email, password: newPassword, confirmPassword: z.string() }));
export const forgotPasswordSchema = z.object({ email });
export const resetPasswordSchema = confirmMatches(z.object({ password: newPassword, confirmPassword: z.string() }));
export const changePasswordSchema = confirmMatches(
  z.object({
    currentPassword: z.string().min(1, 'validation.passwordRequired'),
    password: newPassword,
    confirmPassword: z.string(),
  }),
).refine((v) => v.currentPassword !== v.password, { path: ['password'], message: 'validation.passwordUnchanged' });

const country = z.string({ error: 'validation.countryRequired' }).regex(COUNTRY, 'validation.countryRequired');
const currency = z.string({ error: 'validation.currencyRequired' }).regex(CURRENCY, 'validation.currencyRequired');
const locale = z.string({ error: 'validation.languageRequired' }).regex(LOCALE, 'validation.languageRequired');
const timezone = z.string({ error: 'validation.timezoneRequired' }).regex(TIMEZONE, 'validation.timezoneRequired');

export const profileSchema = z.object({
  displayName: z.string({ error: 'validation.nameRequired' }).trim().min(1, 'validation.nameRequired').max(100, 'validation.nameTooLong'),
  locale,
  timezone,
  homeCountry: country,
  preferredCurrency: currency,
});

export const businessSchema = z.object({
  businessName: z.string({ error: 'validation.businessNameRequired' }).trim().min(1, 'validation.businessNameRequired').max(200, 'validation.nameTooLong'),
  kind: z.enum(['individual', 'business'], { error: 'validation.kindRequired' }),
  businessCountry: country,
  baseCurrency: currency,
  businessTimezone: timezone,
});

export const marketsSchema = z.object({
  sourcingCountries: z.array(country).min(1, 'validation.sourcingCountryRequired').max(50),
  marketplaces: z.array(z.string().regex(/^[A-Z0-9_]+$/)).min(1, 'validation.marketplaceRequired').max(20),
});

export const onboardingSchema = profileSchema.extend(businessSchema.shape).extend(marketsSchema.shape);

export type FieldErrors = Record<string, string[] | undefined>;

/** FormData → plain object. Keys in `arrays` collect every value (checkbox groups). */
export function formValues(form: FormData, arrays: string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of new Set(form.keys())) {
    if (key.startsWith('$ACTION')) continue;
    out[key] = arrays.includes(key) ? form.getAll(key).map(String) : String(form.get(key) ?? '');
  }
  for (const key of arrays) out[key] ??= [];
  return out;
}

export function fieldErrors(error: z.ZodError): FieldErrors {
  return z.flattenError(error).fieldErrors as FieldErrors;
}

export interface ReferenceSets {
  countries: Set<string>;
  currencies: Set<string>;
  locales: Set<string>;
  timeZones: Set<string>;
  activeMarketplaces: Set<string>;
}

/** Checks codes against the database reference data (after schema validation). */
export function checkReference(
  values: Partial<Record<string, unknown>>,
  ref: ReferenceSets,
): FieldErrors {
  const errors: FieldErrors = {};
  const check = (key: string, set: Set<string>, message: string) => {
    const v = values[key];
    if (typeof v === 'string' && !set.has(v)) errors[key] = [message];
    if (Array.isArray(v) && v.some((x) => !set.has(String(x)))) errors[key] = [message];
  };
  check('homeCountry', ref.countries, 'validation.countryRequired');
  check('businessCountry', ref.countries, 'validation.countryRequired');
  check('sourcingCountries', ref.countries, 'validation.countryRequired');
  check('preferredCurrency', ref.currencies, 'validation.currencyRequired');
  check('baseCurrency', ref.currencies, 'validation.currencyRequired');
  check('locale', ref.locales, 'validation.languageRequired');
  check('timezone', ref.timeZones, 'validation.timezoneRequired');
  check('businessTimezone', ref.timeZones, 'validation.timezoneRequired');
  check('marketplaces', ref.activeMarketplaces, 'validation.marketplaceUnavailable');
  return errors;
}

/** Shape returned by every form server action. */
export interface FormState {
  status: 'idle' | 'error' | 'success';
  /** i18n key for a form-level message. */
  message?: string;
  fieldErrors?: FieldErrors;
  /** Submitted values echoed back so fields keep their input after an error. */
  values?: Record<string, unknown>;
}

export const idle: FormState = { status: 'idle' };
