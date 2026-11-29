-- 0004_catalog.sql
-- Retailers, retailer country markets, international addresses, retail locations,
-- integration authorizations (the gate for any automated data source), products,
-- product identifiers (GTIN family + retailer SKUs), localizations, and each
-- business's private product notes.

-- ---------------------------------------------------------------------------
-- Identifier logic (pure, immutable — usable in generated columns and checks)
-- ---------------------------------------------------------------------------
create type public.identifier_type as enum (
  'UPC_A', 'UPC_E', 'EAN_8', 'EAN_13', 'GTIN_12', 'GTIN_13', 'GTIN_14',
  'ISBN_10', 'ISBN_13',
  'RETAILER_SKU',            -- e.g. a retailer's item/Internet number; scoped to retailer + country
  'MPN',                     -- manufacturer part number; not globally unique
  'MARKETPLACE_PRODUCT_ID'   -- e.g. an eBay catalog product id; scoped to marketplace
);

-- GS1 check digit for the body (all digits except the check digit), any length.
create or replace function app.gs1_check_digit(p_body text)
returns integer
language sql
immutable strict
set search_path = ''
as $$
  select (10 - (sum(
            substr(reverse(p_body), i, 1)::integer * case when i % 2 = 1 then 3 else 1 end
          ) % 10)) % 10
  from generate_series(1, length(p_body)) as i
$$;

-- UPC-E (8 digits: number system 0/1, 6 data digits, check) → UPC-A (12 digits).
-- Returns NULL when the input is not a valid UPC-E.
create or replace function app.upce_to_upca(p_value text)
returns text
language plpgsql
immutable strict
set search_path = ''
as $$
declare
  ns char(1); d text; c char(1); body text;
begin
  if p_value !~ '^[01][0-9]{7}$' then
    return null;
  end if;
  ns := substr(p_value, 1, 1);
  d  := substr(p_value, 2, 6);
  c  := substr(p_value, 8, 1);
  case substr(d, 6, 1)
    when '0', '1', '2' then body := ns || substr(d,1,2) || substr(d,6,1) || '0000' || substr(d,3,3);
    when '3'           then body := ns || substr(d,1,3) || '00000' || substr(d,4,2);
    when '4'           then body := ns || substr(d,1,4) || '00000' || substr(d,5,1);
    else                    body := ns || substr(d,1,5) || '0000'  || substr(d,6,1);
  end case;
  if app.gs1_check_digit(body)::text <> c then
    return null;
  end if;
  return body || c;
end;
$$;

-- ISBN-10 → ISBN-13 (978 prefix). Returns NULL when the ISBN-10 is invalid.
create or replace function app.isbn10_to_isbn13(p_value text)
returns text
language plpgsql
immutable strict
set search_path = ''
as $$
declare
  s integer := 0; i integer; ch text; body text;
begin
  if p_value !~ '^[0-9]{9}[0-9X]$' then
    return null;
  end if;
  for i in 1..10 loop
    ch := substr(p_value, i, 1);
    s := s + (11 - i) * case when ch = 'X' then 10 else ch::integer end;
  end loop;
  if s % 11 <> 0 then
    return null;
  end if;
  body := '978' || substr(p_value, 1, 9);
  return body || app.gs1_check_digit(body)::text;
end;
$$;

-- Normalizes any GTIN-family identifier to GTIN-14. NULL = invalid or not a GTIN type.
create or replace function app.to_gtin14(p_type public.identifier_type, p_value text)
returns char(14)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := p_value;
  expected_len integer;
