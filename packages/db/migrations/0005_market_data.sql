-- 0005_market_data.sql
-- Observed market data, each row with provenance:
--   * product_prices                  – retail shelf/online prices (user-submitted first)
--   * marketplace_listings            – active competitor listings observed via API
--   * marketplace_listing_stats       – aggregated comps per product × marketplace
--   * marketplace_sales_observations  – sold prices (restricted sources are gated)

create type public.stock_status     as enum ('in_stock', 'limited', 'out_of_stock', 'unknown');
create type public.price_type       as enum ('regular', 'sale', 'clearance', 'member', 'unknown');
create type public.price_source     as enum ('user_submitted', 'receipt', 'import', 'vendor_feed', 'partner_feed');
create type public.item_condition   as enum ('new', 'open_box', 'refurbished', 'used', 'for_parts', 'unknown');
create type public.listing_format   as enum ('fixed_price', 'auction', 'unknown');
create type public.shipping_type    as enum ('free', 'fixed', 'calculated', 'local_pickup', 'unknown');
create type public.listing_status   as enum ('active', 'ended', 'unknown');
create type public.sold_data_source as enum ('ebay_marketplace_insights', 'user_reported', 'own_sale');

-- ---------------------------------------------------------------------------
-- Retail prices
-- business_id NOT NULL → private observation by that business (user-submitted,
--   receipt, import). Never shared with other tenants.
-- business_id NULL     → feed from an *approved* vendor/partner integration.
-- Stock defaults to 'unknown'; quantity_seen is what a person saw, not live inventory.
-- ---------------------------------------------------------------------------
create table public.product_prices (
  id                            uuid primary key default gen_random_uuid(),
  business_id                   uuid references public.businesses (id) on delete cascade,
  product_id                    uuid    not null references public.products (id),
  retailer_id                   uuid    not null,
  country_code                  char(2) not null,
  retail_location_id            uuid references public.retail_locations (id),
  currency_code                 char(3) not null references public.currencies (code),
  price_minor                   public.money_minor not null check (price_minor >= 0),
  regular_price_minor           public.money_minor check (regular_price_minor >= 0),
  price_type                    public.price_type   not null default 'unknown',
  stock_status                  public.stock_status not null default 'unknown',
  quantity_seen                 integer check (quantity_seen >= 0),
  source_type                   public.price_source not null,
  source_ref                    text,       -- receipt id, import batch, feed record id
  integration_authorization_id  uuid references public.integration_authorizations (id),
  submitted_by                  uuid references public.users (id),
  observed_at                   timestamptz not null,
  notes                         text check (length(notes) <= 2000),
  is_synthetic                  boolean not null default false,
  created_at                    timestamptz not null default now(),
  foreign key (retailer_id, country_code) references public.retailer_markets (retailer_id, country_code),
  constraint product_prices_provenance check (
    case
      when source_type in ('user_submitted', 'receipt', 'import')
        then business_id is not null and submitted_by is not null and integration_authorization_id is null
      else business_id is null and integration_authorization_id is not null
    end
  )
);
create index product_prices_product_time_idx  on public.product_prices (product_id, observed_at desc);
create index product_prices_business_time_idx on public.product_prices (business_id, observed_at desc) where business_id is not null;
create index product_prices_location_time_idx on public.product_prices (retail_location_id, observed_at desc) where retail_location_id is not null;
create index product_prices_market_time_idx   on public.product_prices (retailer_id, country_code, observed_at desc);

create or replace function app.check_product_price()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_loc record;
  v_market_currency char(3);
begin
  if new.observed_at > now() + interval '5 minutes' then
    raise exception 'observed_at cannot be in the future' using errcode = 'check_violation';
  end if;

  select currency_code into v_market_currency
  from public.retailer_markets where retailer_id = new.retailer_id and country_code = new.country_code;
  if new.currency_code <> v_market_currency then
    raise exception 'price currency % does not match retailer market currency %', new.currency_code, v_market_currency
      using errcode = 'check_violation';
  end if;

  if new.retail_location_id is not null then
    select retailer_id, country_code, business_id into v_loc
    from public.retail_locations where id = new.retail_location_id;
    if v_loc.retailer_id <> new.retailer_id or v_loc.country_code <> new.country_code then
      raise exception 'retail location does not belong to this retailer market' using errcode = 'check_violation';
    end if;
    if v_loc.business_id is not null and v_loc.business_id is distinct from new.business_id then
      raise exception 'retail location belongs to another business' using errcode = 'check_violation';
    end if;
  end if;

  -- Authorization gate for automated sources.
  if new.source_type in ('vendor_feed', 'partner_feed') then
    if not exists (
      select 1 from public.integration_authorizations a
      where a.id = new.integration_authorization_id
        and a.status = 'approved'
        and a.capability = 'retail_prices'
        and a.retailer_id = new.retailer_id
    ) then
      raise exception 'automated retail prices require an approved retail_prices integration for this retailer'
        using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end;
