// Locale-aware formatting built on Intl (ICU data shipped with Node/browsers).

export function displayName(locale: string, type: 'region' | 'currency' | 'language', code: string, fallback?: string): string {
  try {
    return new Intl.DisplayNames([locale], { type }).of(code) ?? fallback ?? code;
  } catch {
    return fallback ?? code;
  }
}

/**
 * Formats an integer minor-unit amount (string/bigint from PostgreSQL) in its
 * currency. Uses a decimal string so large amounts never lose precision.
 */
export function formatMoney(minor: string | number | bigint, currency: string, minorUnit: number, locale: string): string {
  const big = BigInt(minor);
  const negative = big < 0n;
  const digits = (negative ? -big : big).toString().padStart(minorUnit + 1, '0');
  const decimal = minorUnit > 0 ? `${digits.slice(0, -minorUnit)}.${digits.slice(-minorUnit)}` : digits;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: minorUnit,
    maximumFractionDigits: minorUnit,
  }).format(`${negative ? '-' : ''}${decimal}` as Intl.StringNumericLiteral);
}

export function formatNumber(value: number, locale: string): string {
  return new Intl.NumberFormat(locale).format(value);
}

export function formatDateTime(date: Date, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(date);
}

/** "GMT-06:00"-style offset for a zone at a given instant (DST-aware). */
export function timeZoneOffset(timeZone: string, at: Date = new Date()): string {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
      .formatToParts(at)
      .find((p) => p.type === 'timeZoneName')?.value;
    return part === 'GMT' ? 'GMT+00:00' : (part ?? '');
  } catch {
    return '';
  }
}

export interface TimeZoneGroup {
  region: string;
  zones: Array<{ id: string; label: string }>;
}

/** Groups IANA zones by region for a native <select> with <optgroup>s. */
export function groupTimeZones(zones: string[], at: Date = new Date()): TimeZoneGroup[] {
  const groups = new Map<string, TimeZoneGroup>();
  for (const id of zones) {
    const region = id.includes('/') ? id.split('/')[0]! : 'Other';
    const label = `${id.replace(/_/g, ' ')} (${timeZoneOffset(id, at)})`;
    if (!groups.has(region)) groups.set(region, { region, zones: [] });
    groups.get(region)!.zones.push({ id, label });
  }
  return [...groups.values()];
}

export function initials(name: string | null | undefined, email: string): string {
  const source = (name ?? '').trim() || email.split('@')[0] || '?';
  const parts = source.split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || source[0]!.toUpperCase();
}