begin
  if p_value is null then
    return null;
  end if;

  if p_type = 'UPC_E' then
    v := app.upce_to_upca(p_value);
    if v is null then return null; end if;
    expected_len := 12;
  elsif p_type = 'ISBN_10' then
    v := app.isbn10_to_isbn13(p_value);
    if v is null then return null; end if;
    expected_len := 13;
  elsif p_type in ('UPC_A', 'GTIN_12') then expected_len := 12;
  elsif p_type in ('EAN_13', 'GTIN_13') then expected_len := 13;
  elsif p_type = 'ISBN_13' then
    if p_value !~ '^97[89]' then return null; end if;
    expected_len := 13;
  elsif p_type = 'EAN_8' then expected_len := 8;
  elsif p_type = 'GTIN_14' then expected_len := 14;
  else
    return null;  -- RETAILER_SKU, MPN, MARKETPLACE_PRODUCT_ID are not GTINs
  end if;

  if v !~ ('^[0-9]{' || expected_len || '}$') then
    return null;
  end if;
  if app.gs1_check_digit(left(v, expected_len - 1))::text <> right(v, 1) then
    return null;
  end if;
  return lpad(v, 14, '0');
end;
$$;

create or replace function app.is_gtin_type(p_type public.identifier_type)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_type in ('UPC_A','UPC_E','EAN_8','EAN_13','GTIN_12','GTIN_13','GTIN_14','ISBN_10','ISBN_13')
$$;

-- GS1 restricted-circulation numbers (in-store / variable-measure / company-internal):
-- GTIN-13 prefixes 020–029, 040–049 and 200–299. These are NOT globally unique, so
-- they may only be matched within a single retailer.
create or replace function app.is_restricted_gtin(p_gtin14 char(14))
returns boolean
language sql
immutable
set search_path = ''
as $$
  -- Positions 2–4 of a GTIN-14 are the GS1 prefix of the contained item, whatever
  -- the packaging indicator in position 1. (RCN-8 prefixes of EAN-8 are not covered.)
  select coalesce(substr(p_gtin14, 2, 3) ~ '^(02[0-9]|04[0-9]|2[0-9]{2})$', false)
$$;