$$;
create trigger product_prices_check before insert or update on public.product_prices
  for each row execute function app.check_product_price();
create trigger product_prices_guard_synthetic before insert or update on public.product_prices
  for each row execute function app.guard_synthetic();

-- ---------------------------------------------------------------------------
-- Observed marketplace listings (global cache of public listing data).
-- Retention is bounded by expires_at to respect marketplace API terms; seller
-- identity is stored only as a hash.
-- ---------------------------------------------------------------------------
create table public.marketplace_listings (
  id                     uuid primary key default gen_random_uuid(),
  marketplace_id         text not null references public.marketplaces (id),
  external_listing_id    text not null,
  product_id             uuid references public.products (id),
  title                  text,
  condition              public.item_condition not null default 'unknown',
  listing_format         public.listing_format not null default 'unknown',
  currency_code          char(3) not null references public.currencies (code),
  price_minor            public.money_minor not null check (price_minor >= 0),
  shipping_type          public.shipping_type not null default 'unknown',
  shipping_minor         public.money_minor check (shipping_minor >= 0),  -- NULL = unknown / calculated
  quantity_available     integer check (quantity_available >= 0),
  seller_ref_hash        text check (seller_ref_hash ~ '^[0-9a-f]{64}$'),
  seller_feedback_score  integer,
  item_country_code      char(2) references public.countries (code),
  listing_status         public.listing_status not null default 'active',
  source                 text not null check (source ~ '^[a-z0-9_]+$'),   -- 'ebay_browse'
  first_seen_at          timestamptz not null default now(),
  last_seen_at           timestamptz not null default now(),
  expires_at             timestamptz not null,
  is_synthetic           boolean not null default false,
  unique (marketplace_id, external_listing_id),
  check (last_seen_at >= first_seen_at),
  check (shipping_type <> 'free' or coalesce(shipping_minor, 0) = 0)
);
create index marketplace_listings_product_idx on public.marketplace_listings (product_id, marketplace_id, listing_status);
create index marketplace_listings_expiry_idx  on public.marketplace_listings (expires_at);
create trigger marketplace_listings_guard_synthetic before insert or update on public.marketplace_listings
  for each row execute function app.guard_synthetic();

-- Aggregated comps, computed from observed listings or sold observations.
create table public.marketplace_listing_stats (
  id                 uuid primary key default gen_random_uuid(),
  product_id         uuid not null references public.products (id),
  marketplace_id     text not null references public.marketplaces (id),
  basis              text not null check (basis in ('active_listings', 'sold_observations')),
  condition          public.item_condition not null default 'unknown',  -- 'unknown' = all conditions
  currency_code      char(3) not null references public.currencies (code),
  sample_size        integer not null check (sample_size >= 0),
  seller_count       integer check (seller_count >= 0),
  price_min_minor    public.money_minor,
  price_p25_minor    public.money_minor,
  price_median_minor public.money_minor,
  price_p75_minor    public.money_minor,
  price_max_minor    public.money_minor,
  window_start       timestamptz,
  window_end         timestamptz,
  computed_at        timestamptz not null default now(),
  source             text not null,
  is_synthetic       boolean not null default false,
  check (sample_size > 0 or price_median_minor is null),
  check (price_min_minor <= price_median_minor and price_median_minor <= price_max_minor)
);
create index marketplace_listing_stats_lookup_idx
  on public.marketplace_listing_stats (product_id, marketplace_id, basis, computed_at desc);
create trigger marketplace_listing_stats_guard_synthetic before insert or update on public.marketplace_listing_stats
  for each row execute function app.guard_synthetic();

