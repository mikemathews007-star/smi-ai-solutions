/**
 * Exact decimal string → integer minor units ("19.98", 2 → 1998n). Rejects
 * more fractional digits than the currency has, negative values and floats in
 * exponent notation — prices are never rounded silently.
 */
export function decimalToMinor(value: string, minorUnit: number): bigint | null {
  const m = /^(\d{1,15})(?:\.(\d+))?$/.exec(value.trim());
  if (!m) return null;
  const frac = m[2] ?? '';
  if (frac.length > minorUnit) return null;
  return BigInt(m[1]!) * 10n ** BigInt(minorUnit) + BigInt(frac.padEnd(minorUnit, '0') || '0');
}
