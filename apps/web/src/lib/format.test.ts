import { describe, expect, it } from 'vitest';
import { displayName, formatMoney, groupTimeZones, initials, timeZoneOffset } from './format';
import { en } from './i18n/en';
import { format, getMessages, translateKey } from './i18n';

describe('formatMoney (integer minor units)', () => {
  it('formats by currency minor unit and locale', () => {
    expect(formatMoney('123456', 'USD', 2, 'en-US')).toBe('$1,234.56');
    expect(formatMoney('-5', 'USD', 2, 'en-US')).toBe('-$0.05');
    expect(formatMoney('1500', 'JPY', 0, 'ja-JP')).toBe('￥1,500');
    expect(formatMoney('123456', 'EUR', 2, 'de-DE')).toBe('1.234,56 €');
  });

  it('keeps precision beyond Number.MAX_SAFE_INTEGER', () => {
    expect(formatMoney('900719925474099312', 'USD', 2, 'en-US')).toBe('$9,007,199,254,740,993.12');
  });
});

describe('locale helpers', () => {
  it('names countries and currencies in the viewer language', () => {
    expect(displayName('en-US', 'region', 'DE')).toBe('Germany');
    expect(displayName('de-DE', 'region', 'DE')).toBe('Deutschland');
    expect(displayName('en-US', 'currency', 'CAD')).toBe('Canadian Dollar');
  });

  it('computes DST-aware offsets', () => {
    expect(timeZoneOffset('America/Chicago', new Date('2026-01-15T12:00:00Z'))).toBe('GMT-06:00');
    expect(timeZoneOffset('America/Chicago', new Date('2026-07-15T12:00:00Z'))).toBe('GMT-05:00');
    expect(timeZoneOffset('UTC')).toBe('GMT+00:00');
  });

  it('groups time zones by region', () => {
    const groups = groupTimeZones(['America/Chicago', 'Europe/London', 'America/New_York']);
    expect(groups.map((g) => g.region)).toEqual(['America', 'Europe']);
    expect(groups[0]!.zones[1]!.label).toMatch(/^America\/New York \(GMT-0[45]:00\)$/);
  });

  it('builds initials', () => {
    expect(initials('Jordan Rivera', 'x@example.test')).toBe('JR');
    expect(initials(null, 'sam.lee@example.test')).toBe('SL');
  });
});

describe('i18n', () => {
  it('falls back to English and interpolates', () => {
    expect(getMessages('fr-CA').auth.signIn).toBe(en.auth.signIn);
    expect(format('Welcome, {name}', { name: 'Avery' })).toBe('Welcome, Avery');
    expect(translateKey(getMessages('en-US'), 'validation.emailInvalid')).toBe(en.validation.emailInvalid);
    expect(translateKey(getMessages('en-US'), 'no.such.key')).toBe(en.common.unknownError);
  });
});
