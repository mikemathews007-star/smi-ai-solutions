-- 0008_seed_reference_data.sql
-- Factual reference data only: ISO 4217 currencies, ISO 3166-1 countries, BCP 47
-- locales, eBay marketplace ids, and the Home Depot retailer record. No prices,
-- FX rates, plans, listings or other market data are seeded.
--
-- Scope: the launch market (US) plus the planned expansion markets. Add rows in new
-- migrations as markets are added. Postal-code patterns and address field
-- requirements are initial values and must be checked against Google
-- libaddressinput / national postal operators before each country launches.

insert into public.currencies (code, numeric_code, name, minor_unit, symbol) values
  ('USD', '840', 'US Dollar',          2, '$'),
  ('CAD', '124', 'Canadian Dollar',    2, '$'),
  ('MXN', '484', 'Mexican Peso',       2, '$'),
  ('GBP', '826', 'Pound Sterling',     2, '£'),
  ('EUR', '978', 'Euro',               2, '€'),
  ('CHF', '756', 'Swiss Franc',        2, 'CHF'),
  ('PLN', '985', 'Zloty',              2, 'zł'),
  ('AUD', '036', 'Australian Dollar',  2, '$'),
  ('JPY', '392', 'Yen',                0, '¥');

insert into public.locales (tag, language_code, english_name, is_ui_supported) values
  ('en-US', 'en', 'English (United States)',  true),
  ('en-CA', 'en', 'English (Canada)',         false),
  ('fr-CA', 'fr', 'French (Canada)',          false),
  ('es-MX', 'es', 'Spanish (Mexico)',         false),
  ('en-GB', 'en', 'English (United Kingdom)', false),
  ('en-IE', 'en', 'English (Ireland)',        false),
  ('de-DE', 'de', 'German (Germany)',         false),
  ('de-AT', 'de', 'German (Austria)',         false),
  ('de-CH', 'de', 'German (Switzerland)',     false),
  ('fr-FR', 'fr', 'French (France)',          false),
  ('it-IT', 'it', 'Italian (Italy)',          false),
  ('es-ES', 'es', 'Spanish (Spain)',          false),
  ('nl-NL', 'nl', 'Dutch (Netherlands)',      false),
  ('pl-PL', 'pl', 'Polish (Poland)',          false),
  ('en-AU', 'en', 'English (Australia)',      false),
  ('ja-JP', 'ja', 'Japanese (Japan)',         false);

insert into public.countries
  (code, alpha3, numeric_code, name, default_currency_code, default_locale, calling_code,
   postal_code_required, postal_code_regex, postal_code_example, address_format)
values
  ('US', 'USA', '840', 'United States',  'USD', 'en-US', '+1',  true,  '^[0-9]{5}(-[0-9]{4})?$', '77064',
     '{"order":["recipient","organization","address_line1","address_line2","locality","administrative_area","postal_code"],"required":["address_line1","locality","administrative_area","postal_code"]}'),
  ('CA', 'CAN', '124', 'Canada',         'CAD', 'en-CA', '+1',  true,  '^[ABCEGHJ-NPRSTVXY][0-9][ABCEGHJ-NPRSTV-Z] ?[0-9][ABCEGHJ-NPRSTV-Z][0-9]$', 'K1A 0B1',
     '{"order":["recipient","organization","address_line1","address_line2","locality","administrative_area","postal_code"],"required":["address_line1","locality","administrative_area","postal_code"]}'),
  ('MX', 'MEX', '484', 'Mexico',         'MXN', 'es-MX', '+52', true,  '^[0-9]{5}$', '06600',
     '{"order":["recipient","organization","address_line1","address_line2","dependent_locality","postal_code","locality","administrative_area"],"required":["address_line1","locality","postal_code"]}'),
  ('GB', 'GBR', '826', 'United Kingdom', 'GBP', 'en-GB', '+44', true,  '^(GIR ?0AA|[A-Z]{1,2}[0-9][A-Z0-9]? ?[0-9][A-Z]{2})$', 'SW1A 1AA',
     '{"order":["recipient","organization","address_line1","address_line2","locality","postal_code"],"required":["address_line1","locality","postal_code"]}'),
  ('IE', 'IRL', '372', 'Ireland',        'EUR', 'en-IE', '+353', false, '^([AC-FHKNPRTV-Y][0-9]{2}|D6W) ?[0-9AC-FHKNPRTV-Y]{4}$', 'D02 X285',
     '{"order":["recipient","organization","address_line1","address_line2","dependent_locality","locality","administrative_area","postal_code"],"required":["address_line1","locality"]}'),
  ('DE', 'DEU', '276', 'Germany',        'EUR', 'de-DE', '+49', true,  '^[0-9]{5}$', '10115',
     '{"order":["recipient","organization","address_line1","address_line2","postal_code","locality"],"required":["address_line1","postal_code","locality"]}'),
  ('AT', 'AUT', '040', 'Austria',        'EUR', 'de-AT', '+43', true,  '^[0-9]{4}$', '1010',
     '{"order":["recipient","organization","address_line1","address_line2","postal_code","locality"],"required":["address_line1","postal_code","locality"]}'),
  ('CH', 'CHE', '756', 'Switzerland',    'CHF', 'de-CH', '+41', true,  '^[0-9]{4}$', '8001',
     '{"order":["recipient","organization","address_line1","address_line2","postal_code","locality"],"required":["address_line1","postal_code","locality"]}'),
  ('FR', 'FRA', '250', 'France',         'EUR', 'fr-FR', '+33', true,  '^[0-9]{5}$', '75008',
     '{"order":["recipient","organization","address_line1","address_line2","postal_code","locality","sorting_code"],"required":["address_line1","postal_code","locality"]}'),
  ('IT', 'ITA', '380', 'Italy',          'EUR', 'it-IT', '+39', true,  '^[0-9]{5}$', '00144',
     '{"order":["recipient","organization","address_line1","address_line2","postal_code","locality","administrative_area"],"required":["address_line1","postal_code","locality","administrative_area"]}'),
  ('ES', 'ESP', '724', 'Spain',          'EUR', 'es-ES', '+34', true,  '^[0-9]{5}$', '28013',
     '{"order":["recipient","organization","address_line1","address_line2","postal_code","locality","administrative_area"],"required":["address_line1","postal_code","locality","administrative_area"]}'),
  ('NL', 'NLD', '528', 'Netherlands',    'EUR', 'nl-NL', '+31', true,  '^[0-9]{4} ?[A-Z]{2}$', '1012 JS',
     '{"order":["recipient","organization","address_line1","address_line2","postal_code","locality"],"required":["address_line1","postal_code","locality"]}'),
  ('PL', 'POL', '616', 'Poland',         'PLN', 'pl-PL', '+48', true,  '^[0-9]{2}-[0-9]{3}$', '00-950',
     '{"order":["recipient","organization","address_line1","address_line2","postal_code","locality"],"required":["address_line1","postal_code","locality"]}'),
  ('AU', 'AUS', '036', 'Australia',      'AUD', 'en-AU', '+61', true,  '^[0-9]{4}$', '2000',
     '{"order":["recipient","organization","address_line1","address_line2","locality","administrative_area","postal_code"],"required":["address_line1","locality","administrative_area","postal_code"]}'),
  ('JP', 'JPN', '392', 'Japan',          'JPY', 'ja-JP', '+81', true,  '^[0-9]{3}-?[0-9]{4}$', '100-0001',
     '{"order":["postal_code","administrative_area","locality","address_line1","address_line2","organization","recipient"],"required":["postal_code","administrative_area","locality","address_line1"]}');

