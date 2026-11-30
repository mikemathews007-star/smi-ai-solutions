-- 0014_inventory_management.sql
-- Inventory and reseller business management:
--   * private products (items without a barcode stay out of the shared catalogue)
--   * receiving a purchase into inventory with landed-cost allocation
--   * listings marked sold out when their stock reaches zero
--   * sale_profit: a sale is complete only when every line has a cost basis
--   * team invitations: list / accept / decline for the invited (signed-in) user

-- ---------------------------------------------------------------------------
-- Private products
-- ---------------------------------------------------------------------------
alter table public.products add column owner_business_id uuid references public.businesses (id) on delete cascade;
create index products_owner_idx on public.products (owner_business_id) where owner_business_id is not null;

drop policy products_read on public.products;
create policy products_read on public.products for select to authenticated
  using (owner_business_id is null or app.is_member(owner_business_id));

-- Creates a product visible only to one business (e.g. a thrift find with no barcode).
create or replace function public.register_private_product(p_business_id uuid, p_title text, p_brand text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if not app.has_permission(p_business_id, 'inventory.write') then
    raise exception 'permission denied' using errcode = 'insufficient_privilege';
  end if;
  if p_title is null or length(btrim(p_title)) = 0 or length(p_title) > 500 then
    raise exception 'a name is required' using errcode = 'check_violation';
  end if;
  insert into public.products (title, brand, created_via, owner_business_id)
  values (btrim(p_title), nullif(btrim(coalesce(p_brand, '')), ''), 'manual', p_business_id)
  returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.register_private_product(uuid, text, text) from public;
grant execute on function public.register_private_product(uuid, text, text) to authenticated, service_role;

-- Private products can never be shared with the community.
create or replace function app.discovery_not_private()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.products where id = new.product_id and owner_business_id is not null) then
    raise exception 'private products cannot be shared as discoveries' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
-- Runs after discoveries_snapshot (trigger order is alphabetical), once product_id is known.
create trigger discoveries_zz_not_private before insert on public.discoveries
  for each row execute function app.discovery_not_private();

