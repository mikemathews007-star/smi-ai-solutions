-- 0013_sourcing_intelligence.sql
-- Global sourcing intelligence:
--   * product categories (platform taxonomy)
--   * discoveries: sourcing opportunities submitted by a business, optionally
--     shared with the community, always backed by a real price observation
--   * discovery_reports: confirm / dispute / sold-out from OTHER businesses
--   * evidence function (report counts + authorized-feed match) → verification
--   * watchlist alerts: price drops and below-target prices → notifications
--   * per-business sourcing assumptions used by estimates
--   * snapshot fields for resale estimates, and indexes for national/international scale

-- ---------------------------------------------------------------------------
-- Categories
-- ---------------------------------------------------------------------------
create table public.product_categories (
  slug        text primary key check (slug ~ '^[a-z_]+$'),
  sort_order  integer not null default 0
);
insert into public.product_categories (slug, sort_order) values
  ('tools_hardware', 10), ('home_improvement', 20), ('electronics', 30), ('home_kitchen', 40),
  ('toys_games', 50), ('sports_outdoors', 60), ('office_supplies', 70), ('health_beauty', 80),
  ('clothing_shoes', 90), ('collectibles', 100), ('automotive', 110), ('garden_outdoor', 120),
  ('baby', 130), ('pet_supplies', 140), ('books_media', 150), ('other', 999);

alter table public.products add column category_slug text references public.product_categories (slug);
create index products_category_idx on public.products (category_slug) where category_slug is not null;