-- eBay marketplace ids (eBay MarketplaceIdEnum). Only EBAY_US is active at launch.
insert into public.marketplaces (id, platform, name, country_code, currency_code, default_locale, site_domain, is_active) values
  ('EBAY_US', 'ebay', 'eBay United States', 'US', 'USD', 'en-US', 'ebay.com',    true),
  ('EBAY_CA', 'ebay', 'eBay Canada',        'CA', 'CAD', 'en-CA', 'ebay.ca',     false),
  ('EBAY_GB', 'ebay', 'eBay UK',            'GB', 'GBP', 'en-GB', 'ebay.co.uk',  false),
  ('EBAY_IE', 'ebay', 'eBay Ireland',       'IE', 'EUR', 'en-IE', 'ebay.ie',     false),
  ('EBAY_DE', 'ebay', 'eBay Germany',       'DE', 'EUR', 'de-DE', 'ebay.de',     false),
  ('EBAY_AT', 'ebay', 'eBay Austria',       'AT', 'EUR', 'de-AT', 'ebay.at',     false),
  ('EBAY_CH', 'ebay', 'eBay Switzerland',   'CH', 'CHF', 'de-CH', 'ebay.ch',     false),
  ('EBAY_FR', 'ebay', 'eBay France',        'FR', 'EUR', 'fr-FR', 'ebay.fr',     false),
  ('EBAY_IT', 'ebay', 'eBay Italy',         'IT', 'EUR', 'it-IT', 'ebay.it',     false),
  ('EBAY_ES', 'ebay', 'eBay Spain',         'ES', 'EUR', 'es-ES', 'ebay.es',     false),
  ('EBAY_NL', 'ebay', 'eBay Netherlands',   'NL', 'EUR', 'nl-NL', 'ebay.nl',     false),
  ('EBAY_PL', 'ebay', 'eBay Poland',        'PL', 'PLN', 'pl-PL', 'ebay.pl',     false),
  ('EBAY_AU', 'ebay', 'eBay Australia',     'AU', 'AUD', 'en-AU', 'ebay.com.au', false);

-- First retailer. No integration authorization exists: all Home Depot prices are
-- user-submitted until an authorized source is approved (decision D3).
insert into public.retailers (slug, name, website_url) values
  ('the-home-depot', 'The Home Depot', 'https://www.homedepot.com');

insert into public.retailer_markets (retailer_id, country_code, currency_code, website_url)
select r.id, m.country_code, m.currency_code, m.website_url
from public.retailers r
cross join (values
  ('US', 'USD', 'https://www.homedepot.com'),
  ('CA', 'CAD', 'https://www.homedepot.ca'),
  ('MX', 'MXN', 'https://www.homedepot.com.mx')
) as m(country_code, currency_code, website_url)
where r.slug = 'the-home-depot';
