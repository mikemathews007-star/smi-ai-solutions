import 'server-only';
import { cache } from 'react';
import { withAnon } from '@/lib/db';

export interface Country {
  code: string;
  name: string;
  defaultCurrency: string;
  defaultLocale: string | null;
}
export interface Currency {
  code: string;
  name: string;
  minorUnit: number;
  symbol: string | null;
}
export interface Locale {
  tag: string;
  englishName: string;
  isUiSupported: boolean;
  textDirection: 'ltr' | 'rtl';
}
export interface Marketplace {
  id: string;
  name: string;
  countryCode: string;
  currencyCode: string;
  siteDomain: string;
  isActive: boolean;
}
export interface ReferenceData {
  countries: Country[];
  currencies: Currency[];
  locales: Locale[];
  marketplaces: Marketplace[];
  timeZones: string[];
}

/** Reference data comes from the database (seeded ISO / eBay data) — never hard-coded in the UI. */
export const getReferenceData = cache(async (): Promise<ReferenceData> => {
  const data = await withAnon(async (sql) => ({
    countries: await sql.query<Country>(
      `select code, name, default_currency_code as "defaultCurrency", default_locale as "defaultLocale"
       from countries where is_active order by name`,
    ),
    currencies: await sql.query<Currency>(
      `select code, name, minor_unit as "minorUnit", symbol from currencies where is_active order by code`,
    ),
    locales: await sql.query<Locale>(
      `select tag, english_name as "englishName", is_ui_supported as "isUiSupported", text_direction as "textDirection"
       from locales order by english_name`,
    ),
    marketplaces: await sql.query<Marketplace>(
      `select id, name, country_code as "countryCode", currency_code as "currencyCode", site_domain as "siteDomain",
              is_active as "isActive"
       from marketplaces order by is_active desc, name`,
    ),
  }));
  const zones = Intl.supportedValuesOf('timeZone');
  return { ...data, timeZones: zones.includes('UTC') ? zones : [...zones, 'UTC'] };
});

export function isKnown<T>(list: T[], pick: (x: T) => string, value: string): boolean {
  return list.some((x) => pick(x) === value);
}
