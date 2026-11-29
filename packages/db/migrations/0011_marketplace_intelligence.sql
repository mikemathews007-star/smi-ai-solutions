-- 0011_marketplace_intelligence.sql
-- Marketplace intelligence (packages/marketplace). Keeps four kinds of price
-- strictly apart:
--   1. ACTIVE ASKING prices     → marketplace_listings / marketplace_listing_stats (basis 'active_listings')
--   2. COMPLETED SALE prices    → marketplace_sales_observations (only from an authorized source or the user)
--   3. ESTIMATED RESALE prices  → computed on read, never stored as observed data
--   4. ACTUAL USER SALES        → sales / sale_lines (the business's own records)

-- ---------------------------------------------------------------------------
-- Observed listings: the detail needed for condition, shipping and competition
-- ---------------------------------------------------------------------------
alter table public.marketplace_listings
  add column condition_id          text,                   -- marketplace's own condition code, kept verbatim
  add column buying_options        text[] not null default '{}',
  add column bid_count             integer check (bid_count >= 0),
  add column watch_count           integer check (watch_count >= 0),
  add column estimated_sold_quantity integer check (estimated_sold_quantity >= 0),  -- marketplace estimate, may be approximate
  add column seller_account_type   text,
  add column seller_feedback_percentage numeric(5,2) check (seller_feedback_percentage between 0 and 100),
  add column shipping_cost_type    text,
  add column item_web_url          text check (item_web_url ~ '^https://'),
  add column item_created_at       timestamptz,
  add column item_ends_at          timestamptz,
  -- How the listing was tied to a product: by barcode, by catalog id, or an
  -- unverified keyword hit (never used for price statistics).
  add column match_method          text check (match_method in ('gtin', 'epid', 'keyword'));

alter table public.marketplace_listings
  add constraint marketplace_listings_keyword_unmatched
  check (match_method is distinct from 'keyword' or product_id is null);

-- ---------------------------------------------------------------------------
-- Snapshots of listing statistics (the price history of the market)
-- ---------------------------------------------------------------------------
alter table public.marketplace_listing_stats
  add column match_method            text check (match_method in ('gtin', 'epid')),
  add column total_listings          integer check (total_listings >= 0),   -- marketplace-reported total, not just the sample
  add column total_median_minor      public.money_minor,                    -- item + shipping, where shipping is known
  add column shipping_known_count    integer check (shipping_known_count >= 0),
  add column free_shipping_count     integer check (free_shipping_count >= 0),
  add column auction_count           integer check (auction_count >= 0),
  add column top_seller_share_bps    public.basis_points check (top_seller_share_bps between 0 and 10000),
  add column watch_count_total       integer check (watch_count_total >= 0),
  add column sold_quantity_total     integer check (sold_quantity_total >= 0),
  add column window_days             integer check (window_days > 0);

create index marketplace_listing_stats_history_idx
  on public.marketplace_listing_stats (product_id, marketplace_id, computed_at desc);

-- ---------------------------------------------------------------------------
-- Completed sales: what kind of fact each row is
-- ---------------------------------------------------------------------------
alter table public.marketplace_sales_observations
  add column observation_kind text not null default 'transaction'
    check (observation_kind in ('transaction', 'listing_last_sale')),
  add column total_sold_quantity integer check (total_sold_quantity >= 0),
  add column window_days integer check (window_days > 0);
comment on column public.marketplace_sales_observations.observation_kind is
  'transaction = one sale; listing_last_sale = the most recent sale of a listing plus its total sold quantity in a window (e.g. eBay Marketplace Insights). The latter is not a full transaction history.';

-- ---------------------------------------------------------------------------
-- Fee settings per business and marketplace (user-entered estimates)
-- ---------------------------------------------------------------------------
create table public.business_fee_profiles (
  business_id             uuid not null references public.businesses (id) on delete cascade,
  marketplace_id          text not null references public.marketplaces (id),
  currency_code           char(3) not null references public.currencies (code),
  final_value_fee_bps     public.basis_points not null check (final_value_fee_bps between 0 and 5000),
  per_order_fee_minor     public.money_minor not null default 0 check (per_order_fee_minor >= 0),
  promoted_listing_bps    public.basis_points not null default 0 check (promoted_listing_bps between 0 and 10000),
  other_fee_bps           public.basis_points not null default 0 check (other_fee_bps between 0 and 5000),
  fee_applies_to_shipping boolean not null default true,
  source_note             text check (length(source_note) <= 500),
  updated_by              uuid references public.users (id),
  updated_at              timestamptz not null default now(),
  primary key (business_id, marketplace_id)
);
create trigger business_fee_profiles_updated_at before update on public.business_fee_profiles
  for each row execute function app.set_updated_at();

alter table public.business_fee_profiles enable row level security;
create policy business_fee_profiles_select on public.business_fee_profiles for select to authenticated
  using (app.has_permission(business_id, 'sourcing.read'));
create policy business_fee_profiles_write on public.business_fee_profiles for all to authenticated
  using (app.has_permission(business_id, 'business.update'))
  with check (app.has_permission(business_id, 'business.update'));
grant select, insert, update, delete on public.business_fee_profiles to authenticated;
grant all on public.business_fee_profiles to service_role;

-- ---------------------------------------------------------------------------
-- marketplace_writer: a narrow role for server code that stores marketplace
-- API results in the shared cache. It cannot read or write any tenant data.
-- The web server switches to it only for that write; browsers never can.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'marketplace_writer') then
    create role marketplace_writer nologin noinherit;
  end if;
end
$$;
grant usage on schema public, app, extensions to marketplace_writer;
grant select, insert, update on public.marketplace_listings, public.marketplace_listing_stats to marketplace_writer;
grant select on public.products, public.product_identifiers, public.marketplaces, public.currencies, public.countries,
               public.integration_authorizations to marketplace_writer;
grant insert on public.marketplace_sales_observations to marketplace_writer;
grant select, insert on public.integration_logs to marketplace_writer;
grant execute on function app.current_user_id(), app.guard_synthetic(), app.is_valid_timezone(text) to marketplace_writer;

create policy marketplace_listings_writer on public.marketplace_listings for all to marketplace_writer using (true) with check (true);
create policy marketplace_listing_stats_writer on public.marketplace_listing_stats for all to marketplace_writer using (true) with check (true);
-- The writer may store only authorized, global sold observations (the trigger
-- from 0005 still requires an approved sold_data authorization).
create policy sales_observations_writer on public.marketplace_sales_observations for insert to marketplace_writer
  with check (business_id is null and source = 'ebay_marketplace_insights');
create policy integration_logs_writer_insert on public.integration_logs for insert to marketplace_writer with check (true);
create policy integration_logs_writer_select on public.integration_logs for select to marketplace_writer using (true);
create policy products_writer_select on public.products for select to marketplace_writer using (true);
create policy product_identifiers_writer_select on public.product_identifiers for select to marketplace_writer using (true);
create policy marketplaces_writer_select on public.marketplaces for select to marketplace_writer using (true);
create policy currencies_writer_select on public.currencies for select to marketplace_writer using (true);
create policy countries_writer_select on public.countries for select to marketplace_writer using (true);
create policy integration_authorizations_writer_select on public.integration_authorizations for select to marketplace_writer using (true);
