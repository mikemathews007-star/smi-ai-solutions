-- 0006_operations.sql
-- Business operations: sourcing opportunities, watchlists, purchases, inventory
-- (with an immutable movement ledger), the business's own marketplace listings,
-- sales, expenses. Every money row snapshots the FX rate into the business's base
-- currency at transaction time, so historical reports never change when rates move.
--
-- Tenant consistency: child rows carry business_id and use composite foreign keys
-- (parent_id, business_id) → parent (id, business_id). A row can therefore never
-- reference another tenant's parent, even if its UUID is known (FK checks bypass RLS).

create type public.opportunity_status as enum ('new', 'watching', 'purchased', 'dismissed', 'expired');
create type public.sale_price_basis   as enum ('active_listings_median', 'sold_median', 'user_estimate', 'other');
create type public.movement_reason    as enum ('received', 'sold', 'returned', 'adjusted', 'written_off', 'transferred');
create type public.sales_channel      as enum ('marketplace', 'local', 'wholesale', 'other');
create type public.own_listing_status as enum ('draft', 'active', 'ended', 'sold_out');
create type public.record_source      as enum ('manual', 'import', 'ebay_sync');
create type public.expense_category   as enum (
  'shipping_supplies', 'postage', 'mileage', 'storage', 'software', 'subscription_fees',
  'marketplace_fees_other', 'advertising', 'equipment', 'travel', 'professional_services', 'other'
);

-- ---------------------------------------------------------------------------
-- FX helpers
-- ---------------------------------------------------------------------------

-- Converts using an explicit rate, respecting each currency's minor unit.
create or replace function app.apply_rate_minor(p_amount bigint, p_from char(3), p_to char(3), p_rate numeric)
returns bigint
language sql
stable
set search_path = ''
as $$
  select case when p_amount is null or p_rate is null then null else
    round((p_amount::numeric / power(10::numeric, cf.minor_unit)) * p_rate * power(10::numeric, ct.minor_unit))::bigint
  end
  from public.currencies cf, public.currencies ct
  where cf.code = p_from and ct.code = p_to
$$;

