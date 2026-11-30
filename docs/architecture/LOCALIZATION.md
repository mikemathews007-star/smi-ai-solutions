# International Localization

Status: **implemented for the United States, United Kingdom, Canada, Australia and Germany.**
- Unit tests: catalogue completeness, placeholders, regional spelling, tax terms, language negotiation, decimal input.
- E2E: German, British and signed-out language checks on three screen sizes.

## 1. Markets
| Market | UI locale | Spelling / terms | Default currency | Formatting (Intl / ICU) | Time zones |
|---|---|---|---|---|---|
| United States | `en-US` (source) | US spelling; "Sales tax" | USD | `$1,234.56`, `Nov 30, 2026` | All US zones |
| United Kingdom | `en-GB` | British spelling; "VAT" | GBP | `£1,234.56`, `30 Nov 2026` | Europe/London |
| Canada | `en-CA` | Canadian spelling (-ize, but catalogue, cancelled, colour); "Sales tax (GST/HST/PST)" | CAD | `$1,234.56`, `Nov 30, 2026` | All Canadian zones |
| Australia | `en-AU` | British spelling; "GST" | AUD | `$1,234.56`, `30 Nov 2026` | All Australian zones |
| Germany | `de-DE` | **German translation**, formal "Sie" | EUR | `1.234,56 €`, `30.11.2026` | Europe/Berlin |

- **Locale setting:** the user's locale (profile) drives the text and formatting. The **business** time zone and reporting currency drive dates and money in reports.
- **Display:** amounts always show in their own currency. Conversions use stored or user-entered rates; none is assumed.

## 2. How it works
- **Catalogues** (`apps/web/src/lib/i18n`):
  - `en.ts` is the US-English source.
  - `de.ts` is the full German catalogue. It is typed as the complete `Messages` type, so a missing key fails the build. A test also checks that every string keeps the same `{placeholders}`.
  - `en-variants.ts` derives en-GB, en-AU and en-CA by spelling rules applied only to values, plus regional tax terms.
- **Choosing a locale:**
  - Signed-in users: their profile language, which sets `<html lang>`.
  - Signed-out pages: the browser's `Accept-Language` (`negotiateLocale`). de-AT goes to de-DE, Commonwealth English to en-GB, everything else to en-US.
- **Regional formatting:**
  - Numbers, currencies, dates, time zones and country, currency and language names all use `Intl` with the user's locale.
  - Money is exact integer minor units (JPY 0 decimals, and so on).
- **Decimal input:**
  - Comma-decimal locales (German) can type `19,98` or `1.234,56`. Values are normalised before submit only when they contain a comma, so prefilled values and exchange rates such as `1.085` are never misread.
  - This normalisation runs in the browser, so it needs JavaScript.
- **Database:** `locales.is_ui_supported` is true for the five locales (migration 0015). Other locales can still be chosen for formatting only, with US-English text.
- **Plan prices:** shown in the business's currency when the catalogue has a price in it; otherwise in an available currency with a note. **Never converted.**

## 3. Limitations
- **German needs review:** the German translation was produced by AI and **must be reviewed by a native speaker** before launch, especially legal and billing wording.
- **Not translated:**
  - Authentication emails (sent by Supabase Auth templates) are English only.
  - Reference data names stored in the database stay English, for example marketplace names such as "eBay United States" and plan names and descriptions from the catalogue. Country, currency and language names *are* localized (`Intl.DisplayNames`).
  - Error texts from the profit engine (`packages/profit`) are English, as are server logs.
- **US-only store form:** the store form still uses US address labels ("ZIP code", "State"). It only serves Home Depot US today; per-country address formats come with non-US retailers.
- **Typed numbers need JavaScript:** decimal normalisation is client-side, so without JavaScript a German user must type `19.98`. Prefilled values in forms use a dot even in German.
- **Calendar:** dates use the Gregorian calendar and the business time zone. The week start is not configurable.
- **Tax wording only:** VAT, GST and sales tax are wording changes. No tax rules are calculated (see BILLING.md).
- **Canadian French:** `fr-CA` is not translated (formatting only). Quebec's language requirements must be checked before marketing there.
- **Right-to-left:** no RTL language ships yet, although `dir` is supported.
