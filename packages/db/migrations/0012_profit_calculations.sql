-- 0012_profit_calculations.sql
-- Saved profit calculations: PROJECTIONS (estimates), stored as an immutable
-- snapshot of every input in its ORIGINAL currency, the exact exchange rates
-- used, and the results. Actual financial results live in purchases/sales and
-- are never written here.

create table public.profit_calculations (
  id                  uuid primary key default gen_random_uuid(),
  business_id         uuid not null references public.businesses (id) on delete cascade,
  product_id          uuid references public.products (id) on delete set null,
  name                text not null check (length(btrim(name)) between 1 and 200),
  kind                text not null default 'estimate' check (kind = 'estimate'),
  calc_version        text not null,
  result_currency     char(3) not null references public.currencies (code),
  -- Inputs exactly as entered (amounts as decimal strings with their currencies).
  inputs              jsonb not null check (jsonb_typeof(inputs) = 'object'),
  -- Rates used: [{from, to, rate, rateDate, source, provider}]
  fx_snapshot         jsonb not null default '[]'::jsonb check (jsonb_typeof(fx_snapshot) = 'array'),
  -- Results as computed at save time (decimal strings).
  outputs             jsonb not null check (jsonb_typeof(outputs) = 'object'),
  -- Key figures as columns for listing and sorting (result currency, minor units).
  revenue_minor       public.money_minor not null,
  net_profit_minor    public.money_minor not null,
  margin_bps          public.basis_points,
  roi_bps             public.basis_points,
  created_by          uuid references public.users (id),
  created_at          timestamptz not null default now()
);
create index profit_calculations_business_idx on public.profit_calculations (business_id, created_at desc);
create index profit_calculations_product_idx on public.profit_calculations (business_id, product_id) where product_id is not null;

-- Snapshots are immutable: corrections are new calculations.
create or replace function app.profit_calculations_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'saved calculations cannot be changed; save a new calculation instead'
    using errcode = 'insufficient_privilege';
end;
$$;
create trigger profit_calculations_no_update before update on public.profit_calculations
  for each row execute function app.profit_calculations_immutable();

alter table public.profit_calculations enable row level security;
create policy profit_calculations_select on public.profit_calculations for select to authenticated
  using (app.has_permission(business_id, 'sourcing.read'));
create policy profit_calculations_insert on public.profit_calculations for insert to authenticated
  with check (app.has_permission(business_id, 'sourcing.write') and created_by = app.current_user_id());
create policy profit_calculations_delete on public.profit_calculations for delete to authenticated
  using (app.has_permission(business_id, 'sourcing.write'));

grant select, insert, delete on public.profit_calculations to authenticated;
grant all on public.profit_calculations to service_role;