-- Generic BEFORE trigger: snapshots base currency, FX rate and the base-currency
-- amount. Arguments: (date_column, 'date' | 'timestamp', amount_column, base_amount_column).
--  * The business's base currency is always taken from the business (not the client).
--  * A client-supplied fx_rate_to_base (e.g. the card's actual conversion) is kept and
--    labelled 'user_supplied'; otherwise the rate is looked up for the transaction's
--    local business date. If no rate is known, rate and base amount stay NULL
--    ("unknown") — a rate is never guessed.
create or replace function app.snapshot_fx()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  j          jsonb := to_jsonb(new);
  v_biz      record;
  v_date     date;
  v_currency char(3) := j ->> 'currency_code';
  v_rate     numeric := (j ->> 'fx_rate_to_base')::numeric;
  v_rdate    date    := (j ->> 'fx_rate_date')::date;
  v_source   text    := j ->> 'fx_source';
  v_fx       record;
begin
  select base_currency, timezone into v_biz from public.businesses where id = (j ->> 'business_id')::uuid;

  if tg_argv[1] = 'date' then
    v_date := (j ->> tg_argv[0])::date;
  else
    v_date := ((j ->> tg_argv[0])::timestamptz at time zone v_biz.timezone)::date;
  end if;

  -- On update, a looked-up rate is refreshed when currency or date changed.
  if tg_op = 'UPDATE' and coalesce(v_source, '') <> 'user_supplied'
     and (v_currency is distinct from old.currency_code
          or (to_jsonb(old) ->> tg_argv[0]) is distinct from (j ->> tg_argv[0])
          or v_biz.base_currency is distinct from old.base_currency) then
    v_rate := null;
  end if;

  if v_rate is not null and tg_op = 'INSERT' and v_source is null then
    v_source := 'user_supplied';
  end if;
  -- A rate edited by the client is the client's rate, whatever it replaced.
  if tg_op = 'UPDATE' and v_rate is not null
     and v_rate is distinct from old.fx_rate_to_base
     and v_source is not distinct from old.fx_source then
    v_source := 'user_supplied';
  end if;

  if v_rate is null then
    select * into v_fx from app.fx_lookup(v_currency, v_biz.base_currency, v_date);
    v_rate := v_fx.rate; v_rdate := v_fx.rate_date; v_source := v_fx.source;
  end if;

  new := jsonb_populate_record(new, jsonb_build_object(
    'base_currency',   v_biz.base_currency,
    'fx_rate_to_base', v_rate,
    'fx_rate_date',    case when v_rate is null then null else coalesce(v_rdate, v_date) end,
    'fx_source',       case when v_rate is null then null else v_source end,
    tg_argv[3],        app.apply_rate_minor((j ->> tg_argv[2])::bigint, v_currency, v_biz.base_currency, v_rate)
  ));
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Sourcing opportunities (sourcing country → sales destination)
-- All estimates; inputs, fee schedule and FX used are recorded for reproducibility.
-- ---------------------------------------------------------------------------
create table public.sourcing_opportunities (
  id                          uuid primary key default gen_random_uuid(),
  business_id                 uuid not null references public.businesses (id) on delete cascade,
  product_id                  uuid not null references public.products (id),
  -- source side
  source_country              char(2) not null references public.countries (code),
  source_retailer_id          uuid references public.retailers (id),
  source_location_id          uuid references public.retail_locations (id),
  source_price_id             uuid references public.product_prices (id) on delete set null,
  buy_currency                char(3) not null references public.currencies (code),
  buy_price_minor             public.money_minor not null check (buy_price_minor >= 0),
  -- destination side
  destination_marketplace_id  text references public.marketplaces (id),
  destination_country         char(2) not null references public.countries (code),
  sale_currency               char(3) not null references public.currencies (code),
  expected_sale_price_minor   public.money_minor not null check (expected_sale_price_minor >= 0),
  sale_price_basis            public.sale_price_basis not null,
  comps_stats_id              uuid references public.marketplace_listing_stats (id) on delete set null,
  -- estimates in sale currency
  est_marketplace_fees_minor  public.money_minor not null default 0 check (est_marketplace_fees_minor >= 0),
  est_payment_fees_minor      public.money_minor not null default 0 check (est_payment_fees_minor >= 0),
  est_shipping_minor          public.money_minor not null default 0 check (est_shipping_minor >= 0),
  est_other_costs_minor       public.money_minor not null default 0 check (est_other_costs_minor >= 0),
  -- normalized to the business base currency
  base_currency               char(3) not null references public.currencies (code),
  fx_buy_to_base              numeric(28,12) not null check (fx_buy_to_base > 0),
  fx_sale_to_base             numeric(28,12) not null check (fx_sale_to_base > 0),
  fx_rate_date                date not null,
  est_total_cost_base_minor   public.money_minor not null check (est_total_cost_base_minor >= 0),
  est_net_proceeds_base_minor public.money_minor not null,
  est_profit_base_minor       public.money_minor generated always as (est_net_proceeds_base_minor - est_total_cost_base_minor) stored,
  margin_bps                  public.basis_points generated always as (
                                case when est_net_proceeds_base_minor > 0
                                  then ((est_net_proceeds_base_minor - est_total_cost_base_minor) * 10000 / est_net_proceeds_base_minor)::integer
                                end) stored,
  roi_bps                     public.basis_points generated always as (
                                case when est_total_cost_base_minor > 0
                                  then ((est_net_proceeds_base_minor - est_total_cost_base_minor) * 10000 / est_total_cost_base_minor)::integer
                                end) stored,
  fee_schedule_ref            text,          -- e.g. 'EBAY_US@2026-10-01'
  calc_version                text not null, -- profit-engine version
  inputs                      jsonb not null default '{}'::jsonb,
  status                      public.opportunity_status not null default 'new',
  assigned_to                 uuid references public.users (id),
  notes                       text,
  expires_at                  timestamptz,
  created_by                  uuid references public.users (id),
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now(),
  check (buy_currency <> base_currency or fx_buy_to_base = 1),
  check (sale_currency <> base_currency or fx_sale_to_base = 1)
);
create index sourcing_opportunities_feed_idx
  on public.sourcing_opportunities (business_id, est_profit_base_minor desc)
  where status in ('new', 'watching');
create index sourcing_opportunities_status_idx on public.sourcing_opportunities (business_id, status, created_at desc);
create index sourcing_opportunities_product_idx on public.sourcing_opportunities (business_id, product_id);
create trigger sourcing_opportunities_updated_at before update on public.sourcing_opportunities
  for each row execute function app.set_updated_at();

-- References to nullable-global rows (prices, locations) must be global or the same tenant.
create or replace function app.check_opportunity_refs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.source_price_id is not null and exists (
       select 1 from public.product_prices p
       where p.id = new.source_price_id and p.business_id is not null and p.business_id <> new.business_id) then
    raise exception 'source price belongs to another business' using errcode = 'insufficient_privilege';
  end if;
  if new.source_location_id is not null and exists (
       select 1 from public.retail_locations l
       where l.id = new.source_location_id and l.business_id is not null and l.business_id <> new.business_id) then
    raise exception 'source location belongs to another business' using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
create trigger sourcing_opportunities_refs before insert or update on public.sourcing_opportunities
  for each row execute function app.check_opportunity_refs();

-- ---------------------------------------------------------------------------
-- Watchlists
-- ---------------------------------------------------------------------------
create table public.watchlists (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses (id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 120),
  description  text,
  created_by   uuid references public.users (id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (business_id, name),
  unique (id, business_id)
);
create trigger watchlists_updated_at before update on public.watchlists
  for each row execute function app.set_updated_at();

create table public.watchlist_items (
  id                      uuid primary key default gen_random_uuid(),
  watchlist_id            uuid not null,
  business_id             uuid not null,
  product_id              uuid not null references public.products (id),
  marketplace_id          text references public.marketplaces (id),
  retailer_id             uuid references public.retailers (id),
  country_code            char(2) references public.countries (code),
  target_currency         char(3) references public.currencies (code),
  target_buy_price_minor  public.money_minor check (target_buy_price_minor >= 0),
  min_margin_bps          public.basis_points,
  min_roi_bps             public.basis_points,
  alerts_enabled          boolean not null default true,
  notes                   text,
  created_by              uuid references public.users (id),
  created_at              timestamptz not null default now(),
  foreign key (watchlist_id, business_id) references public.watchlists (id, business_id) on delete cascade,
  check ((target_buy_price_minor is null) = (target_currency is null))
);
create unique index watchlist_items_uniq
  on public.watchlist_items (watchlist_id, product_id, marketplace_id, retailer_id, country_code) nulls not distinct;
create index watchlist_items_product_idx on public.watchlist_items (product_id) where alerts_enabled;
create index watchlist_items_business_idx on public.watchlist_items (business_id);

-- ---------------------------------------------------------------------------
-- Purchases
-- ---------------------------------------------------------------------------
create table public.purchases (
  id                  uuid primary key default gen_random_uuid(),
  business_id         uuid not null references public.businesses (id) on delete cascade,
  retailer_id         uuid references public.retailers (id),
  retail_location_id  uuid references public.retail_locations (id),
  country_code        char(2) not null references public.countries (code),   -- sourcing country
  purchased_at        timestamptz not null,
  currency_code       char(3) not null references public.currencies (code),
  subtotal_minor      public.money_minor not null check (subtotal_minor >= 0),
  tax_minor           public.money_minor not null default 0 check (tax_minor >= 0),
  shipping_minor      public.money_minor not null default 0 check (shipping_minor >= 0),
  discount_minor      public.money_minor not null default 0 check (discount_minor >= 0),
  total_minor         public.money_minor not null default 0,        -- set by trigger
  base_currency       char(3) references public.currencies (code),  -- set by trigger
  fx_rate_to_base     numeric(28,12) check (fx_rate_to_base > 0),
  fx_rate_date        date,
  fx_source           text,
  total_base_minor    public.money_minor,
  order_ref           text,
  payment_method      text check (length(payment_method) <= 50),  -- label only, e.g. 'card' — never card numbers
  receipt_path        text,                                       -- object-storage key, private bucket
  notes               text,
  created_by          uuid references public.users (id),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (id, business_id),
  check (total_minor >= 0)
);
create index purchases_business_time_idx on public.purchases (business_id, purchased_at desc);
create trigger purchases_updated_at before update on public.purchases
  for each row execute function app.set_updated_at();

create or replace function app.compute_purchase_total()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.total_minor := new.subtotal_minor + new.tax_minor + new.shipping_minor - new.discount_minor;
  return new;
end;
$$;
-- Trigger names are ordered: compute totals ("a_") before the FX snapshot ("b_").
create trigger purchases_a_total before insert or update on public.purchases
  for each row execute function app.compute_purchase_total();
create trigger purchases_b_fx before insert or update on public.purchases
  for each row execute function app.snapshot_fx('purchased_at', 'timestamp', 'total_minor', 'total_base_minor');

create table public.purchase_lines (
  id               uuid primary key default gen_random_uuid(),
  purchase_id      uuid not null,
  business_id      uuid not null,
  product_id       uuid not null references public.products (id),
  quantity         integer not null check (quantity > 0),
  unit_cost_minor  public.money_minor not null check (unit_cost_minor >= 0),  -- in the purchase currency
  line_total_minor public.money_minor generated always as (quantity * unit_cost_minor) stored,
  condition        public.item_condition not null default 'new',
  notes            text,
  created_at       timestamptz not null default now(),
  foreign key (purchase_id, business_id) references public.purchases (id, business_id) on delete cascade,
  unique (id, business_id)
);
create index purchase_lines_purchase_idx on public.purchase_lines (purchase_id);
create index purchase_lines_product_idx on public.purchase_lines (business_id, product_id);

-- ---------------------------------------------------------------------------
-- Inventory: items (lots) + immutable movement ledger.
-- quantity_on_hand is maintained only by the ledger trigger; clients cannot write it.
-- ---------------------------------------------------------------------------
create table public.inventory_items (
  id                    uuid primary key default gen_random_uuid(),
  business_id           uuid not null references public.businesses (id) on delete cascade,
  product_id            uuid not null references public.products (id),
  purchase_line_id      uuid,
  own_sku               text,
  condition             public.item_condition not null default 'new',
  quantity_on_hand      integer not null default 0 check (quantity_on_hand >= 0),
  currency_code         char(3) not null references public.currencies (code),
  unit_cost_minor       public.money_minor not null check (unit_cost_minor >= 0),  -- landed cost per unit
  base_currency         char(3) references public.currencies (code),
  fx_rate_to_base       numeric(28,12) check (fx_rate_to_base > 0),
  fx_rate_date          date,
  fx_source             text,
  unit_cost_base_minor  public.money_minor,
  storage_location      text,
  is_archived           boolean not null default false,
  received_at           timestamptz not null default now(),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  foreign key (purchase_line_id, business_id) references public.purchase_lines (id, business_id)
    on delete set null (purchase_line_id),
  unique (id, business_id)
);
create unique index inventory_items_own_sku_uniq on public.inventory_items (business_id, own_sku) where own_sku is not null;
create index inventory_items_product_idx on public.inventory_items (business_id, product_id);
create index inventory_items_in_stock_idx on public.inventory_items (business_id) where quantity_on_hand > 0 and not is_archived;
create trigger inventory_items_updated_at before update on public.inventory_items
  for each row execute function app.set_updated_at();
create trigger inventory_items_b_fx before insert or update on public.inventory_items
  for each row execute function app.snapshot_fx('received_at', 'timestamp', 'unit_cost_minor', 'unit_cost_base_minor');

-- ---------------------------------------------------------------------------
-- The business's own marketplace listings
-- ---------------------------------------------------------------------------
create table public.business_listings (
  id                   uuid primary key default gen_random_uuid(),
  business_id          uuid not null references public.businesses (id) on delete cascade,
  inventory_item_id    uuid,
  marketplace_id       text not null references public.marketplaces (id),
  external_listing_id  text,
  title                text,
  currency_code        char(3) not null references public.currencies (code),
  list_price_minor     public.money_minor not null check (list_price_minor >= 0),
  quantity_listed      integer not null default 1 check (quantity_listed >= 0),
  status               public.own_listing_status not null default 'draft',
  listed_at            timestamptz,
  ended_at             timestamptz,
  source               public.record_source not null default 'manual',
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  foreign key (inventory_item_id, business_id) references public.inventory_items (id, business_id)
    on delete set null (inventory_item_id),
  unique (id, business_id),
  check (ended_at is null or listed_at is null or ended_at >= listed_at)
);
create unique index business_listings_external_uniq
  on public.business_listings (marketplace_id, external_listing_id) where external_listing_id is not null;
create index business_listings_business_status_idx on public.business_listings (business_id, status);
create trigger business_listings_updated_at before update on public.business_listings
  for each row execute function app.set_updated_at();

-- ---------------------------------------------------------------------------
-- Sales (one order) and sale lines
-- net_proceeds = item subtotal + shipping charged − marketplace fees − payment fees
--                − shipping cost − other costs − refunds.
-- Tax collected is recorded but excluded: on marketplaces that collect and remit
-- sales tax/VAT (e.g. eBay in many jurisdictions) it never belongs to the seller.
-- ---------------------------------------------------------------------------
create table public.sales (
  id                      uuid primary key default gen_random_uuid(),
  business_id             uuid not null references public.businesses (id) on delete cascade,
  channel                 public.sales_channel not null default 'marketplace',
  marketplace_id          text references public.marketplaces (id),
  external_order_id       text,
  business_listing_id     uuid,
  sold_at                 timestamptz not null,
  destination_country     char(2) references public.countries (code),   -- buyer ship-to country
  currency_code           char(3) not null references public.currencies (code),
  item_subtotal_minor     public.money_minor not null check (item_subtotal_minor >= 0),
  shipping_charged_minor  public.money_minor not null default 0 check (shipping_charged_minor >= 0),
  tax_collected_minor     public.money_minor not null default 0 check (tax_collected_minor >= 0),
  marketplace_fees_minor  public.money_minor not null default 0 check (marketplace_fees_minor >= 0),
  payment_fees_minor      public.money_minor not null default 0 check (payment_fees_minor >= 0),
  shipping_cost_minor     public.money_minor not null default 0 check (shipping_cost_minor >= 0),
  other_costs_minor       public.money_minor not null default 0 check (other_costs_minor >= 0),
  refunds_minor           public.money_minor not null default 0 check (refunds_minor >= 0),
  net_proceeds_minor      public.money_minor not null default 0,        -- set by trigger
  fees_are_actual         boolean not null default false,              -- true when synced from marketplace finances
  base_currency           char(3) references public.currencies (code),
  fx_rate_to_base         numeric(28,12) check (fx_rate_to_base > 0),
  fx_rate_date            date,
  fx_source               text,
  net_proceeds_base_minor public.money_minor,
  source                  public.record_source not null default 'manual',
  notes                   text,
  created_by              uuid references public.users (id),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  foreign key (business_listing_id, business_id) references public.business_listings (id, business_id)
    on delete set null (business_listing_id),
  unique (id, business_id),
  check ((channel = 'marketplace') = (marketplace_id is not null))
);
create unique index sales_external_order_uniq
  on public.sales (business_id, marketplace_id, external_order_id) where external_order_id is not null;
create index sales_business_time_idx on public.sales (business_id, sold_at desc);
create index sales_destination_idx on public.sales (business_id, destination_country);
create trigger sales_updated_at before update on public.sales
  for each row execute function app.set_updated_at();

create or replace function app.compute_sale_net()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.net_proceeds_minor := new.item_subtotal_minor + new.shipping_charged_minor
    - new.marketplace_fees_minor - new.payment_fees_minor - new.shipping_cost_minor
    - new.other_costs_minor - new.refunds_minor;
  return new;
end;
$$;
create trigger sales_a_net before insert or update on public.sales
  for each row execute function app.compute_sale_net();
create trigger sales_b_fx before insert or update on public.sales
  for each row execute function app.snapshot_fx('sold_at', 'timestamp', 'net_proceeds_minor', 'net_proceeds_base_minor');

alter table public.marketplace_sales_observations
  add constraint sales_observations_sale_fk foreign key (sale_id) references public.sales (id) on delete cascade;

create table public.sale_lines (
  id                 uuid primary key default gen_random_uuid(),
  sale_id            uuid not null,
  business_id        uuid not null,
  product_id         uuid not null references public.products (id),
  inventory_item_id  uuid,
  quantity           integer not null check (quantity > 0),
  unit_price_minor   public.money_minor not null check (unit_price_minor >= 0),   -- sale currency
  cogs_base_minor    public.money_minor,   -- snapshot: unit landed cost (base) × quantity
  created_at         timestamptz not null default now(),
  foreign key (sale_id, business_id) references public.sales (id, business_id) on delete cascade,
  foreign key (inventory_item_id, business_id) references public.inventory_items (id, business_id),
  unique (id, business_id)
);
create index sale_lines_sale_idx on public.sale_lines (sale_id);
create index sale_lines_inventory_idx on public.sale_lines (inventory_item_id) where inventory_item_id is not null;

create table public.inventory_movements (
  id                 bigint generated always as identity primary key,
  business_id        uuid not null,
  inventory_item_id  uuid not null,
  quantity_delta     integer not null check (quantity_delta <> 0),
  reason             public.movement_reason not null,
  purchase_line_id   uuid,
  sale_line_id       uuid,
  note               text,
  occurred_at        timestamptz not null default now(),
  created_by         uuid references public.users (id),
  created_at         timestamptz not null default now(),
  foreign key (inventory_item_id, business_id) references public.inventory_items (id, business_id) on delete cascade,
  foreign key (purchase_line_id, business_id) references public.purchase_lines (id, business_id) on delete set null (purchase_line_id),
  foreign key (sale_line_id, business_id) references public.sale_lines (id, business_id) on delete set null (sale_line_id),
  check (reason <> 'sold' or quantity_delta < 0),
  check (reason not in ('received', 'returned') or quantity_delta > 0)
);
create index inventory_movements_item_idx on public.inventory_movements (inventory_item_id, occurred_at desc);
create index inventory_movements_business_idx on public.inventory_movements (business_id, occurred_at desc);

create or replace function app.apply_inventory_movement()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.inventory_items
     set quantity_on_hand = quantity_on_hand + new.quantity_delta
   where id = new.inventory_item_id and business_id = new.business_id;
  return null;
exception when check_violation then
  raise exception 'inventory movement would make quantity on hand negative for item %', new.inventory_item_id
    using errcode = 'check_violation';
end;
$$;
create trigger inventory_movements_apply after insert on public.inventory_movements
  for each row execute function app.apply_inventory_movement();

-- Sale lines: snapshot COGS, check product consistency, post ledger movements.
create or replace function app.sale_line_before()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item record;
begin
  if new.inventory_item_id is not null then
    select product_id, unit_cost_base_minor into v_item
    from public.inventory_items where id = new.inventory_item_id and business_id = new.business_id;
    if v_item.product_id <> new.product_id then
      raise exception 'inventory item is for a different product' using errcode = 'check_violation';
    end if;
    new.cogs_base_minor := v_item.unit_cost_base_minor * new.quantity;
  end if;
  return new;
end;
$$;
create trigger sale_lines_before before insert on public.sale_lines
  for each row execute function app.sale_line_before();

create or replace function app.sale_line_after()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and new.inventory_item_id is not null then
    insert into public.inventory_movements (business_id, inventory_item_id, quantity_delta, reason, sale_line_id, created_by)
    values (new.business_id, new.inventory_item_id, -new.quantity, 'sold', new.id, app.current_user_id());
  elsif tg_op = 'DELETE' and old.inventory_item_id is not null
        and exists (select 1 from public.inventory_items where id = old.inventory_item_id) then
    insert into public.inventory_movements (business_id, inventory_item_id, quantity_delta, reason, note, created_by)
    values (old.business_id, old.inventory_item_id, old.quantity, 'adjusted', 'reversal: sale line deleted', app.current_user_id());
  end if;
  return null;
end;
$$;
create trigger sale_lines_after after insert or delete on public.sale_lines
  for each row execute function app.sale_line_after();

-- Sale lines are immutable once written (delete and re-add to correct), so the
-- ledger always matches.
revoke update on public.sale_lines from authenticated;

-- ---------------------------------------------------------------------------
-- Expenses
-- ---------------------------------------------------------------------------
create table public.expenses (
  id                 uuid primary key default gen_random_uuid(),
  business_id        uuid not null references public.businesses (id) on delete cascade,
  category           public.expense_category not null,
  description        text not null check (length(btrim(description)) between 1 and 500),
  vendor             text,
  incurred_on        date not null,   -- the business's local date
  country_code       char(2) references public.countries (code),
  currency_code      char(3) not null references public.currencies (code),
  amount_minor       public.money_minor not null check (amount_minor > 0),
  tax_minor          public.money_minor not null default 0 check (tax_minor >= 0),
  base_currency      char(3) references public.currencies (code),
  fx_rate_to_base    numeric(28,12) check (fx_rate_to_base > 0),
  fx_rate_date       date,
  fx_source          text,
  amount_base_minor  public.money_minor,
  purchase_id        uuid,
  sale_id            uuid,
  receipt_path       text,
  created_by         uuid references public.users (id),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  foreign key (purchase_id, business_id) references public.purchases (id, business_id) on delete set null (purchase_id),
  foreign key (sale_id, business_id) references public.sales (id, business_id) on delete set null (sale_id)
);
create index expenses_business_date_idx on public.expenses (business_id, incurred_on desc);
create index expenses_category_idx on public.expenses (business_id, category, incurred_on desc);
create trigger expenses_updated_at before update on public.expenses
  for each row execute function app.set_updated_at();
create trigger expenses_b_fx before insert or update on public.expenses
  for each row execute function app.snapshot_fx('incurred_on', 'date', 'amount_minor', 'amount_base_minor');

-- ---------------------------------------------------------------------------
-- Reporting view (security_invoker → the caller's RLS applies)
-- ---------------------------------------------------------------------------
create view public.sale_profit
with (security_invoker = true) as
select
  s.id as sale_id,
  s.business_id,
  s.sold_at,
  s.marketplace_id,
  s.destination_country,
  s.base_currency,
  s.net_proceeds_base_minor,
  sum(l.cogs_base_minor)                                     as cogs_base_minor,
  bool_or(l.inventory_item_id is not null and l.cogs_base_minor is null)
    or count(l.id) = 0                                       as cogs_incomplete,
  s.net_proceeds_base_minor - coalesce(sum(l.cogs_base_minor), 0) as profit_base_minor
from public.sales s
left join public.sale_lines l on l.sale_id = s.id
group by s.id;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.sourcing_opportunities enable row level security;
alter table public.watchlists             enable row level security;
alter table public.watchlist_items        enable row level security;
alter table public.purchases              enable row level security;
alter table public.purchase_lines         enable row level security;
alter table public.inventory_items        enable row level security;
alter table public.inventory_movements    enable row level security;
alter table public.business_listings      enable row level security;
alter table public.sales                  enable row level security;
alter table public.sale_lines             enable row level security;
alter table public.expenses               enable row level security;

-- Helper to declare the standard read/write policy pair for a tenant table.
create or replace function app.create_tenant_policies(p_table text, p_read text, p_write text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  execute format('create policy %I on public.%I for select to authenticated using (app.has_permission(business_id, %L))',
                 p_table || '_select', p_table, p_read);
  execute format('create policy %I on public.%I for insert to authenticated with check (app.has_permission(business_id, %L))',
                 p_table || '_insert', p_table, p_write);
  execute format('create policy %I on public.%I for update to authenticated using (app.has_permission(business_id, %L)) with check (app.has_permission(business_id, %L))',
                 p_table || '_update', p_table, p_write, p_write);
  execute format('create policy %I on public.%I for delete to authenticated using (app.has_permission(business_id, %L))',
                 p_table || '_delete', p_table, p_write);
end;
$$;

select app.create_tenant_policies('sourcing_opportunities', 'sourcing.read',   'sourcing.write');
select app.create_tenant_policies('watchlists',             'watchlists.read', 'watchlists.write');
select app.create_tenant_policies('watchlist_items',        'watchlists.read', 'watchlists.write');
select app.create_tenant_policies('purchases',              'purchases.read',  'purchases.write');
select app.create_tenant_policies('purchase_lines',         'purchases.read',  'purchases.write');
select app.create_tenant_policies('inventory_items',        'inventory.read',  'inventory.write');
select app.create_tenant_policies('inventory_movements',    'inventory.read',  'inventory.write');
select app.create_tenant_policies('business_listings',      'inventory.read',  'inventory.write');
select app.create_tenant_policies('sales',                  'sales.read',      'sales.write');
select app.create_tenant_policies('sale_lines',             'sales.read',      'sales.write');
select app.create_tenant_policies('expenses',               'expenses.read',   'expenses.write');

grant select, insert, update, delete on public.sourcing_opportunities, public.watchlists, public.watchlist_items,
  public.purchases, public.purchase_lines, public.business_listings, public.sales, public.expenses
  to authenticated;
grant select, insert, delete on public.sale_lines to authenticated;
-- Ledger: insert-only for clients (corrections are new movements).
grant select, insert on public.inventory_movements to authenticated;
-- quantity_on_hand is excluded: only the ledger trigger changes it.
grant select, delete on public.inventory_items to authenticated;
grant insert (business_id, product_id, purchase_line_id, own_sku, condition, currency_code, unit_cost_minor,
              fx_rate_to_base, storage_location, is_archived, received_at)
  on public.inventory_items to authenticated;
grant update (own_sku, condition, currency_code, unit_cost_minor, fx_rate_to_base, storage_location, is_archived, received_at)
  on public.inventory_items to authenticated;
grant select on public.sale_profit to authenticated;

grant all on public.sourcing_opportunities, public.watchlists, public.watchlist_items, public.purchases,
             public.purchase_lines, public.inventory_items, public.inventory_movements, public.business_listings,
             public.sales, public.sale_lines, public.expenses, public.sale_profit to service_role;

grant execute on function app.apply_rate_minor(bigint, char, char, numeric) to authenticated, service_role;