-- The shared catalog's category can be set once by any signed-in user (first
-- writer wins; corrections go through moderation later).
create or replace function public.set_product_category(p_product_id uuid, p_slug text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if app.current_user_id() is null then
    raise exception 'authentication required' using errcode = 'insufficient_privilege';
  end if;
  update public.products set category_slug = p_slug where id = p_product_id and category_slug is null;
  return found;
end;
$$;

alter table public.product_categories enable row level security;
create policy product_categories_read on public.product_categories for select to authenticated using (true);
grant select on public.product_categories to authenticated;
grant all on public.product_categories to service_role;
revoke execute on function public.set_product_category(uuid, text) from public;
grant execute on function public.set_product_category(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Sourcing assumptions per business (used for estimates; user-entered)
-- ---------------------------------------------------------------------------
create table public.business_sourcing_defaults (
  business_id          uuid primary key references public.businesses (id) on delete cascade,
  currency_code        char(3) not null references public.currencies (code),
  sales_tax_bps        public.basis_points not null default 0 check (sales_tax_bps between 0 and 5000),
  shipping_cost_minor  public.money_minor not null default 0 check (shipping_cost_minor >= 0),
  packaging_minor      public.money_minor not null default 0 check (packaging_minor >= 0),
  max_age_days         integer not null default 7 check (max_age_days between 1 and 30),
  updated_by           uuid references public.users (id),
  updated_at           timestamptz not null default now()
);
create trigger business_sourcing_defaults_updated_at before update on public.business_sourcing_defaults
  for each row execute function app.set_updated_at();
alter table public.business_sourcing_defaults enable row level security;
create policy business_sourcing_defaults_select on public.business_sourcing_defaults for select to authenticated
  using (app.has_permission(business_id, 'sourcing.read'));
create policy business_sourcing_defaults_write on public.business_sourcing_defaults for all to authenticated
  using (app.has_permission(business_id, 'business.update'))
  with check (app.has_permission(business_id, 'business.update'));
grant select, insert, update, delete on public.business_sourcing_defaults to authenticated;
grant all on public.business_sourcing_defaults to service_role;

-- ---------------------------------------------------------------------------
-- Discoveries (sourcing opportunity submissions)
-- ---------------------------------------------------------------------------
create type public.discovery_visibility as enum ('business', 'community');
create type public.discovery_status     as enum ('active', 'withdrawn');

create table public.discoveries (
  id                     uuid primary key default gen_random_uuid(),
  business_id            uuid not null references public.businesses (id) on delete cascade,
  submitted_by           uuid not null references public.users (id),
  price_observation_id   uuid not null references public.product_prices (id) on delete restrict,
  visibility             public.discovery_visibility not null default 'business',
  status                 public.discovery_status not null default 'active',
  category_slug          text references public.product_categories (slug),
  target_marketplace_id  text references public.marketplaces (id),
  -- The submitter's own resale estimate (optional) — always shown as an estimate.
  estimate_currency      char(3) references public.currencies (code),
  estimate_price_minor   public.money_minor check (estimate_price_minor >= 0),
  notes                  text check (length(notes) <= 1000),
  -- Snapshot COPIED from the price observation by trigger (clients cannot set these).
  product_id             uuid not null references public.products (id),
  retailer_id            uuid not null references public.retailers (id),
  country_code           char(2) not null references public.countries (code),
  retail_location_id     uuid references public.retail_locations (id),
  currency_code          char(3) not null references public.currencies (code),
  buy_price_minor        public.money_minor not null,
  regular_price_minor    public.money_minor,
  price_type             public.price_type not null,
  stock_status           public.stock_status not null,
  quantity_seen          integer,
  observed_at            timestamptz not null,
  -- Public store details (store pages are public information); never the submitter.
  store_name             text,
  store_number           text,
  store_locality         text,
  store_region           text,
  store_postal_code      text,
  expires_at             timestamptz not null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  unique (price_observation_id),
  check ((estimate_price_minor is null) = (estimate_currency is null))
);
create index discoveries_feed_idx on public.discoveries (country_code, observed_at desc) where status = 'active' and visibility = 'community';
create index discoveries_business_idx on public.discoveries (business_id, created_at desc);
create index discoveries_product_idx on public.discoveries (product_id);
create index discoveries_retailer_idx on public.discoveries (retailer_id, country_code);
create index discoveries_category_idx on public.discoveries (category_slug);
create trigger discoveries_updated_at before update on public.discoveries
  for each row execute function app.set_updated_at();

create or replace function app.discovery_snapshot()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  o record;
begin
  select p.*, l.name as store_name, l.external_store_id as store_number,
         a.locality as store_locality, coalesce(a.administrative_area, s.name) as store_region,
         a.postal_code as store_postal_code
    into o
  from public.product_prices p
  left join public.retail_locations l on l.id = p.retail_location_id
  left join public.addresses a on a.id = l.address_id
  left join public.country_subdivisions s on s.code = a.subdivision_code
  where p.id = new.price_observation_id;
  if o.id is null or o.business_id is distinct from new.business_id or o.source_type not in ('user_submitted', 'receipt') then
    raise exception 'a discovery must be based on a price your business recorded' using errcode = 'check_violation';
  end if;
  new.product_id := o.product_id;
  new.retailer_id := o.retailer_id;
  new.country_code := o.country_code;
  new.retail_location_id := o.retail_location_id;
  new.currency_code := o.currency_code;
  new.buy_price_minor := o.price_minor;
  new.regular_price_minor := o.regular_price_minor;
  new.price_type := o.price_type;
  new.stock_status := o.stock_status;
  new.quantity_seen := o.quantity_seen;
  new.observed_at := o.observed_at;
  new.store_name := o.store_name;
  new.store_number := o.store_number;
  new.store_locality := o.store_locality;
  new.store_region := o.store_region;
  new.store_postal_code := o.store_postal_code;
  new.expires_at := least(coalesce(new.expires_at, o.observed_at + interval '7 days'), o.observed_at + interval '30 days');
  return new;
end;
$$;
create trigger discoveries_snapshot before insert on public.discoveries
  for each row execute function app.discovery_snapshot();

-- After creation only the status (withdraw), notes and category may change.
create or replace function app.discovery_guard_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.price_observation_id, new.product_id, new.retailer_id, new.country_code, new.buy_price_minor, new.currency_code,
      new.observed_at, new.business_id, new.submitted_by, new.visibility)
     is distinct from
     (old.price_observation_id, old.product_id, old.retailer_id, old.country_code, old.buy_price_minor, old.currency_code,
      old.observed_at, old.business_id, old.submitted_by, old.visibility) then
    raise exception 'the evidence behind a discovery cannot be changed' using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
create trigger discoveries_guard before update on public.discoveries
  for each row execute function app.discovery_guard_update();

alter table public.discoveries enable row level security;
-- Own business sees its discoveries; any signed-in member of a business sees
-- ACTIVE COMMUNITY discoveries (without the submitter's identity — see grants).
create policy discoveries_select on public.discoveries for select to authenticated
  using (
    app.has_permission(business_id, 'sourcing.read')
    or (visibility = 'community' and status = 'active'
        and exists (select 1 from public.business_memberships m where m.user_id = app.current_user_id() and m.status = 'active'))
  );
create policy discoveries_insert on public.discoveries for insert to authenticated
  with check (app.has_permission(business_id, 'sourcing.write') and submitted_by = app.current_user_id());
create policy discoveries_update on public.discoveries for update to authenticated
  using (app.has_permission(business_id, 'sourcing.write'))
  with check (app.has_permission(business_id, 'sourcing.write'));

-- Columns readable by clients exclude business_id/submitted_by; the app reads
-- those through app.discovery_is_mine() instead.
grant select (id, price_observation_id, visibility, status, category_slug, target_marketplace_id, estimate_currency,
              estimate_price_minor, notes, product_id, retailer_id, country_code, retail_location_id, currency_code,
              buy_price_minor, regular_price_minor, price_type, stock_status, quantity_seen, observed_at, store_name,
              store_number, store_locality, store_region, store_postal_code, expires_at, created_at)
  on public.discoveries to authenticated;
grant insert (business_id, submitted_by, price_observation_id, visibility, category_slug, target_marketplace_id,
              estimate_currency, estimate_price_minor, notes, expires_at)
  on public.discoveries to authenticated;
grant update (status, notes, category_slug) on public.discoveries to authenticated;
grant all on public.discoveries to service_role;

-- Whether the caller's business submitted the discovery (without exposing which business).
create or replace function app.discovery_is_mine(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.discoveries d where d.id = p_id and app.is_member(d.business_id))
$$;
grant execute on function app.discovery_is_mine(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Reports from other businesses
-- ---------------------------------------------------------------------------
create type public.discovery_report_kind as enum ('confirm', 'dispute', 'sold_out');

create table public.discovery_reports (
  id                    uuid primary key default gen_random_uuid(),
  discovery_id          uuid not null references public.discoveries (id) on delete cascade,
  business_id           uuid not null references public.businesses (id) on delete cascade,
  user_id               uuid not null references public.users (id),
  kind                  public.discovery_report_kind not null,
  -- A confirmation must cite the reporter's own matching observation.
  price_observation_id  uuid references public.product_prices (id) on delete set null,
  note                  text check (length(note) <= 500),
  created_at            timestamptz not null default now(),
  unique (discovery_id, business_id),
  check (kind <> 'confirm' or price_observation_id is not null)
);
create index discovery_reports_discovery_idx on public.discovery_reports (discovery_id);

create or replace function app.discovery_report_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  d record;
  o record;
begin
  select * into d from public.discoveries where id = new.discovery_id;
  if d.business_id = new.business_id then
    raise exception 'a business cannot report on its own discovery' using errcode = 'check_violation';
  end if;
  if d.visibility <> 'community' or d.status <> 'active' then
    raise exception 'only active community discoveries can be reported on' using errcode = 'check_violation';
  end if;
  if new.kind = 'confirm' then
    select * into o from public.product_prices where id = new.price_observation_id;
    if o.business_id is distinct from new.business_id or o.product_id <> d.product_id or o.retailer_id <> d.retailer_id
       or o.country_code <> d.country_code or abs(extract(epoch from (o.observed_at - d.observed_at))) > 7 * 86400 then
      raise exception 'a confirmation needs your own observation of the same product at the same retailer within 7 days'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;
create trigger discovery_reports_check before insert on public.discovery_reports
  for each row execute function app.discovery_report_check();

alter table public.discovery_reports enable row level security;
create policy discovery_reports_select on public.discovery_reports for select to authenticated
  using (app.has_permission(business_id, 'sourcing.read'));
create policy discovery_reports_insert on public.discovery_reports for insert to authenticated
  with check (app.has_permission(business_id, 'sourcing.write') and user_id = app.current_user_id());
create policy discovery_reports_delete on public.discovery_reports for delete to authenticated
  using (app.has_permission(business_id, 'sourcing.write'));
grant select, insert, delete on public.discovery_reports to authenticated;
grant all on public.discovery_reports to service_role;

-- Evidence for discoveries the caller can see: report counts (no reporter
-- identities) and whether an authorized licensed feed shows a matching price
-- (within 2 % and 48 hours) — the only path to "verified".
create or replace function app.discovery_evidence(p_ids uuid[])
returns table (discovery_id uuid, confirms integer, disputes integer, sold_out integer, authorized_match boolean, authorized_provider text)
language sql
stable
security definer
set search_path = ''
as $$
  select d.id,
         (select count(*)::int from public.discovery_reports r where r.discovery_id = d.id and r.kind = 'confirm'),
         (select count(*)::int from public.discovery_reports r where r.discovery_id = d.id and r.kind = 'dispute'),
         (select count(*)::int from public.discovery_reports r where r.discovery_id = d.id and r.kind = 'sold_out'),
         f.provider is not null,
         f.provider
  from public.discoveries d
  left join lateral (
    select a.provider
    from public.product_prices p join public.integration_authorizations a on a.id = p.integration_authorization_id
    where p.business_id is null and p.source_type in ('vendor_feed', 'partner_feed') and a.status = 'approved'
      and p.product_id = d.product_id and p.retailer_id = d.retailer_id and p.country_code = d.country_code
      and p.currency_code = d.currency_code
      and (d.retail_location_id is null or p.retail_location_id is null or p.retail_location_id = d.retail_location_id)
      and abs(p.price_minor - d.buy_price_minor) * 100 <= d.buy_price_minor * 2
      and abs(extract(epoch from (p.observed_at - d.observed_at))) <= 48 * 3600
    limit 1
  ) f on true
  where d.id = any (p_ids)
    and (app.is_member(d.business_id) or (d.visibility = 'community' and d.status = 'active'))
$$;
grant execute on function app.discovery_evidence(uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- Watchlist alerts
-- ---------------------------------------------------------------------------
alter table public.watchlist_items add column include_community boolean not null default false;

create type public.price_alert_kind as enum ('below_target', 'price_drop', 'community_discovery');

create table public.price_alerts (
  id                   uuid primary key default gen_random_uuid(),
  business_id          uuid not null references public.businesses (id) on delete cascade,
  watchlist_item_id    uuid not null references public.watchlist_items (id) on delete cascade,
  kind                 public.price_alert_kind not null,
  product_id           uuid not null references public.products (id),
  product_price_id     uuid references public.product_prices (id) on delete cascade,
  discovery_id         uuid references public.discoveries (id) on delete cascade,
  currency_code        char(3) not null references public.currencies (code),
  price_minor          public.money_minor not null,
  previous_price_minor public.money_minor,
  observed_at          timestamptz not null,
  created_at           timestamptz not null default now(),
  check ((product_price_id is null) <> (discovery_id is null))
);
create unique index price_alerts_price_uniq on public.price_alerts (watchlist_item_id, product_price_id) where product_price_id is not null;
create unique index price_alerts_discovery_uniq on public.price_alerts (watchlist_item_id, discovery_id) where discovery_id is not null;
create index price_alerts_business_idx on public.price_alerts (business_id, created_at desc);

alter table public.price_alerts enable row level security;
create policy price_alerts_select on public.price_alerts for select to authenticated
  using (app.has_permission(business_id, 'watchlists.read'));
grant select on public.price_alerts to authenticated;
grant all on public.price_alerts to service_role;

-- Notify the person who created the watch (if still an active member).
create or replace function app.notify_price_alert(p_alert uuid, p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  a record;
begin
  select pa.*, coalesce(pr.title, 'Product') as title into a
  from public.price_alerts pa join public.products pr on pr.id = pa.product_id where pa.id = p_alert;
  if p_user is null or not exists (
    select 1 from public.business_memberships where business_id = a.business_id and user_id = p_user and status = 'active'
  ) then
    return;
  end if;
  insert into public.notifications (user_id, business_id, type, channel, title, data)
  values (p_user, a.business_id, 'watchlist.' || a.kind::text, 'in_app', a.title,
          jsonb_build_object('productId', a.product_id, 'alertId', a.id, 'kind', a.kind, 'currency', a.currency_code,
                             'price', a.price_minor, 'previous', a.previous_price_minor, 'discoveryId', a.discovery_id));
end;
$$;

create or replace function app.price_alerts_from_observation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  w record;
  prev bigint;
  k public.price_alert_kind;
  alert_id uuid;
begin
  for w in
    select wi.id, wi.business_id, wi.target_buy_price_minor, wi.target_currency, coalesce(wi.created_by, wl.created_by) as user_id
    from public.watchlist_items wi join public.watchlists wl on wl.id = wi.watchlist_id
    where wi.product_id = new.product_id and wi.alerts_enabled
      and (wi.retailer_id is null or wi.retailer_id = new.retailer_id)
      and (wi.country_code is null or wi.country_code = new.country_code)
      -- a business only hears about observations it may see
      and (new.business_id is null or new.business_id = wi.business_id)
  loop
    select p.price_minor into prev
    from public.product_prices p
    where p.product_id = new.product_id and p.retailer_id = new.retailer_id and p.country_code = new.country_code
      and p.currency_code = new.currency_code and p.id <> new.id and p.observed_at <= new.observed_at
      and (p.business_id is null or p.business_id = w.business_id)
    -- Prices recorded within the same minute share observed_at: fall back to entry order.
    order by p.observed_at desc, p.created_at desc limit 1;

    k := null;
    if w.target_buy_price_minor is not null and w.target_currency = new.currency_code and new.price_minor <= w.target_buy_price_minor then
      k := 'below_target';
    elsif prev is not null and new.price_minor < prev then
      k := 'price_drop';
    end if;
    if k is not null then
      insert into public.price_alerts (business_id, watchlist_item_id, kind, product_id, product_price_id, currency_code,
                                       price_minor, previous_price_minor, observed_at)
      values (w.business_id, w.id, k, new.product_id, new.id, new.currency_code, new.price_minor, prev, new.observed_at)
      on conflict do nothing
      returning id into alert_id;
      if alert_id is not null then
        perform app.notify_price_alert(alert_id, w.user_id);
      end if;
    end if;
  end loop;
  return null;
end;
$$;
create trigger product_prices_alerts after insert on public.product_prices
  for each row execute function app.price_alerts_from_observation();

create or replace function app.price_alerts_from_discovery()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  w record;
  alert_id uuid;
begin
  if new.visibility <> 'community' then
    return null;
  end if;
  for w in
    select wi.id, wi.business_id, wi.target_buy_price_minor, wi.target_currency, coalesce(wi.created_by, wl.created_by) as user_id
    from public.watchlist_items wi join public.watchlists wl on wl.id = wi.watchlist_id
    where wi.product_id = new.product_id and wi.alerts_enabled and wi.include_community
      and wi.business_id <> new.business_id
      and (wi.retailer_id is null or wi.retailer_id = new.retailer_id)
      and (wi.country_code is null or wi.country_code = new.country_code)
      and (wi.target_buy_price_minor is null or (wi.target_currency = new.currency_code and new.buy_price_minor <= wi.target_buy_price_minor))
  loop
    insert into public.price_alerts (business_id, watchlist_item_id, kind, product_id, discovery_id, currency_code, price_minor, observed_at)
    values (w.business_id, w.id, 'community_discovery', new.product_id, new.id, new.currency_code, new.buy_price_minor, new.observed_at)
    on conflict do nothing
    returning id into alert_id;
    if alert_id is not null then
      perform app.notify_price_alert(alert_id, w.user_id);
    end if;
  end loop;
  return null;
end;
$$;
create trigger discoveries_alerts after insert on public.discoveries
  for each row execute function app.price_alerts_from_discovery();

-- ---------------------------------------------------------------------------
-- Resale-estimate snapshot fields (asking prices incl. shipping, fixed price)
-- ---------------------------------------------------------------------------
alter table public.marketplace_listing_stats
  add column fixed_total_p25_minor public.money_minor,
  add column fixed_total_count     integer check (fixed_total_count >= 0);

-- ---------------------------------------------------------------------------
-- Indexes for national / international candidate queries
-- ---------------------------------------------------------------------------
create index product_prices_feed_country_idx on public.product_prices (country_code, observed_at desc) where business_id is null;
create index product_prices_business_country_idx on public.product_prices (business_id, country_code, observed_at desc) where business_id is not null;