-- ---------------------------------------------------------------------------
-- Receiving a purchase into inventory
--
-- Landed cost: tax + shipping − discount of the purchase are allocated to its
-- lines in proportion to line value (by quantity if every line is free), with
-- the largest-remainder method so the allocations add up exactly. Each lot's
-- unit cost = landed line total ÷ quantity, rounded half up to the minor unit
-- (a difference of at most half a minor unit per unit).
-- The purchase's exchange rate (stored or user-supplied) is carried to the lots.
-- ---------------------------------------------------------------------------
create or replace function public.receive_purchase(p_purchase_id uuid, p_locations jsonb default '{}'::jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  p        record;
  l        record;
  v_extra  bigint;
  v_basis  numeric;
  v_alloc  jsonb := '{}'::jsonb;
  v_count  integer := 0;
  v_item   uuid;
  v_unit   bigint;
begin
  select * into p from public.purchases where id = p_purchase_id;
  if p.id is null or not app.has_permission(p.business_id, 'purchases.write') or not app.has_permission(p.business_id, 'inventory.write') then
    raise exception 'permission denied' using errcode = 'insufficient_privilege';
  end if;
  if jsonb_typeof(coalesce(p_locations, '{}'::jsonb)) <> 'object' then
    raise exception 'locations must be an object' using errcode = 'invalid_parameter_value';
  end if;

  v_extra := p.tax_minor + p.shipping_minor - p.discount_minor;
  select coalesce(sum(line_total_minor), 0) into v_basis from public.purchase_lines where purchase_id = p.id;

  -- Largest remainder: floor every exact share, then give one more minor unit to
  -- the lines with the largest fractional parts until the total is exact.
  select coalesce(jsonb_object_agg(id::text, share), '{}'::jsonb) into v_alloc
  from (
    select id, fl + case when rn <= abs(v_extra) - sum(fl) over () then 1 else 0 end as share
    from (
      select id, floor(exact)::bigint as fl, row_number() over (order by exact - floor(exact) desc, id) as rn
      from (
        select id,
               abs(v_extra) * case when v_basis > 0 then line_total_minor::numeric / v_basis
                                   else quantity::numeric / sum(quantity) over () end as exact
        from public.purchase_lines where purchase_id = p.id
      ) e
    ) f
  ) g;

  for l in
    select pl.* from public.purchase_lines pl
    where pl.purchase_id = p.id
      and not exists (select 1 from public.inventory_items i where i.purchase_line_id = pl.id)
    order by pl.created_at, pl.id
  loop
    -- round half up of (line total ± share) / quantity
    v_unit := ((l.line_total_minor + sign(v_extra)::bigint * (v_alloc ->> l.id::text)::bigint) * 2 + l.quantity) / (2 * l.quantity);
    v_unit := greatest(v_unit, 0);
    insert into public.inventory_items (business_id, product_id, purchase_line_id, condition, currency_code, unit_cost_minor,
                                        fx_rate_to_base, fx_rate_date, fx_source, storage_location, received_at)
    values (p.business_id, l.product_id, l.id, l.condition, p.currency_code, v_unit,
            p.fx_rate_to_base, p.fx_rate_date, p.fx_source,
            nullif(btrim(coalesce(p_locations ->> l.id::text, '')), ''), p.purchased_at)
    returning id into v_item;
    insert into public.inventory_movements (business_id, inventory_item_id, quantity_delta, reason, purchase_line_id, occurred_at, created_by)
    values (p.business_id, v_item, l.quantity, 'received', l.id, p.purchased_at, app.current_user_id());
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke execute on function public.receive_purchase(uuid, jsonb) from public;
grant execute on function public.receive_purchase(uuid, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Listings follow stock: an active listing whose lot reaches zero is sold out.
-- ---------------------------------------------------------------------------
create or replace function app.listings_follow_stock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.quantity_on_hand = 0 and old.quantity_on_hand > 0 then
    update public.business_listings set status = 'sold_out', ended_at = coalesce(ended_at, now())
    where inventory_item_id = new.id and business_id = new.business_id and status = 'active';
  end if;
  return null;
end;
$$;
create trigger inventory_items_listings after update of quantity_on_hand on public.inventory_items
  for each row execute function app.listings_follow_stock();

-- ---------------------------------------------------------------------------
-- sale_profit: complete only when EVERY line carries a cost basis and the
-- proceeds have an exchange rate. (Before, a line without an inventory lot
-- counted as zero cost, which overstated profit.)
-- ---------------------------------------------------------------------------
create or replace view public.sale_profit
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
  bool_or(l.cogs_base_minor is null) or count(l.id) = 0
    or s.net_proceeds_base_minor is null                     as cogs_incomplete,
  s.net_proceeds_base_minor - coalesce(sum(l.cogs_base_minor), 0) as profit_base_minor
from public.sales s
left join public.sale_lines l on l.sale_id = s.id
group by s.id;

-- ---------------------------------------------------------------------------
-- Team invitations (in-app; the invitee signs in with the invited email)
-- ---------------------------------------------------------------------------
create or replace function public.my_invitations()
returns table (id uuid, business_name text, role public.member_role, invited_by text, expires_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select i.id, b.name, i.role, coalesce(u.display_name, 'A team member'), i.expires_at
  from public.business_invitations i
  join public.businesses b on b.id = i.business_id and b.deleted_at is null
  left join public.users u on u.id = i.invited_by
  where lower(i.email::text) = lower(app.current_user_email())
    and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
    and not exists (select 1 from public.business_memberships m
                    where m.business_id = i.business_id and m.user_id = app.current_user_id() and m.status = 'active')
  order by i.created_at
$$;

create or replace function public.respond_to_invitation(p_id uuid, p_accept boolean)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  i record;
begin
  if app.current_user_id() is null then
    raise exception 'authentication required' using errcode = 'insufficient_privilege';
  end if;
  select * into i from public.business_invitations where id = p_id for update;
  if i.id is null or lower(i.email::text) <> lower(coalesce(app.current_user_email(), ''))
     or i.accepted_at is not null or i.revoked_at is not null or i.expires_at <= now() then
    raise exception 'this invitation is not available' using errcode = 'check_violation';
  end if;
  if not p_accept then
    update public.business_invitations set revoked_at = now() where id = p_id;
    return null;
  end if;
  insert into public.business_memberships (business_id, user_id, role, status, invited_by, joined_at)
  values (i.business_id, app.current_user_id(), i.role, 'active', i.invited_by, now())
  on conflict (business_id, user_id) do update
    set role = case when public.business_memberships.status = 'active' then public.business_memberships.role else excluded.role end,
        status = 'active', joined_at = coalesce(public.business_memberships.joined_at, now());
  update public.business_invitations set accepted_at = now() where id = p_id;
  return i.business_id;
end;
$$;
revoke execute on function public.my_invitations() from public;
revoke execute on function public.respond_to_invitation(uuid, boolean) from public;
grant execute on function public.my_invitations() to authenticated;
grant execute on function public.respond_to_invitation(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- Fix from 0013: watchlist "previous price" ties (same observed_at) are broken
-- by entry order, so a later price in the same minute compares with the right one.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- Reporting indexes
-- ---------------------------------------------------------------------------
create index purchase_lines_business_idx on public.purchase_lines (business_id);
create index sale_lines_business_product_idx on public.sale_lines (business_id, product_id);
create index business_listings_item_idx on public.business_listings (inventory_item_id) where inventory_item_id is not null;
