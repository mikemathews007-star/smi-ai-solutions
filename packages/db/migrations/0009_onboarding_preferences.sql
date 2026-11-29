-- 0009_onboarding_preferences.sql
-- Onboarding state and each business's market preferences:
--   * users.onboarding_completed_at
--   * business_sourcing_countries – countries the business buys inventory in
--   * business_marketplaces       – sales destinations the business sells on
-- Also binds users.email to the verified email in the caller's JWT.

alter table public.users add column onboarding_completed_at timestamptz;
grant update (onboarding_completed_at) on public.users to authenticated;

-- The email on a profile must be the email the auth server verified (JWT claim),
-- so a client cannot create a profile under someone else's address.
create or replace function app.current_user_email()
returns text
language sql
stable
set search_path = ''
as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email', '')
$$;
grant execute on function app.current_user_email() to authenticated, service_role;

drop policy users_insert on public.users;
create policy users_insert on public.users for insert to authenticated
  with check (
    id = app.current_user_id()
    and lower(email::text) = lower(app.current_user_email())
  );

-- ---------------------------------------------------------------------------
create table public.business_sourcing_countries (
  business_id   uuid not null references public.businesses (id) on delete cascade,
  country_code  char(2) not null references public.countries (code),
  created_at    timestamptz not null default now(),
  primary key (business_id, country_code)
);

create table public.business_marketplaces (
  business_id     uuid not null references public.businesses (id) on delete cascade,
  marketplace_id  text not null references public.marketplaces (id),
  is_primary      boolean not null default false,
  created_at      timestamptz not null default now(),
  primary key (business_id, marketplace_id)
);
create unique index business_marketplaces_one_primary
  on public.business_marketplaces (business_id) where is_primary;
create index business_marketplaces_marketplace_idx on public.business_marketplaces (marketplace_id);

-- Only marketplaces the platform actually supports can be selected.
create or replace function app.check_business_marketplace()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not exists (select 1 from public.marketplaces where id = new.marketplace_id and is_active) then
    raise exception 'marketplace % is not available yet', new.marketplace_id using errcode = 'check_violation';
  end if;
  return new;
end;
$$;
create trigger business_marketplaces_check before insert or update on public.business_marketplaces
  for each row execute function app.check_business_marketplace();

alter table public.business_sourcing_countries enable row level security;
alter table public.business_marketplaces       enable row level security;

create policy business_sourcing_countries_select on public.business_sourcing_countries for select to authenticated
  using (app.has_permission(business_id, 'business.read'));
create policy business_sourcing_countries_write on public.business_sourcing_countries for all to authenticated
  using (app.has_permission(business_id, 'business.update'))
  with check (app.has_permission(business_id, 'business.update'));

create policy business_marketplaces_select on public.business_marketplaces for select to authenticated
  using (app.has_permission(business_id, 'business.read'));
create policy business_marketplaces_write on public.business_marketplaces for all to authenticated
  using (app.has_permission(business_id, 'business.update'))
  with check (app.has_permission(business_id, 'business.update'));

grant select, insert, update, delete on public.business_sourcing_countries, public.business_marketplaces to authenticated;
grant all on public.business_sourcing_countries, public.business_marketplaces to service_role;
