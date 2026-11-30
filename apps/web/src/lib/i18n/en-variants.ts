// Regional English. Derived from the US source by spelling rules, plus
// region-specific terms (tax names). Only values change; keys never do.
import type { Messages } from './en';

type Rule = [RegExp, string];

// Shared by British and Canadian spelling.
const SHARED: Rule[] = [
  [/\b([Cc]atalog)(?!ue)\b/g, '$1ue'],
  [/\b([Cc]ancel)ed\b/g, '$1led'],
  [/\b([Ll]abel)ed\b/g, '$1led'],
  [/\b([Cc]ol)or\b/g, '$1our'],
  [/\b([Ff]ulfil)lment\b/g, '$1ment'],
];

// British/Commonwealth spelling (UK, Australia): -ise as well.
const COMMONWEALTH: Rule[] = [
  [/\b([Aa]uthori)z/g, '$1s'],
  [/\b([Rr]eali)z/g, '$1s'],
  [/\b([Rr]ecogni)z/g, '$1s'],
  [/\b([Cc]ategori)z/g, '$1s'],
  ...SHARED,
];

// Canadian spelling keeps -ize but uses catalogue, cancelled, labelled, colour, fulfilment.
const CANADIAN: Rule[] = SHARED;

function transform<T>(node: T, rules: Rule[]): T {
  if (typeof node === 'string') return rules.reduce((s, [re, to]) => s.replace(re, to), node as string) as T;
  if (node && typeof node === 'object') {
    return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, transform(v, rules)])) as T;
  }
  return node;
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends string ? string : DeepPartial<T[K]> };

function deepMerge<T extends object>(base: T, over: DeepPartial<T>): T {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over)) {
    const b = (base as Record<string, unknown>)[k];
    out[k] = v && typeof v === 'object' && b && typeof b === 'object' ? deepMerge(b as object, v as DeepPartial<object>) : v;
  }
  return out as T;
}

/** Tax terminology differs by country (sales tax / VAT / GST / HST). */
function taxTerms(name: string, nameLower: string): DeepPartial<Messages> {
  return {
    inv: { tax: `${name} paid` },
    intel: {
      assumptionsTax: `${name} you pay when buying (%)`,
      assumptionsTaxHint: `Enter 0 if you can reclaim it or buy exempt for resale.`,
      assumptionsNote: `Estimates use your sourcing assumptions: shipping {shipping}, packaging {packaging}, ${nameLower} {tax}. Currency-conversion fees are not included — use the profit calculator for a full estimate.`,
    },
    calc: { salesTax: name, lines: { sales_tax: name } },
  };
}

export function englishVariant(en: Messages, locale: 'en-GB' | 'en-AU' | 'en-CA'): Messages {
  if (locale === 'en-CA') return deepMerge(transform(en, CANADIAN), taxTerms('Sales tax (GST/HST/PST)', 'sales tax'));
  const base = transform(en, COMMONWEALTH);
  return deepMerge(base, locale === 'en-GB' ? taxTerms('VAT', 'VAT') : taxTerms('GST', 'GST'));
}
