import { describe, expect, it } from 'vitest';
import { normalizeDecimal } from '../decimal-input';
import { de } from './de';
import { en } from './en';
import { UI_LOCALES, format, getMessages, negotiateLocale } from './index';

type Tree = { [k: string]: string | Tree };
function leaves(t: Tree, prefix = ''): Array<[string, string]> {
  return Object.entries(t).flatMap(([k, v]) => (typeof v === 'string' ? [[`${prefix}${k}`, v] as [string, string]] : leaves(v, `${prefix}${k}.`)));
}
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('catalogs', () => {
  it('German covers every key with the same placeholders', () => {
    const src = new Map(leaves(en as unknown as Tree));
    const tr = new Map(leaves(de as unknown as Tree));
    expect([...src.keys()].filter((k) => !tr.has(k))).toEqual([]);
    expect([...tr.keys()].filter((k) => !src.has(k))).toEqual([]);
    const mismatched = [...src].filter(([k, v]) => JSON.stringify(placeholders(v)) !== JSON.stringify(placeholders(tr.get(k)!))).map(([k]) => k);
    expect(mismatched).toEqual([]);
  });

  it('regional English: spelling and tax terms', () => {
    expect(getMessages('en-US').sourcing.recognisedAs).toBe('Recognized as');
    expect(getMessages('en-GB').sourcing.recognisedAs).toBe('Recognised as');
    expect(getMessages('en-AU').intel.categoryNone).toBe('Not categorised');
    expect(getMessages('en-GB').billing.checkoutCanceled).toContain('cancelled');
    expect(getMessages('en-CA').billing.checkoutCanceled).toContain('cancelled');
    expect(getMessages('en-CA').sourcing.recognisedAs).toBe('Recognized as'); // Canadian keeps -ize
    expect(getMessages('en-CA').sourcing.noMatchesCode).toContain('catalogue');
    expect(getMessages('en-US').inv.tax).toBe('Sales tax paid');
    expect(getMessages('en-GB').inv.tax).toBe('VAT paid');
    expect(getMessages('en-AU').inv.tax).toBe('GST paid');
    expect(getMessages('en-CA').inv.tax).toBe('Sales tax (GST/HST/PST) paid');
    expect(getMessages('de-DE').nav.inventory).toBe('Lager');
    expect(getMessages('fr-CA').nav.inventory).toBe('Inventory'); // formatting-only locale
    // Placeholders survive the spelling rules.
    for (const loc of UI_LOCALES) expect(placeholders(getMessages(loc).reports.excludedSales)).toEqual(['count', 'revenue']);
  });

  it('interpolates', () => {
    expect(format(getMessages('de-DE').billing.startTrial, { days: 14 })).toBe('14 Tage kostenlos testen');
  });
});

describe('locale negotiation', () => {
  it('prefers exact tags, then language, by quality', () => {
    expect(negotiateLocale('de-AT,de;q=0.9,en;q=0.8')).toBe('de-DE');
    expect(negotiateLocale('en-GB,en;q=0.9')).toBe('en-GB');
    expect(negotiateLocale('en-AU')).toBe('en-AU');
    expect(negotiateLocale('en-NZ')).toBe('en-GB');
    expect(negotiateLocale('fr-FR,fr;q=0.9,de;q=0.5')).toBe('de-DE');
    expect(negotiateLocale('ja')).toBe('en-US');
    expect(negotiateLocale(null)).toBe('en-US');
    expect(negotiateLocale('en;q=0.1,de-DE;q=0.9')).toBe('de-DE');
  });
});

describe('decimal input', () => {
  it('normalises comma decimals only for comma locales and only when a comma is present', () => {
    expect(normalizeDecimal('19,98', 'de-DE')).toBe('19.98');
    expect(normalizeDecimal('1.234,56', 'de-DE')).toBe('1234.56');
    expect(normalizeDecimal('1.085', 'de-DE')).toBe('1.085'); // dot decimal (e.g. a rate) is left alone
    expect(normalizeDecimal('13.25', 'de-DE')).toBe('13.25');
    expect(normalizeDecimal('19,98', 'en-GB')).toBe('19,98'); // left for validation to reject
    expect(normalizeDecimal('abc,1', 'de-DE')).toBe('abc,1');
  });
});
