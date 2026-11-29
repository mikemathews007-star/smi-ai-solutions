// Exact money arithmetic: integer minor units, decimal-string rates, and
// rounding half away from zero. No floating point touches an amount.

export interface Amount {
  amountMinor: bigint;
  currency: string;
}

/** Integer division rounded half away from zero (d > 0). */
export function roundDiv(n: bigint, d: bigint): bigint {
  if (d <= 0n) throw new Error('divisor must be positive');
  const neg = n < 0n;
  const a = neg ? -n : n;
  const q = (a * 2n + d) / (2n * d);
  return neg ? -q : q;
}

/** Basis points (1/100 %) of an amount, rounded half away from zero. */
export function bps(amountMinor: bigint, basisPoints: number): bigint {
  if (!Number.isInteger(basisPoints)) throw new Error('basis points must be an integer');
  return roundDiv(amountMinor * BigInt(basisPoints), 10000n);
}

/** "19.98" → 1998n for a 2-decimal currency. Null when malformed or too precise. */
export function parseDecimal(value: string, minorUnit: number): bigint | null {
  const m = /^(-)?(\d{1,15})(?:\.(\d+))?$/.exec(value.trim());
  if (!m) return null;
  const frac = m[3] ?? '';
  if (frac.length > minorUnit) return null;
  const v = BigInt(m[2]!) * 10n ** BigInt(minorUnit) + BigInt(frac.padEnd(minorUnit, '0') || '0');
  return m[1] ? -v : v;
}

/** 1998n → "19.98" (minor unit 2). */
export function formatDecimal(minor: bigint, minorUnit: number): string {
  const neg = minor < 0n;
  const digits = (neg ? -minor : minor).toString().padStart(minorUnit + 1, '0');
  const s = minorUnit ? `${digits.slice(0, -minorUnit)}.${digits.slice(-minorUnit)}` : digits;
  return neg ? `-${s}` : s;
}

/** "13.25" (%) → 1325 basis points. Null when malformed or beyond 2 decimals. */
export function percentToBps(value: string): number | null {
  const v = parseDecimal(value, 2);
  return v === null ? null : Number(v);
}

/** A positive decimal exchange rate as an exact fraction. */
export interface Rational {
  num: bigint;
  den: bigint;
}

export function parseRate(rate: string): Rational | null {
  const m = /^(\d{1,12})(?:\.(\d{1,12}))?$/.exec(rate.trim());
  if (!m) return null;
  const frac = m[2] ?? '';
  const num = BigInt(m[1]! + frac);
  if (num === 0n) return null;
  return { num, den: 10n ** BigInt(frac.length) };
}

/** Converts minor units between currencies with different decimals using an exact rate. */
export function convertMinor(amountMinor: bigint, fromMinorUnit: number, toMinorUnit: number, rate: Rational): bigint {
  return roundDiv(amountMinor * rate.num * 10n ** BigInt(toMinorUnit), rate.den * 10n ** BigInt(fromMinorUnit));
}
