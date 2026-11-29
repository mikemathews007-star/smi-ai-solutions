import 'server-only';
import type { SelectGroup, SelectOption } from '@/components/ui/field';
import { displayName, groupTimeZones } from '@/lib/format';
import { format, hasTranslations, type Messages } from '@/lib/i18n';
import type { ReferenceData } from '@/lib/reference';
import type { ReferenceSets } from '@/lib/validation';

export interface CountryOption extends SelectOption {
  defaultCurrency: string;
  defaultLocale: string | null;
}
export interface MarketplaceOption {
  id: string;
  label: string;
  domain: string;
  countryCode: string;
  active: boolean;
}
export interface FormOptions {
  countries: CountryOption[];
  currencies: SelectOption[];
  locales: SelectOption[];
  timeZones: SelectGroup[];
  marketplaces: MarketplaceOption[];
}

const collator = (locale: string) => new Intl.Collator(locale);

/** Option lists for forms, labelled in the viewer's language (Intl display names). */
export function buildOptions(ref: ReferenceData, locale: string, m: Messages): FormOptions {
  const sort = <T extends { label: string }>(xs: T[]) => xs.sort((a, b) => collator(locale).compare(a.label, b.label));
  return {
    countries: sort(
      ref.countries.map((c) => ({
        value: c.code,
        label: displayName(locale, 'region', c.code, c.name),
        defaultCurrency: c.defaultCurrency,
        defaultLocale: c.defaultLocale,
      })),
    ),
    currencies: sort(
      ref.currencies.map((c) => ({ value: c.code, label: `${displayName(locale, 'currency', c.code, c.name)} (${c.code})` })),
    ),
    locales: sort(
      ref.locales.map((l) => {
        const name = displayName(locale, 'language', l.tag, l.englishName);
        return { value: l.tag, label: hasTranslations(l.tag) ? name : format(m.onboarding.languageFormattingOnly, { name }) };
      }),
    ),
    timeZones: groupTimeZones(ref.timeZones).map((g) => ({
      label: g.region,
      options: g.zones.map((z) => ({ value: z.id, label: z.label })),
    })),
    marketplaces: ref.marketplaces.map((mp) => ({
      id: mp.id,
      label: mp.name,
      domain: mp.siteDomain,
      countryCode: mp.countryCode,
      active: mp.isActive,
    })),
  };
}

export function referenceSets(ref: ReferenceData): ReferenceSets {
  return {
    countries: new Set(ref.countries.map((c) => c.code)),
    currencies: new Set(ref.currencies.map((c) => c.code)),
    locales: new Set(ref.locales.map((l) => l.tag)),
    timeZones: new Set(ref.timeZones),
    activeMarketplaces: new Set(ref.marketplaces.filter((mp) => mp.isActive).map((mp) => mp.id)),
  };
}
