-- 0010_retail_integration.sql
-- Support for the retailer integration framework (packages/retail):
--  * retailer SKU schemes (a retailer can have several numbering systems,
--    e.g. Home Depot "Internet #" and "Store SKU #")
--  * a client RPC to attach additional identifiers to a catalog product
--  * feed-reported stock quantities, kept separate from human shelf counts
--  * idempotent feed imports (one row per authorization + source record)
--  * one store number per business per retailer market

-- ---------------------------------------------------------------------------
-- Identifier schemes
-- ---------------------------------------------------------------------------
alter table public.product_identifiers
  add column scheme text check (scheme ~ '^[a-z_]+$');
alter table public.product_identifiers
  add constraint product_identifiers_scheme_scope check (scheme is null or id_type = 'RETAILER_SKU');

drop index public.product_identifiers_sku_uniq;
create unique index product_identifiers_sku_uniq
  on public.product_identifiers (retailer_id, country_code, coalesce(scheme, ''), upper(value))
  where id_type = 'RETAILER_SKU';

-- register_product gains p_scheme and fills in a missing title.
drop function public.register_product(public.identifier_type, text, text, text, uuid, char, public.product_origin);

create or replace function public.register_product(
  p_id_type      public.identifier_type,
  p_value        text,
  p_title        text default null,
  p_brand        text default null,
  p_retailer_id  uuid default null,
  p_country      char(2) default null,
  p_created_via  public.product_origin default 'scan',
  p_scheme       text default null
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
    where pi.gtin14 = v_gtin14 and (not v_restricted or pi.retailer_id = p_retailer_id)
    limit 1;
  elsif p_id_type = 'RETAILER_SKU' then
    if p_retailer_id is null or p_country is null then
      raise exception 'retailer SKUs need a retailer and country' using errcode = 'invalid_parameter_value';
    end if;
    select pi.product_id into v_product
    from public.product_identifiers pi
    where pi.id_type = 'RETAILER_SKU'
      and pi.retailer_id = p_retailer_id and pi.country_code = p_country
      and coalesce(pi.scheme, '') = coalesce(p_scheme, '')
      and upper(pi.value) = upper(v_value);
  else
    raise exception 'register_product supports GTIN-family identifiers and RETAILER_SKU'
      using errcode = 'invalid_parameter_value';
  end if;

  if v_product is not null then
    -- Fill a missing title, never overwrite an existing one.
    update public.products set title = nullif(btrim(p_title), '')
    where id = v_product and title is null and nullif(btrim(p_title), '') is not null;
    return v_product;
  end if;

  insert into public.products (title, brand, created_via)
  values (nullif(btrim(p_title), ''), nullif(btrim(p_brand), ''), p_created_via)
  returning id into v_product;

  insert into public.product_identifiers (product_id, id_type, value, retailer_id, country_code, scheme, is_primary)
  values (v_product, p_id_type, v_value,
          case when p_id_type = 'RETAILER_SKU' or v_restricted then p_retailer_id end,
          case when p_id_type = 'RETAILER_SKU' or v_restricted then p_country end,
          case when p_id_type = 'RETAILER_SKU' then p_scheme end,
          true);
  return v_product;
end;
$$;

-- Attach another identifier (e.g. the UPC printed on a shelf tag) to a product.
-- Conflicting identifiers (already on a different product) are rejected by the
-- table's constraints; an identical existing identifier is a no-op.
create or replace function public.add_product_identifier(
  p_product_id   uuid,
  p_id_type      public.identifier_type,
  p_value        text,
  p_retailer_id  uuid default null,
  p_country      char(2) default null,
  p_scheme       text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_value text := btrim(p_value);
  v_id    uuid;
begin
  if app.current_user_id() is null then
    raise exception 'authentication required' using errcode = 'insufficient_privilege';
  end if;
  if p_id_type not in ('UPC_A','UPC_E','EAN_8','EAN_13','GTIN_12','GTIN_13','GTIN_14','ISBN_10','ISBN_13','RETAILER_SKU','MPN') then
    raise exception 'unsupported identifier type %', p_id_type using errcode = 'invalid_parameter_value';
  end if;
  if app.is_gtin_type(p_id_type) then
    v_value := regexp_replace(upper(v_value), '[\s\-]', '', 'g');
  end if;

  select id into v_id from public.product_identifiers
  where product_id = p_product_id and id_type = p_id_type and value = v_value
    and coalesce(scheme, '') = coalesce(p_scheme, '');
  if v_id is not null then
    return v_id;
  end if;

  insert into public.product_identifiers (product_id, id_type, value, retailer_id, country_code, scheme)
  values (
    p_product_id, p_id_type, v_value,
    case when p_id_type = 'RETAILER_SKU' or app.is_restricted_gtin(app.to_gtin14(p_id_type, v_value)) then p_retailer_id end,
    case when p_id_type = 'RETAILER_SKU' or app.is_restricted_gtin(app.to_gtin14(p_id_type, v_value)) then p_country end,
    case when p_id_type = 'RETAILER_SKU' then p_scheme end
  )
  returning id into v_id;
  return v_id;
end;
$$;

revoke execute on function public.register_product(public.identifier_type, text, text, text, uuid, char, public.product_origin, text) from public;
revoke execute on function public.add_product_identifier(uuid, public.identifier_type, text, uuid, char, text) from public;
grant execute on function public.register_product(public.identifier_type, text, text, text, uuid, char, public.product_origin, text) to authenticated, service_role;
grant execute on function public.add_product_identifier(uuid, public.identifier_type, text, uuid, char, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Prices: feed-reported quantity (distinct from quantity_seen by a person)
-- ---------------------------------------------------------------------------
alter table public.product_prices
  add column quantity_reported integer check (quantity_reported >= 0);
alter table public.product_prices
  add constraint product_prices_reported_only_from_feeds
  check (quantity_reported is null or source_type in ('vendor_feed', 'partner_feed'));
comment on column public.product_prices.quantity_seen is
  'Units a person saw on the shelf at observed_at. An observation, never live inventory.';
comment on column public.product_prices.quantity_reported is
  'Units reported by an authorized feed at observed_at. Only set when an inventory authorization is approved.';

-- Feed rows are idempotent per authorization + source record.
create unique index product_prices_feed_record_uniq
  on public.product_prices (integration_authorization_id, source_ref)
  where integration_authorization_id is not null and source_ref is not null;

-- Stock levels from a feed require an approved inventory authorization.
create or replace function app.check_feed_inventory()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.source_type in ('vendor_feed', 'partner_feed')
     and (new.quantity_reported is not null or new.stock_status <> 'unknown')
     and not exists (
       select 1 from public.integration_authorizations a
       join public.integration_authorizations p on p.id = new.integration_authorization_id
       where a.capability = 'inventory' and a.status = 'approved'
         and a.retailer_id = new.retailer_id and a.provider = p.provider
     ) then
    raise exception 'stock levels from a feed require an approved inventory authorization'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
create trigger product_prices_feed_inventory before insert or update on public.product_prices
  for each row execute function app.check_feed_inventory();

-- ---------------------------------------------------------------------------
-- Stores: one store number per business per retailer market
-- ---------------------------------------------------------------------------
create unique index retail_locations_business_store_uniq
  on public.retail_locations (business_id, retailer_id, country_code, external_store_id)
  where business_id is not null and external_store_id is not null;
