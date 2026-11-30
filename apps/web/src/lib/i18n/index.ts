import { de } from './de';
import { en, type Messages } from './en';
import { englishVariant } from './en-variants';

/**
 * UI locales that ship complete catalogs. Mirrors locales.is_ui_supported in the
 * database (migration 0015). Any other locale still gets its own number, date
 * and currency formatting (Intl) with US-English text.
 */
export const UI_LOCALES = ['en-US', 'en-GB', 'en-CA', 'en-AU', 'de-DE'] as const;
export type UiLocale = (typeof UI_LOCALES)[number];

const cache = new Map<string, Messages>();

/** Messages for a locale: exact regional catalog, else the language's, else US English. */
export function getMessages(locale: string): Messages {
  const hit = cache.get(locale);
  if (hit) return hit;
  const lang = locale.split('-')[0] ?? 'en';
  let m: Messages = en as Messages;
  if (lang === 'de') m = de;
  else if (locale === 'en-GB' || locale === 'en-AU' || locale === 'en-CA') m = englishVariant(en as Messages, locale);
  cache.set(locale, m);
  return m;
}

export function hasTranslations(locale: string): boolean {
  const lang = locale.split('-')[0] ?? 'en';
  return lang === 'en' || lang === 'de';
}

/**
 * Picks the best UI locale from an Accept-Language header (signed-out pages).
 * Exact match first, then the same language (de-AT → de-DE; Commonwealth English → en-GB), else en-US.
 */
export function negotiateLocale(header: string | null | undefined): UiLocale {
  const wanted = (header ?? '')
    .split(',')
    .map((part) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = Number(params.find((p) => p.trim().startsWith('q='))?.split('=')[1] ?? '1');
      return { tag: tag.trim(), q: Number.isFinite(q) ? q : 0 };
    })
    .filter((x) => x.tag && x.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const { tag } of wanted) {
    const exact = UI_LOCALES.find((l) => l.toLowerCase() === tag.toLowerCase());
    if (exact) return exact;
    const lang = tag.split('-')[0]!.toLowerCase();
    if (lang === 'de') return 'de-DE';
    if (lang === 'en') {
      // Commonwealth Englishes read British spelling more naturally than US.
      const region = tag.split('-')[1]?.toUpperCase();
      return region && ['IE', 'NZ', 'ZA', 'IN', 'SG', 'HK'].includes(region) ? 'en-GB' : 'en-US';
    }
  }
  return 'en-US';
}

/** Interpolates `{name}` placeholders. */
export function format(template: string, vars: Record<string, string | number> = {}): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => (k in vars ? String(vars[k]) : `{${k}}`));
}

/** Resolves a dotted key ("validation.emailInvalid") — used for validation error keys. */
export function translateKey(messages: Messages, key: string): string {
  let node: unknown = messages;
  for (const part of key.split('.')) {
    if (node && typeof node === 'object' && part in node) node = (node as Record<string, unknown>)[part];
    else return (messages.common.unknownError as string);
  }
  return typeof node === 'string' ? node : messages.common.unknownError;
}

export type { Messages };
