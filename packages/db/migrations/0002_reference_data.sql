-- 0002_reference_data.sql
-- Global reference data: currencies, locales, countries, subdivisions, marketplaces,
-- historical FX rates. Readable by everyone; writable only by service_role
-- (migrations, admin tooling, the FX ingestion worker).

-- ---------------------------------------------------------------------------
-- Currencies (ISO 4217)
-- ---------------------------------------------------------------------------
create table public.currencies (
  code          char(3)  primary key check (code ~ '^[A-Z]{3}$'),
  numeric_code  char(3)  not null unique check (numeric_code ~ '^[0-9]{3}$'),
  name          text     not null,
  minor_unit    smallint not null check (minor_unit between 0 and 4), -- decimal places
  symbol        text,
  is_active     boolean  not null default true
);
comment on table public.currencies is 'ISO 4217 currencies. minor_unit = number of decimal places used for *_minor amounts.';

-- ---------------------------------------------------------------------------
-- Locales (BCP 47) — languages supported for UI / content
-- ---------------------------------------------------------------------------
create table public.locales (
  tag              text primary key
                   check (tag ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$'),
  language_code    text not null check (language_code ~ '^[a-z]{2,3}$'),
  english_name     text not null,
  text_direction   text not null default 'ltr' check (text_direction in ('ltr', 'rtl')),
  is_ui_supported  boolean not null default false  -- true once translations ship
);
comment on table public.locales is 'BCP 47 locale tags. UI strings live in i18n catalogs; this table is the list of valid tags.';

-- ---------------------------------------------------------------------------
-- Countries (ISO 3166-1)
-- ---------------------------------------------------------------------------
create table public.countries (
  code                   char(2) primary key check (code ~ '^[A-Z]{2}$'),
  alpha3                 char(3) not null unique check (alpha3 ~ '^[A-Z]{3}$'),
  numeric_code           char(3) not null unique check (numeric_code ~ '^[0-9]{3}$'),
  name                   text    not null,           -- English; localized names come from CLDR in the app
  default_currency_code  char(3) not null references public.currencies (code),
  default_locale         text    references public.locales (tag),
  calling_code           text    check (calling_code ~ '^\+[0-9]{1,4}$'),
  postal_code_required   boolean not null default true,
  postal_code_regex      text,                       -- validated case-insensitively after trimming
  postal_code_example    text,
  -- Ordered list of address fields used for display/validation, following the
  -- Google libaddressinput field model (recipient, organization, address_line1..3,
  -- dependent_locality, locality, administrative_area, postal_code, sorting_code).
  address_format         jsonb   not null default '{}'::jsonb,
  is_active              boolean not null default true
);
comment on column public.countries.postal_code_regex is
  'Format check used by app.is_valid_postal_code(). Not enforced as a hard DB constraint because published postal formats change; the app validates on input.';

-- ISO 3166-2 subdivisions (states, provinces, regions). Loaded from CLDR/ISO data
-- per launch country; addresses may reference them but are not required to.
create table public.country_subdivisions (
  country_code  char(2) not null references public.countries (code),
  code          text    not null check (code ~ '^[A-Z]{2}-[A-Z0-9]{1,3}$'),
  name          text    not null,
  category      text,   -- state, province, region, county ...
  primary key (code),
  unique (country_code, code),
  check (left(code, 2) = country_code)
);

-- ---------------------------------------------------------------------------
-- Marketplaces (sales destinations). One row per marketplace site, e.g. EBAY_US.
-- ---------------------------------------------------------------------------
create table public.marketplaces (
  id              text    primary key check (id ~ '^[A-Z0-9_]+$'),
  platform        text    not null check (platform ~ '^[a-z0-9_]+$'),   -- 'ebay', later 'amazon', ...
  name            text    not null,
  country_code    char(2) not null references public.countries (code),
  currency_code   char(3) not null references public.currencies (code),
  default_locale  text    references public.locales (tag),
  site_domain     text    not null,
  is_active       boolean not null default false  -- activated per launch plan
);
create index marketplaces_country_idx on public.marketplaces (country_code);

-- ---------------------------------------------------------------------------
-- Historical FX rates. 1 unit of base_currency = rate units of quote_currency.
-- Rates are ingested from a named source (e.g. 'ecb' reference rates); never invented.
-- ---------------------------------------------------------------------------
create table public.fx_rates (
  id              bigint generated always as identity primary key,
  source          text           not null check (source ~ '^[a-z0-9_]+$'),
  rate_date       date           not null,
  base_currency   char(3)        not null references public.currencies (code),
  quote_currency  char(3)        not null references public.currencies (code),
  rate            numeric(28,12) not null check (rate > 0),
  fetched_at      timestamptz    not null default now(),
  is_synthetic    boolean        not null default false,
  check (base_currency <> quote_currency),
  unique (source, rate_date, base_currency, quote_currency)
);
create index fx_rates_pair_date_idx on public.fx_rates (base_currency, quote_currency, rate_date desc);
create index fx_rates_quote_date_idx on public.fx_rates (quote_currency, rate_date desc);

create trigger fx_rates_guard_synthetic
  before insert or update on public.fx_rates
  for each row execute function app.guard_synthetic();

-- ---------------------------------------------------------------------------
-- FX lookup
-- Finds the most recent rate on or before p_on (rates are not published on
-- weekends/holidays), no older than p_max_age_days. Tries, in order:
--   direct (from→to), inverse (to→from), cross via a common base (X→from, X→to,
--   same source and date). Returns no row when no rate is available, so callers
--   must handle "unknown" rather than receive a guessed rate.
-- ---------------------------------------------------------------------------
create or replace function app.fx_lookup(
  p_from char(3), p_to char(3), p_on date,
  p_source text default null, p_max_age_days integer default 7
)
returns table (rate numeric, rate_date date, source text, method text)
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_from = p_to then
    return query select 1::numeric, p_on, 'identity'::text, 'identity'::text;
    return;
  end if;

  return query
    select r.rate, r.rate_date, r.source, 'direct'::text
    from public.fx_rates r
    where r.base_currency = p_from and r.quote_currency = p_to
      and r.rate_date <= p_on and r.rate_date >= p_on - p_max_age_days
      and (p_source is null or r.source = p_source)
    order by r.rate_date desc, r.source
    limit 1;
  if found then return; end if;

  return query
    select 1 / r.rate, r.rate_date, r.source, 'inverse'::text
    from public.fx_rates r
    where r.base_currency = p_to and r.quote_currency = p_from
      and r.rate_date <= p_on and r.rate_date >= p_on - p_max_age_days
      and (p_source is null or r.source = p_source)
    order by r.rate_date desc, r.source
    limit 1;
  if found then return; end if;

  return query
    select b.rate / a.rate, a.rate_date, a.source, ('cross:' || a.base_currency)::text
    from public.fx_rates a
    join public.fx_rates b
      on b.base_currency = a.base_currency
     and b.rate_date = a.rate_date
     and b.source = a.source
    where a.quote_currency = p_from and b.quote_currency = p_to
      and a.rate_date <= p_on and a.rate_date >= p_on - p_max_age_days
      and (p_source is null or a.source = p_source)
    order by a.rate_date desc, a.source
    limit 1;
end;
$$;

create or replace function app.fx_rate(p_from char(3), p_to char(3), p_on date, p_source text default null)
returns numeric
language sql
stable
set search_path = ''
as $$
  select rate from app.fx_lookup(p_from, p_to, p_on, p_source)
$$;

-- Converts an integer minor-unit amount between currencies, respecting each
-- currency's minor unit (e.g. USD 2 decimals → JPY 0 decimals). Rounds half away
-- from zero. Returns NULL when no rate is known.
create or replace function app.convert_minor(
  p_amount_minor bigint, p_from char(3), p_to char(3), p_on date, p_source text default null
)
returns bigint
language sql
stable
set search_path = ''
as $$
  select round(
           (p_amount_minor::numeric / power(10::numeric, cf.minor_unit))
           * fx.rate
           * power(10::numeric, ct.minor_unit)
         )::bigint
  from public.currencies cf
  cross join public.currencies ct
  cross join lateral app.fx_lookup(p_from, p_to, p_on, p_source) fx
  where cf.code = p_from and ct.code = p_to
$$;

-- Postal code validation used by the app and by address triggers.
create or replace function app.normalize_postal_code(p_code text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(upper(regexp_replace(btrim(p_code), '\s+', ' ', 'g')), '')
$$;

create or replace function app.is_valid_postal_code(p_country char(2), p_code text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select case
    when c.code is null then false
    when app.normalize_postal_code(p_code) is null then not c.postal_code_required
    when c.postal_code_regex is null then true
    else app.normalize_postal_code(p_code) ~* c.postal_code_regex
  end
  from (select 1) one
  left join public.countries c on c.code = p_country
$$;

-- ---------------------------------------------------------------------------
-- RLS: public read, no client writes.
-- ---------------------------------------------------------------------------
alter table public.currencies           enable row level security;
alter table public.locales              enable row level security;
alter table public.countries            enable row level security;
alter table public.country_subdivisions enable row level security;
alter table public.marketplaces         enable row level security;
alter table public.fx_rates             enable row level security;

create policy currencies_read           on public.currencies           for select to anon, authenticated using (true);
create policy locales_read              on public.locales              for select to anon, authenticated using (true);
create policy countries_read            on public.countries            for select to anon, authenticated using (true);
create policy country_subdivisions_read on public.country_subdivisions for select to anon, authenticated using (true);
create policy marketplaces_read         on public.marketplaces         for select to anon, authenticated using (true);
create policy fx_rates_read             on public.fx_rates             for select to authenticated using (true);

grant select on public.currencies, public.locales, public.countries,
               public.country_subdivisions, public.marketplaces to anon, authenticated;
grant select on public.fx_rates to authenticated;
grant all on public.currencies, public.locales, public.countries, public.country_subdivisions,
             public.marketplaces, public.fx_rates to service_role;

grant execute on function app.fx_lookup(char, char, date, text, integer),
                          app.fx_rate(char, char, date, text),
                          app.convert_minor(bigint, char, char, date, text),
                          app.normalize_postal_code(text),
                          app.is_valid_postal_code(char, text)
  to authenticated, service_role;
