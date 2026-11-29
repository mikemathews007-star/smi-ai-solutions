import { en, type Messages } from './en';

type DeepPartial<T> = { [K in keyof T]?: T[K] extends string ? string : DeepPartial<T[K]> };

/**
 * Message catalogs by language. Only English ships today; add e.g. `es: {...}`
 * as a DeepPartial<Messages> and the language becomes available — untranslated
 * keys fall back to English.
 */
const catalogs: Record<string, DeepPartial<Messages>> = {};

function merge<T extends object>(base: T, override: DeepPartial<T> | undefined): T {
  if (!override) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(override)) {
    const b = (base as Record<string, unknown>)[k];
    out[k] = typeof v === 'object' && v && typeof b === 'object' ? merge(b as object, v as DeepPartial<object>) : v;
  }
  return out as T;
}

export function getMessages(locale: string): Messages {
  const lang = locale.split('-')[0] ?? 'en';
  return merge(merge(en as Messages, catalogs[lang]), catalogs[locale]);
}

export function hasTranslations(locale: string): boolean {
  const lang = locale.split('-')[0] ?? 'en';
  return lang === 'en' || Boolean(catalogs[lang] ?? catalogs[locale]);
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