-- ---------------------------------------------------------------------------
-- Retailers and the countries they operate in
-- ---------------------------------------------------------------------------
create table public.retailers (
  id           uuid primary key default gen_random_uuid(),
  slug         text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name         text not null,
  website_url  text check (website_url ~ '^https://'),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create trigger retailers_updated_at before update on public.retailers
  for each row execute function app.set_updated_at();

-- A retailer's operation in one country (Home Depot US, Home Depot CA, ...).
create table public.retailer_markets (
  retailer_id    uuid    not null references public.retailers (id) on delete cascade,
  country_code   char(2) not null references public.countries (code),
  currency_code  char(3) not null references public.currencies (code),
  website_url    text check (website_url ~ '^https://'),
  sku_label      text,     -- what the retailer calls its item number, for UI labels
  sku_regex      text,     -- optional format check for RETAILER_SKU values
  is_active      boolean not null default true,
  primary key (retailer_id, country_code)
);

-- ---------------------------------------------------------------------------
-- International addresses (field model follows Google libaddressinput / CLDR)
-- business_id NULL = shared catalog address (e.g. a retail store); otherwise
-- private to that business.
-- ---------------------------------------------------------------------------
create table public.addresses (
  id                      uuid primary key default gen_random_uuid(),
  business_id             uuid references public.businesses (id) on delete cascade,
  country_code            char(2) not null references public.countries (code),
  recipient               text,
  organization            text,
  address_line1           text,
  address_line2           text,
  address_line3           text,
  dependent_locality      text,   -- neighbourhood / district where used (e.g. KR, CN)
  locality                text,   -- city / town / post town
  administrative_area     text,   -- free-text state / province / prefecture as written
  subdivision_code        text,   -- ISO 3166-2, when known
  postal_code             text check (length(postal_code) <= 20),
  postal_code_normalized  text generated always as (app.normalize_postal_code(postal_code)) stored,
  sorting_code            text,   -- e.g. FR CEDEX
  latitude                numeric(9,6) check (latitude between -90 and 90),
  longitude               numeric(9,6) check (longitude between -180 and 180),
  timezone                public.iana_timezone,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  foreign key (country_code, subdivision_code) references public.country_subdivisions (country_code, code)
);
create index addresses_business_idx on public.addresses (business_id);
create index addresses_country_postal_idx on public.addresses (country_code, postal_code_normalized);
create trigger addresses_updated_at before update on public.addresses
  for each row execute function app.set_updated_at();

-- Hard rule enforced in the DB: a postal code must be present where the country
-- requires one. Format (regex) checks run in the app via app.is_valid_postal_code()
-- because official formats change and a too-strict DB regex would block real addresses.
create or replace function app.check_address()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.postal_code_normalized is null
     and (select postal_code_required from public.countries where code = new.country_code) then
    raise exception 'postal code is required for country %', new.country_code
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
-- Generated columns are computed before AFTER triggers; use a constraint trigger.
create constraint trigger addresses_check
  after insert or update on public.addresses
  for each row execute function app.check_address();

-- ---------------------------------------------------------------------------
-- Retail locations (stores). business_id NULL = shared catalog store (loaded by
-- trusted tooling); otherwise a store a business added privately.
-- ---------------------------------------------------------------------------
create table public.retail_locations (
  id                 uuid primary key default gen_random_uuid(),
  retailer_id        uuid    not null,
  country_code       char(2) not null,
  business_id        uuid references public.businesses (id) on delete cascade,
  external_store_id  text,           -- retailer's own store number, when known
  name               text not null,
  address_id         uuid references public.addresses (id),
  timezone           public.iana_timezone not null,
  phone              text,
  is_active          boolean not null default true,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  foreign key (retailer_id, country_code) references public.retailer_markets (retailer_id, country_code)
);
create unique index retail_locations_catalog_store_uniq
  on public.retail_locations (retailer_id, country_code, external_store_id)
  where business_id is null and external_store_id is not null;
create index retail_locations_business_idx on public.retail_locations (business_id) where business_id is not null;
create index retail_locations_retailer_idx on public.retail_locations (retailer_id, country_code);
create trigger retail_locations_updated_at before update on public.retail_locations
  for each row execute function app.set_updated_at();

-- ---------------------------------------------------------------------------
-- Integration authorizations — the gate for any automated third-party data.
-- An automated source (vendor feed, partner feed, restricted API) may only write
-- data when an 'approved' row with a recorded agreement exists. See 0005 triggers.
-- ---------------------------------------------------------------------------
create type public.authorization_status as enum ('none', 'pending', 'approved', 'revoked');

create table public.integration_authorizations (
  id              uuid primary key default gen_random_uuid(),
  provider        text not null check (provider ~ '^[a-z0-9_]+$'),     -- 'ebay', 'vendor_x', 'homedepot_partner'
  capability      text not null check (capability ~ '^[a-z0-9_]+$'),   -- 'retail_prices', 'sold_data', ...
  retailer_id     uuid references public.retailers (id),
  marketplace_id  text references public.marketplaces (id),
  status          public.authorization_status not null default 'none',
  agreement_ref   text,           -- contract / approval email / developer-program approval id
  approved_by     text,
  approved_at     timestamptz,
  notes           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (status <> 'approved' or (agreement_ref is not null and approved_at is not null))
);
create unique index integration_authorizations_scope_uniq
  on public.integration_authorizations (provider, capability, retailer_id, marketplace_id) nulls not distinct;
create trigger integration_authorizations_updated_at before update on public.integration_authorizations
  for each row execute function app.set_updated_at();

create or replace function app.is_integration_approved(
  p_capability text, p_retailer uuid default null, p_marketplace text default null
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.integration_authorizations a
    where a.capability = p_capability
      and a.status = 'approved'
      and (p_retailer is null or a.retailer_id = p_retailer)
      and (p_marketplace is null or a.marketplace_id = p_marketplace)
  )
$$;

-- ---------------------------------------------------------------------------
-- Products (global canonical catalog)
-- ---------------------------------------------------------------------------
create type public.product_origin as enum ('scan', 'manual', 'marketplace', 'vendor_feed', 'import');

create table public.products (
  id                      uuid primary key default gen_random_uuid(),
  title                   text check (length(title) <= 500),   -- NULL until known; never guessed
  brand                   text,
  manufacturer            text,
  model_number            text,
  category                text,
  description             text,
  image_url               text check (image_url ~ '^https://'),
  attributes              jsonb not null default '{}'::jsonb check (jsonb_typeof(attributes) = 'object'),
  created_via             public.product_origin not null,
  merged_into_product_id  uuid references public.products (id),  -- duplicate resolution
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  check (merged_into_product_id is null or merged_into_product_id <> id)
);
create index products_title_trgm_idx on public.products using gin (title extensions.gin_trgm_ops);
create index products_brand_model_idx on public.products (lower(brand), lower(model_number));
create trigger products_updated_at before update on public.products
  for each row execute function app.set_updated_at();

create table public.product_localizations (
  product_id   uuid not null references public.products (id) on delete cascade,
  locale       text not null references public.locales (tag),
  title        text not null,
  description  text,
  primary key (product_id, locale)
);

-- ---------------------------------------------------------------------------
-- Product identifiers
-- ---------------------------------------------------------------------------
create table public.product_identifiers (
  id                         uuid primary key default gen_random_uuid(),
  product_id                 uuid not null references public.products (id) on delete cascade,
  id_type                    public.identifier_type not null,
  value                      text not null check (length(value) between 1 and 64),
  gtin14                     char(14) generated always as (app.to_gtin14(id_type, value)) stored,
  is_restricted_circulation  boolean generated always as (app.is_restricted_gtin(app.to_gtin14(id_type, value))) stored,
  retailer_id                uuid,
  country_code               char(2) references public.countries (code),
  marketplace_id             text references public.marketplaces (id),
  is_primary                 boolean not null default false,
  created_at                 timestamptz not null default now(),

  -- GTIN-family values must pass check-digit validation.
  constraint product_identifiers_gtin_valid
    check (not app.is_gtin_type(id_type) or gtin14 is not null),
  -- Retailer SKUs are scoped to a retailer's country market.
  constraint product_identifiers_sku_scope
    check (id_type <> 'RETAILER_SKU' or (retailer_id is not null and country_code is not null)),
  constraint product_identifiers_marketplace_scope
    check (id_type <> 'MARKETPLACE_PRODUCT_ID' or marketplace_id is not null),
  -- Restricted-circulation GTINs are only meaningful within one retailer.
  constraint product_identifiers_restricted_scope
    check (not is_restricted_circulation or retailer_id is not null),
  foreign key (retailer_id, country_code) references public.retailer_markets (retailer_id, country_code),

  unique (product_id, id_type, value),

  -- A (globally unique) GTIN belongs to exactly one product. One product may hold
  -- several identifier rows that normalize to the same GTIN-14 (e.g. ISBN-10 and
  -- ISBN-13, or UPC-A and EAN-13 forms of the same number).
  constraint product_identifiers_gtin_one_product
    exclude using gist (gtin14 with =, product_id with <>)
    where (gtin14 is not null and not is_restricted_circulation),
  constraint product_identifiers_restricted_one_product
    exclude using gist (gtin14 with =, retailer_id with =, product_id with <>)
    where (gtin14 is not null and is_restricted_circulation)
);
create index product_identifiers_gtin14_idx on public.product_identifiers (gtin14) where gtin14 is not null;
create index product_identifiers_product_idx on public.product_identifiers (product_id);
create unique index product_identifiers_sku_uniq
  on public.product_identifiers (retailer_id, country_code, upper(value))
  where id_type = 'RETAILER_SKU';
create unique index product_identifiers_marketplace_uniq
  on public.product_identifiers (marketplace_id, value)
  where id_type = 'MARKETPLACE_PRODUCT_ID';
create index product_identifiers_mpn_idx on public.product_identifiers (upper(value)) where id_type = 'MPN';
create unique index product_identifiers_one_primary
  on public.product_identifiers (product_id) where is_primary;

-- Normalize input: GTIN-family values keep only digits (and a trailing X for ISBN-10).
create or replace function app.normalize_identifier()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.value := btrim(new.value);
  if app.is_gtin_type(new.id_type) then
    new.value := regexp_replace(upper(new.value), '[\s\-]', '', 'g');
  end if;
  return new;
end;
$$;
create trigger product_identifiers_normalize
  before insert or update on public.product_identifiers
  for each row execute function app.normalize_identifier();

-- ---------------------------------------------------------------------------
-- A business's private view of a product (notes, tags, its own SKU)
-- ---------------------------------------------------------------------------
create table public.business_products (
  business_id   uuid not null references public.businesses (id) on delete cascade,
  product_id    uuid not null references public.products (id),
  custom_title  text,
  own_sku       text,
  notes         text,
  tags          text[] not null default '{}',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (business_id, product_id)
);
create unique index business_products_own_sku_uniq on public.business_products (business_id, own_sku) where own_sku is not null;
create index business_products_tags_idx on public.business_products using gin (tags);
create trigger business_products_updated_at before update on public.business_products
  for each row execute function app.set_updated_at();

-- ---------------------------------------------------------------------------
-- Product registration (RPC). The catalog is shared, so clients cannot insert or
-- edit it directly; they call this function, which returns the existing product
-- for a known identifier or creates a minimal record. It does not record which
-- business registered the product (sourcing interest is business-confidential).
-- ---------------------------------------------------------------------------
create or replace function public.register_product(
  p_id_type      public.identifier_type,
  p_value        text,
  p_title        text default null,
  p_brand        text default null,
  p_retailer_id  uuid default null,
  p_country      char(2) default null,
  p_created_via  public.product_origin default 'scan'
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_value      text := btrim(p_value);
  v_gtin14     char(14);
  v_restricted boolean;
  v_product    uuid;
begin
  -- Client-facing RPC. Trusted server code (vendor feeds, marketplace imports) writes
  -- to the catalog tables directly as service_role instead of calling this.
  if app.current_user_id() is null then
    raise exception 'authentication required' using errcode = 'insufficient_privilege';
  end if;
  if p_created_via not in ('scan', 'manual') then
    raise exception 'clients may only register scanned or manually entered products'
      using errcode = 'insufficient_privilege';
  end if;

  if app.is_gtin_type(p_id_type) then
    v_value := regexp_replace(upper(v_value), '[\s\-]', '', 'g');
    v_gtin14 := app.to_gtin14(p_id_type, v_value);
    if v_gtin14 is null then
      raise exception 'invalid % value: %', p_id_type, p_value using errcode = 'check_violation';
    end if;
    v_restricted := app.is_restricted_gtin(v_gtin14);

    select pi.product_id into v_product
    from public.product_identifiers pi
    where pi.gtin14 = v_gtin14
      and (not v_restricted or pi.retailer_id = p_retailer_id)
    limit 1;
  elsif p_id_type = 'RETAILER_SKU' then
    select pi.product_id into v_product
    from public.product_identifiers pi
    where pi.id_type = 'RETAILER_SKU'
      and pi.retailer_id = p_retailer_id and pi.country_code = p_country
      and upper(pi.value) = upper(v_value);
  else
    raise exception 'register_product supports GTIN-family identifiers and RETAILER_SKU'
      using errcode = 'invalid_parameter_value';
  end if;

  if v_product is not null then
    return v_product;
  end if;

  insert into public.products (title, brand, created_via)
  values (nullif(btrim(p_title), ''), nullif(btrim(p_brand), ''), p_created_via)
  returning id into v_product;

  insert into public.product_identifiers (product_id, id_type, value, retailer_id, country_code, is_primary)
  values (v_product, p_id_type, v_value,
          case when p_id_type = 'RETAILER_SKU' or v_restricted then p_retailer_id end,
          case when p_id_type = 'RETAILER_SKU' or v_restricted then p_country end,
          true);
  return v_product;
end;
$$;

-- Lookup helper for scanners: any GTIN-family code → product id (or NULL).
create or replace function public.find_product_by_code(
  p_id_type public.identifier_type, p_value text, p_retailer_id uuid default null
)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select pi.product_id
  from public.product_identifiers pi
  where pi.gtin14 = app.to_gtin14(p_id_type, regexp_replace(upper(btrim(p_value)), '[\s\-]', '', 'g'))
    and (not pi.is_restricted_circulation or pi.retailer_id = p_retailer_id)
  limit 1
$$;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.retailers                  enable row level security;
alter table public.retailer_markets           enable row level security;
alter table public.addresses                  enable row level security;
alter table public.retail_locations           enable row level security;
alter table public.integration_authorizations enable row level security;
alter table public.products                   enable row level security;
alter table public.product_localizations      enable row level security;
alter table public.product_identifiers        enable row level security;
alter table public.business_products          enable row level security;

create policy retailers_read        on public.retailers        for select to authenticated using (true);
create policy retailer_markets_read on public.retailer_markets for select to authenticated using (true);
create policy integration_authorizations_read on public.integration_authorizations
  for select to authenticated using (true);
create policy products_read              on public.products              for select to authenticated using (true);
create policy product_localizations_read on public.product_localizations for select to authenticated using (true);
create policy product_identifiers_read   on public.product_identifiers   for select to authenticated using (true);

create policy addresses_select on public.addresses for select to authenticated
  using (business_id is null or app.is_member(business_id));
create policy addresses_insert on public.addresses for insert to authenticated
  with check (business_id is not null and app.has_permission(business_id, 'sourcing.write'));
create policy addresses_update on public.addresses for update to authenticated
  using (business_id is not null and app.has_permission(business_id, 'sourcing.write'))
  with check (business_id is not null and app.has_permission(business_id, 'sourcing.write'));
create policy addresses_delete on public.addresses for delete to authenticated
  using (business_id is not null and app.has_permission(business_id, 'sourcing.write'));

create policy retail_locations_select on public.retail_locations for select to authenticated
  using (business_id is null or app.is_member(business_id));
create policy retail_locations_insert on public.retail_locations for insert to authenticated
  with check (business_id is not null and app.has_permission(business_id, 'sourcing.write'));
create policy retail_locations_update on public.retail_locations for update to authenticated
  using (business_id is not null and app.has_permission(business_id, 'sourcing.write'))
  with check (business_id is not null and app.has_permission(business_id, 'sourcing.write'));
create policy retail_locations_delete on public.retail_locations for delete to authenticated
  using (business_id is not null and app.has_permission(business_id, 'sourcing.write'));

create policy business_products_select on public.business_products for select to authenticated
  using (app.has_permission(business_id, 'sourcing.read'));
create policy business_products_write on public.business_products for all to authenticated
  using (app.has_permission(business_id, 'sourcing.write'))
  with check (app.has_permission(business_id, 'sourcing.write'));

grant select on public.retailers, public.retailer_markets, public.integration_authorizations,
               public.products, public.product_localizations, public.product_identifiers to authenticated;
grant select, insert, update, delete on public.addresses, public.retail_locations, public.business_products to authenticated;
grant all on public.retailers, public.retailer_markets, public.addresses, public.retail_locations,
             public.integration_authorizations, public.products, public.product_localizations,
             public.product_identifiers, public.business_products to service_role;

revoke execute on function public.register_product(public.identifier_type, text, text, text, uuid, char, public.product_origin) from public;
revoke execute on function public.find_product_by_code(public.identifier_type, text, uuid) from public;
grant execute on function public.register_product(public.identifier_type, text, text, text, uuid, char, public.product_origin) to authenticated, service_role;
grant execute on function public.find_product_by_code(public.identifier_type, text, uuid) to authenticated, service_role;
grant execute on function app.gs1_check_digit(text), app.upce_to_upca(text), app.isbn10_to_isbn13(text),
                          app.to_gtin14(public.identifier_type, text), app.is_gtin_type(public.identifier_type),
                          app.is_restricted_gtin(char), app.is_integration_approved(text, uuid, text)
  to authenticated, service_role;
