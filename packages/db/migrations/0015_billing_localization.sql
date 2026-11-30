-- 0015_billing_localization.sql
-- SaaS subscription foundation and localization flags.
--
--   * Plans carry entitlements (limits + features) and an optional trial length.
--     Plans, prices and entitlements are DATA (seeded from seeds/billing-plans.json),
--     never constants in application code.
--   * Prices are hypotheses until approved (approved_at); live billing refuses unapproved prices.
--   * Subscriptions can come from Stripe or from the development simulator.
--   * Effective plan, limits and features are resolved in the database and limits
--     are enforced by triggers, so every client path is covered.
--   * billing_invoices mirrors Stripe invoices (billing history).
--   * billing_writer: the only role (besides service_role) that writes billing data.
--   * UI locales en-GB, en-CA, en-AU and de-DE are enabled.

-- ---------------------------------------------------------------------------
-- Plans and prices
-- ---------------------------------------------------------------------------
alter table public.plans
  add column trial_days integer not null default 0 check (trial_days between 0 and 90),
  add column is_default boolean not null default false;
create unique index plans_one_default on public.plans (is_default) where is_default;

alter table public.plan_prices
  -- NULL = a pricing hypothesis. Live billing only sells approved prices.
  add column approved_at timestamptz;

-- ---------------------------------------------------------------------------
-- Subscriptions: provider and scheduled changes
-- ---------------------------------------------------------------------------
create type public.billing_provider as enum ('stripe', 'simulated');

alter table public.subscriptions
  add column provider public.billing_provider not null default 'stripe',
  add column livemode boolean not null default false,
  -- A downgrade scheduled for the end of the current period.
  add column pending_plan_code text references public.plans (code),
  add column pending_plan_price_id uuid references public.plan_prices (id),
  add column pending_change_at timestamptz,
  add column stripe_schedule_id text check (stripe_schedule_id ~ '^sub_sched_[A-Za-z0-9]+$'),
  add constraint subscriptions_provider_ids check (provider = 'stripe' or stripe_subscription_id is null),
  add constraint subscriptions_pending check ((pending_plan_code is null) = (pending_change_at is null));

-- Simulated subscriptions have no Stripe customer.
alter table public.billing_accounts alter column stripe_customer_id drop not null;

-- ---------------------------------------------------------------------------
-- Billing history
-- ---------------------------------------------------------------------------
create type public.invoice_status as enum ('draft', 'open', 'paid', 'void', 'uncollectible');

create table public.billing_invoices (
  id                    uuid primary key default gen_random_uuid(),
  business_id           uuid not null references public.businesses (id) on delete cascade,
  subscription_id       uuid references public.subscriptions (id) on delete set null,
  provider              public.billing_provider not null,
  provider_invoice_id   text not null,
  number                text,
  status                public.invoice_status not null,
  currency_code         char(3) not null references public.currencies (code),
  amount_due_minor      public.money_minor not null check (amount_due_minor >= 0),
  amount_paid_minor     public.money_minor not null default 0 check (amount_paid_minor >= 0),
  tax_minor             public.money_minor,
  period_start          timestamptz,
  period_end            timestamptz,
  description           text,
  hosted_invoice_url    text check (hosted_invoice_url ~ '^https://'),
  invoice_pdf_url       text check (invoice_pdf_url ~ '^https://'),
  livemode              boolean not null default false,
  issued_at             timestamptz not null,
  paid_at               timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (provider, provider_invoice_id)
);
create index billing_invoices_business_idx on public.billing_invoices (business_id, issued_at desc);
create trigger billing_invoices_updated_at before update on public.billing_invoices
  for each row execute function app.set_updated_at();

alter table public.billing_invoices enable row level security;
create policy billing_invoices_read on public.billing_invoices for select to authenticated
  using (app.has_permission(business_id, 'billing.read'));
grant select on public.billing_invoices to authenticated;
grant all on public.billing_invoices to service_role;

-- ---------------------------------------------------------------------------
-- Effective plan, entitlements and usage
-- ---------------------------------------------------------------------------
-- Statuses that keep paid access: trialing, active, and past_due (Stripe is
-- still retrying payment). Everything else falls back to the default plan.
create or replace function app.effective_plan(p_business_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select s.plan_code from public.subscriptions s
     where s.business_id = p_business_id and s.status in ('trialing', 'active', 'past_due')
     order by s.created_at desc limit 1),
    (select code from public.plans where is_default and is_active limit 1))
$$;

-- Limit for a key: NULL = unlimited. With no plans configured at all (e.g. a
-- fresh database), nothing is limited.
create or replace function app.plan_limit(p_business_id uuid, p_key text)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p.code is null then null
    when not (p.entitlements -> 'limits' ? p_key) then 0      -- unknown to the plan → not included
    when p.entitlements -> 'limits' -> p_key = 'null'::jsonb then null
    else (p.entitlements -> 'limits' ->> p_key)::bigint
  end
  from (select app.effective_plan(p_business_id) as code) e
  left join public.plans p on p.code = e.code
$$;

