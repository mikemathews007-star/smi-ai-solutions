import { describe, expect, it } from 'vitest';
import {
  changePasswordSchema,
  checkReference,
  fieldErrors,
  formValues,
  loginSchema,
  onboardingSchema,
  signupSchema,
} from './validation';

describe('auth schemas', () => {
  it('normalizes email and accepts a valid signup', () => {
    const r = signupSchema.safeParse({ email: '  Person@Example.TEST ', password: 'long-enough-1', confirmPassword: 'long-enough-1' });
    expect(r.success && r.data.email).toBe('person@example.test');
  });

  it('reports each problem as an i18n key', () => {
    const r = signupSchema.safeParse({ email: 'nope', password: 'short', confirmPassword: 'other' });
    expect(r.success).toBe(false);
    const errors = fieldErrors(r.error!);
    expect(errors.email).toEqual(['validation.emailInvalid']);
    expect(errors.password).toContain('validation.passwordTooShort');
  });

  it('rejects mismatched confirmation', () => {
    const r = signupSchema.safeParse({ email: 'a@example.test', password: 'long-enough-1', confirmPassword: 'long-enough-2' });
    expect(fieldErrors(r.error!).confirmPassword).toEqual(['validation.passwordsDontMatch']);
  });

  it('enforces the 72-byte bcrypt limit in bytes, not characters', () => {
    const emoji = '🔒'.repeat(19); // 76 bytes, 38 UTF-16 units
    const r = signupSchema.safeParse({ email: 'a@example.test', password: emoji, confirmPassword: emoji });
    expect(fieldErrors(r.error!).password).toContain('validation.passwordTooLong');
  });

  it('rejects whitespace-only passwords', () => {
    const r = signupSchema.safeParse({ email: 'a@example.test', password: '         ', confirmPassword: '         ' });
    expect(r.success).toBe(false);
  });

  it('login only requires a non-empty password', () => {
    expect(loginSchema.safeParse({ email: 'a@example.test', password: 'x' }).success).toBe(true);
  });

  it('requires a new password different from the current one', () => {
    const r = changePasswordSchema.safeParse({ currentPassword: 'same-password-1', password: 'same-password-1', confirmPassword: 'same-password-1' });
    expect(fieldErrors(r.error!).password).toEqual(['validation.passwordUnchanged']);
  });
});

describe('onboarding schema and reference checks', () => {
  const valid = {
    displayName: 'Sam',
    locale: 'en-CA',
    timezone: 'America/Toronto',
    homeCountry: 'CA',
    preferredCurrency: 'CAD',
    businessName: 'Maple Resale',
    kind: 'business',
    businessCountry: 'CA',
    baseCurrency: 'CAD',
    businessTimezone: 'America/Toronto',
    sourcingCountries: ['CA', 'US'],
    marketplaces: ['EBAY_US'],
  };

  it('accepts a complete submission', () => {
    expect(onboardingSchema.safeParse(valid).success).toBe(true);
  });

  it('requires at least one sourcing country and marketplace', () => {
    const r = onboardingSchema.safeParse({ ...valid, sourcingCountries: [], marketplaces: [] });
    const e = fieldErrors(r.error!);
    expect(e.sourcingCountries).toEqual(['validation.sourcingCountryRequired']);
    expect(e.marketplaces).toEqual(['validation.marketplaceRequired']);
  });

  it('checks codes against database reference data', () => {
    const ref = {
      countries: new Set(['US', 'CA']),
      currencies: new Set(['USD', 'CAD']),
      locales: new Set(['en-US', 'en-CA']),
      timeZones: new Set(['America/Toronto']),
      activeMarketplaces: new Set(['EBAY_US']),
    };
    expect(checkReference(valid, ref)).toEqual({});
    const e = checkReference({ ...valid, homeCountry: 'ZZ', marketplaces: ['EBAY_GB'], timezone: 'Mars/Base' }, ref);
    expect(e.homeCountry).toEqual(['validation.countryRequired']);
    expect(e.marketplaces).toEqual(['validation.marketplaceUnavailable']);
    expect(e.timezone).toEqual(['validation.timezoneRequired']);
  });
});

describe('formValues', () => {
  it('collects checkbox groups as arrays and ignores Next.js action fields', () => {
    const f = new FormData();
    f.append('name', 'x');
    f.append('sourcingCountries', 'US');
    f.append('sourcingCountries', 'CA');
    f.append('$ACTION_ID_abc', '');
    expect(formValues(f, ['sourcingCountries', 'marketplaces'])).toEqual({
      name: 'x',
      sourcingCountries: ['US', 'CA'],
      marketplaces: [],
    });
  });
});