-- ---------------------------------------------------------------------------
-- Sold-price observations
--  * ebay_marketplace_insights – restricted API; requires an approved
--    'sold_data' authorization for the marketplace. Global (business_id NULL).
--  * user_reported             – a business recorded a sold price it saw. Private.
--  * own_sale                  – derived from the business's own sales. Private.
-- ---------------------------------------------------------------------------
create table public.marketplace_sales_observations (
  id                            uuid primary key default gen_random_uuid(),
  business_id                   uuid references public.businesses (id) on delete cascade,
  marketplace_id                text not null references public.marketplaces (id),
  product_id                    uuid references public.products (id),
  external_listing_id           text,
  condition                     public.item_condition not null default 'unknown',
  currency_code                 char(3) not null references public.currencies (code),
  sold_price_minor              public.money_minor not null check (sold_price_minor >= 0),
  shipping_minor                public.money_minor check (shipping_minor >= 0),
  quantity                      integer not null default 1 check (quantity > 0),
  sold_at                       timestamptz not null,
  source                        public.sold_data_source not null,
  source_ref                    text,
  integration_authorization_id  uuid references public.integration_authorizations (id),
  sale_id                       uuid,   -- FK added in 0006 (own_sale)
  reported_by                   uuid references public.users (id),
  is_synthetic                  boolean not null default false,
  created_at                    timestamptz not null default now(),
  constraint sales_observations_provenance check (
    case source
      when 'ebay_marketplace_insights' then business_id is null and integration_authorization_id is not null
      when 'user_reported' then business_id is not null and reported_by is not null
      when 'own_sale' then business_id is not null and sale_id is not null
    end
  )
);
create index sales_observations_product_idx  on public.marketplace_sales_observations (product_id, marketplace_id, sold_at desc);
create index sales_observations_business_idx on public.marketplace_sales_observations (business_id, sold_at desc) where business_id is not null;
create unique index sales_observations_insights_uniq
  on public.marketplace_sales_observations (marketplace_id, source_ref)
  where source = 'ebay_marketplace_insights';

create or replace function app.check_sales_observation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.sold_at > now() + interval '5 minutes' then
    raise exception 'sold_at cannot be in the future' using errcode = 'check_violation';
  end if;
  if new.source = 'ebay_marketplace_insights' and not exists (
    select 1 from public.integration_authorizations a
    where a.id = new.integration_authorization_id
      and a.status = 'approved'
      and a.capability = 'sold_data'
      and a.marketplace_id = new.marketplace_id
  ) then
    raise exception 'sold data from Marketplace Insights requires an approved sold_data authorization for %', new.marketplace_id
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
create trigger sales_observations_check before insert or update on public.marketplace_sales_observations
  for each row execute function app.check_sales_observation();
create trigger sales_observations_guard_synthetic before insert or update on public.marketplace_sales_observations
  for each row execute function app.guard_synthetic();

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.product_prices                 enable row level security;
alter table public.marketplace_listings           enable row level security;
alter table public.marketplace_listing_stats      enable row level security;
alter table public.marketplace_sales_observations enable row level security;

create policy product_prices_select on public.product_prices for select to authenticated
  using (business_id is null or app.has_permission(business_id, 'sourcing.read'));
create policy product_prices_insert on public.product_prices for insert to authenticated
  with check (
    business_id is not null
    and source_type in ('user_submitted', 'receipt', 'import')
    and submitted_by = app.current_user_id()
    and app.has_permission(business_id, 'sourcing.write')
  );
create policy product_prices_update on public.product_prices for update to authenticated
  using (business_id is not null and app.has_permission(business_id, 'sourcing.write'))
  with check (business_id is not null and source_type in ('user_submitted', 'receipt', 'import')
              and app.has_permission(business_id, 'sourcing.write'));
create policy product_prices_delete on public.product_prices for delete to authenticated
  using (business_id is not null and app.has_permission(business_id, 'sourcing.write'));

create policy marketplace_listings_read      on public.marketplace_listings      for select to authenticated using (true);
create policy marketplace_listing_stats_read on public.marketplace_listing_stats for select to authenticated using (true);

create policy sales_observations_select on public.marketplace_sales_observations for select to authenticated
  using (business_id is null or app.has_permission(business_id, 'sourcing.read'));
create policy sales_observations_insert on public.marketplace_sales_observations for insert to authenticated
  with check (
    business_id is not null
    and ((source = 'user_reported' and reported_by = app.current_user_id()
          and app.has_permission(business_id, 'sourcing.write'))
      or (source = 'own_sale' and app.has_permission(business_id, 'sales.write')))
  );
create policy sales_observations_delete on public.marketplace_sales_observations for delete to authenticated
  using (business_id is not null and app.has_permission(business_id, 'sourcing.write'));

grant select, insert, delete on public.product_prices to authenticated;
grant update (retail_location_id, price_minor, regular_price_minor, price_type, stock_status,
              quantity_seen, source_ref, observed_at, notes) on public.product_prices to authenticated;
grant select on public.marketplace_listings, public.marketplace_listing_stats to authenticated;
grant select, insert, delete on public.marketplace_sales_observations to authenticated;
grant all on public.product_prices, public.marketplace_listings, public.marketplace_listing_stats,
             public.marketplace_sales_observations to service_role;
