/**
 * Decimal fields accept the user's local notation. Servers parse "1234.56", so
 * for locales whose decimal separator is a comma (de-DE: "1.234,56") the value
 * is normalised before submit. Only values containing a comma are rewritten, so
 * dot-decimal values (prefilled amounts, exchange rates such as 1.085) are never
 * misread as thousands.
 */
export function decimalSeparator(locale: string): string {
  try {
    return new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === 'decimal')?.value ?? '.';
  } catch {
    return '.';
  }
}

export function normalizeDecimal(value: string, locale: string): string {
  const v = value.trim();
  if (decimalSeparator(locale) !== ',' || !v.includes(',')) return v;
  if (!/^[-−]?[\d.\s  ']*,\d*$/.test(v)) return v; // not a number in local notation: leave for validation
  return v.replace(/[.\s  ']/g, '').replace(',', '.').replace('−', '-');
}