create or replace function app.has_feature(p_business_id uuid, p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case when p.code is null then true
              else coalesce((p.entitlements -> 'features' ->> p_key)::boolean, false) end
  from (select app.effective_plan(p_business_id) as code) e
  left join public.plans p on p.code = e.code
$$;

-- Current usage per limit key (readable by members of the business).
create or replace function public.business_usage(p_business_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not app.is_member(p_business_id) then
    raise exception 'permission denied' using errcode = 'insufficient_privilege';
  end if;
  return jsonb_build_object(
    'members', (select count(*) from public.business_memberships where business_id = p_business_id and status = 'active')
             + (select count(*) from public.business_invitations where business_id = p_business_id
                  and accepted_at is null and revoked_at is null and expires_at > now()),
    'active_lots', (select count(*) from public.inventory_items where business_id = p_business_id and quantity_on_hand > 0 and not is_archived),
    'watchlist_items', (select count(*) from public.watchlist_items where business_id = p_business_id),
    'saved_calculations', (select count(*) from public.profit_calculations where business_id = p_business_id)
  );
end;
$$;

create or replace function public.business_entitlements(p_business_id uuid)
returns table (plan_code text, entitlements jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  select e.code, coalesce(p.entitlements, '{}'::jsonb)
  from (select app.effective_plan(p_business_id) as code) e
  left join public.plans p on p.code = e.code
  where app.is_member(p_business_id)
$$;

revoke execute on function public.business_usage(uuid) from public;
revoke execute on function public.business_entitlements(uuid) from public;
grant execute on function public.business_usage(uuid), public.business_entitlements(uuid) to authenticated, service_role;
grant execute on function app.plan_limit(uuid, text), app.has_feature(uuid, text), app.effective_plan(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Limit enforcement (SQLSTATE PLN01 = plan limit, PLN02 = feature not in plan)
-- ---------------------------------------------------------------------------
create or replace function app.enforce_plan_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key   text := tg_argv[0];
  v_limit bigint := app.plan_limit(new.business_id, v_key);
  v_used  bigint;
begin
  if v_limit is null then
    return new;
  end if;
  v_used := case v_key
    when 'members' then
      (select count(*) from public.business_memberships where business_id = new.business_id and status = 'active')
      + case when tg_table_name = 'business_invitations' then
          (select count(*) from public.business_invitations where business_id = new.business_id
             and accepted_at is null and revoked_at is null and expires_at > now())
        else 0 end
    when 'active_lots' then (select count(*) from public.inventory_items where business_id = new.business_id and quantity_on_hand > 0 and not is_archived)
    when 'watchlist_items' then (select count(*) from public.watchlist_items where business_id = new.business_id)
    when 'saved_calculations' then (select count(*) from public.profit_calculations where business_id = new.business_id)
  end;
  if v_used >= v_limit then
    raise exception 'plan limit reached: % (% of %)', v_key, v_used, v_limit
      using errcode = 'PLN01', detail = v_key, hint = v_limit::text;
  end if;
  return new;
end;
$$;

-- The owner row created with a new business is always allowed.
create trigger business_memberships_plan_limit before insert on public.business_memberships
  for each row when (new.role <> 'owner' and new.status = 'active') execute function app.enforce_plan_limit('members');
create trigger business_invitations_plan_limit before insert on public.business_invitations
  for each row execute function app.enforce_plan_limit('members');
create trigger inventory_items_plan_limit before insert on public.inventory_items
  for each row execute function app.enforce_plan_limit('active_lots');
create trigger watchlist_items_plan_limit before insert on public.watchlist_items
  for each row execute function app.enforce_plan_limit('watchlist_items');
create trigger profit_calculations_plan_limit before insert on public.profit_calculations
  for each row execute function app.enforce_plan_limit('saved_calculations');

-- Feature: sharing discoveries with the community.
create or replace function app.enforce_community_feature()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.visibility = 'community' and not app.has_feature(new.business_id, 'community_sharing') then
    raise exception 'feature not in plan: community_sharing' using errcode = 'PLN02', detail = 'community_sharing';
  end if;
  return new;
end;
$$;
create trigger discoveries_plan_feature before insert or update of visibility on public.discoveries
  for each row execute function app.enforce_community_feature();

-- ---------------------------------------------------------------------------
-- billing_writer: webhook handler and simulator. No tenant data access.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select from pg_roles where rolname = 'billing_writer') then
    create role billing_writer nologin;
  end if;
end;
$$;
grant usage on schema public, app to billing_writer;
grant select on public.plans, public.plan_prices, public.currencies to billing_writer;
grant select (id, base_currency, home_country, name, deleted_at) on public.businesses to billing_writer;
grant select, insert, update on public.subscriptions, public.billing_accounts, public.billing_invoices to billing_writer;
grant select, insert, update on public.stripe_events to billing_writer;
grant execute on function app.set_updated_at() to billing_writer;

create policy plans_writer_read on public.plans for select to billing_writer using (true);
create policy plan_prices_writer_read on public.plan_prices for select to billing_writer using (true);
create policy subscriptions_writer on public.subscriptions for all to billing_writer using (true) with check (true);
create policy billing_accounts_writer on public.billing_accounts for all to billing_writer using (true) with check (true);
create policy billing_invoices_writer on public.billing_invoices for all to billing_writer using (true) with check (true);
create policy stripe_events_writer on public.stripe_events for all to billing_writer using (true) with check (true);
create policy businesses_billing_writer on public.businesses for select to billing_writer using (deleted_at is null);
create policy currencies_billing_writer on public.currencies for select to billing_writer using (true);

-- ---------------------------------------------------------------------------
-- Localization: UI catalogs now ship for these locales.
-- ---------------------------------------------------------------------------
update public.locales set is_ui_supported = true where tag in ('en-US', 'en-GB', 'en-CA', 'en-AU', 'de-DE');
