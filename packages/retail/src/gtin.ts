// GTIN-family recognition, mirroring the database rules (app.to_gtin14 in
// packages/db migration 0004) so the UI can recognise codes before saving.
import type { IdentifierMatch, IdentifierType } from './types';

export function gs1CheckDigit(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const digit = Number(body[body.length - 1 - i]);
    sum += digit * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

const validGs1 = (v: string) => /^\d+$/.test(v) && gs1CheckDigit(v.slice(0, -1)) === Number(v.at(-1));

export function upcEToUpcA(v: string): string | null {
  if (!/^[01]\d{7}$/.test(v)) return null;
  const ns = v[0]!;
  const d = v.slice(1, 7);
  const c = v[7]!;
  const last = d[5]!;
  let body: string;
  if ('012'.includes(last)) body = ns + d.slice(0, 2) + last + '0000' + d.slice(2, 5);
  else if (last === '3') body = ns + d.slice(0, 3) + '00000' + d.slice(3, 5);
  else if (last === '4') body = ns + d.slice(0, 4) + '00000' + d[4];
  else body = ns + d.slice(0, 5) + '0000' + last;
  return String(gs1CheckDigit(body)) === c ? body + c : null;
}

export function isbn10ToIsbn13(v: string): string | null {
  if (!/^\d{9}[\dX]$/.test(v)) return null;
  let s = 0;
  for (let i = 0; i < 10; i++) s += (10 - i) * (v[i] === 'X' ? 10 : Number(v[i]));
  if (s % 11 !== 0) return null;
  const body = `978${v.slice(0, 9)}`;
  return body + gs1CheckDigit(body);
}

/** GTIN-14 for a typed value, or null when invalid. */
export function toGtin14(type: IdentifierType, raw: string): string | null {
  const v = raw.replace(/[\s-]/g, '').toUpperCase();
  switch (type) {
    case 'UPC_A':
      return /^\d{12}$/.test(v) && validGs1(v) ? v.padStart(14, '0') : null;
    case 'EAN_13':
      return /^\d{13}$/.test(v) && validGs1(v) ? v.padStart(14, '0') : null;
    case 'ISBN_13':
      return /^97[89]\d{10}$/.test(v) && validGs1(v) ? v.padStart(14, '0') : null;
    case 'EAN_8':
      return /^\d{8}$/.test(v) && validGs1(v) ? v.padStart(14, '0') : null;
    case 'GTIN_14':
      return /^\d{14}$/.test(v) && validGs1(v) ? v : null;
    case 'UPC_E': {
      const a = upcEToUpcA(v);
      return a ? a.padStart(14, '0') : null;
    }
    case 'ISBN_10': {
      const i = isbn10ToIsbn13(v);
      return i ? i.padStart(14, '0') : null;
    }
    default:
      return null;
  }
}

/**
 * Every GTIN-family interpretation of a bare code with a valid check digit.
 * An 8-digit code can be a valid UPC-E *and* EAN-8; both are returned.
 */
export function recognizeGtin(raw: string): IdentifierMatch[] {
  const v = raw.replace(/[\s-]/g, '').toUpperCase();
  const candidates: IdentifierType[] =
    v.length === 12 ? ['UPC_A']
    : v.length === 13 ? (/^97[89]/.test(v) ? ['ISBN_13'] : ['EAN_13'])
    : v.length === 14 ? ['GTIN_14']
    : v.length === 8 ? ['UPC_E', 'EAN_8']
    : v.length === 10 ? ['ISBN_10']
    : [];
  const out: IdentifierMatch[] = [];
  for (const type of candidates) {
    const gtin14 = toGtin14(type, v);
    if (gtin14) out.push({ type, value: v, gtin14, confidence: 'certain', via: 'check_digit' });
  }
  return out;
}
