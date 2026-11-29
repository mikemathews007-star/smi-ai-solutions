-- 0007_platform.sql
-- Plans & subscriptions (mirrors Stripe; written only by the webhook handler),
-- notifications, connected integrations (encrypted OAuth tokens), integration logs.

-- ---------------------------------------------------------------------------
-- Plans and prices. No plans or prices are seeded: pricing is a business decision
-- that has not been made. plan_prices supports one price per currency/interval,
-- so customers in each country can be billed in their own currency.
-- ---------------------------------------------------------------------------
create table public.plans (
  code          text primary key check (code ~ '^[a-z0-9_]+$'),
  name          text not null,
  description   text,
  entitlements  jsonb not null default '{}'::jsonb check (jsonb_typeof(entitlements) = 'object'),
  is_active     boolean not null default true,
  sort_order    integer not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create trigger plans_updated_at before update on public.plans
  for each row execute function app.set_updated_at();

create type public.billing_interval as enum ('month', 'year');

create table public.plan_prices (
  id                 uuid primary key default gen_random_uuid(),
  plan_code          text not null references public.plans (code),
  currency_code      char(3) not null references public.currencies (code),
  billing_interval   public.billing_interval not null,
  unit_amount_minor  public.money_minor not null check (unit_amount_minor >= 0),
  stripe_price_id    text unique check (stripe_price_id ~ '^price_[A-Za-z0-9]+$'),
  is_active          boolean not null default true,
  created_at         timestamptz not null default now()
);
create unique index plan_prices_active_uniq
  on public.plan_prices (plan_code, currency_code, billing_interval) where is_active;

-- One billing account (Stripe customer) per business.
create table public.billing_accounts (
  business_id         uuid primary key references public.businesses (id) on delete cascade,
  stripe_customer_id  text not null unique check (stripe_customer_id ~ '^cus_[A-Za-z0-9]+$'),
  billing_email       extensions.citext,
  billing_country     char(2) references public.countries (code),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create trigger billing_accounts_updated_at before update on public.billing_accounts
  for each row execute function app.set_updated_at();

-- Stripe subscription statuses, verbatim.
create type public.subscription_status as enum (
  'incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused'
);

create table public.subscriptions (
  id                      uuid primary key default gen_random_uuid(),
  business_id             uuid not null references public.businesses (id) on delete cascade,
  plan_code               text not null references public.plans (code),
  plan_price_id           uuid references public.plan_prices (id),
  status                  public.subscription_status not null,
  stripe_subscription_id  text unique check (stripe_subscription_id ~ '^sub_[A-Za-z0-9]+$'),
  currency_code           char(3) references public.currencies (code),
  seats                   integer not null default 1 check (seats >= 1),
  trial_ends_at           timestamptz,
  current_period_start    timestamptz,
  current_period_end      timestamptz,
  cancel_at_period_end    boolean not null default false,
  canceled_at             timestamptz,
  last_stripe_event_id    text,
  last_stripe_event_at    timestamptz,   -- ignore out-of-order webhook events older than this
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  check (current_period_end is null or current_period_start is null or current_period_end > current_period_start)
);
-- At most one live subscription per business.
create unique index subscriptions_one_live_per_business
  on public.subscriptions (business_id)
  where status in ('incomplete', 'trialing', 'active', 'past_due', 'unpaid', 'paused');
create trigger subscriptions_updated_at before update on public.subscriptions
  for each row execute function app.set_updated_at();

-- Webhook idempotency: each Stripe event id is processed once.
create table public.stripe_events (
  id            text primary key check (id ~ '^evt_[A-Za-z0-9]+$'),
  type          text not null,
  received_at   timestamptz not null default now(),
  processed_at  timestamptz,
  error         text
);

-- ---------------------------------------------------------------------------
-- Notifications
-- ---------------------------------------------------------------------------
create type public.notification_channel as enum ('in_app', 'email', 'push');
create type public.delivery_status      as enum ('pending', 'sent', 'failed', 'skipped');

create table public.notifications (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references public.users (id) on delete cascade,
  business_id      uuid references public.businesses (id) on delete cascade,
  type             text not null check (type ~ '^[a-z_]+\.[a-z_]+$'),   -- e.g. 'watchlist.margin_reached'
  channel          public.notification_channel not null default 'in_app',
  locale           text references public.locales (tag),
  title            text not null,
  body             text,
  data             jsonb not null default '{}'::jsonb,
  delivery_status  public.delivery_status not null default 'pending',
  delivery_error   text,
  sent_at          timestamptz,
  read_at          timestamptz,
  created_at       timestamptz not null default now()
);
create index notifications_user_unread_idx on public.notifications (user_id, created_at desc) where read_at is null;
create index notifications_pending_idx on public.notifications (created_at) where delivery_status = 'pending';

create table public.notification_preferences (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.users (id) on delete cascade,
  business_id  uuid references public.businesses (id) on delete cascade,
  type         text not null check (type ~ '^[a-z_]+\.([a-z_]+|\*)$'),
  channel      public.notification_channel not null,
  enabled      boolean not null,
  updated_at   timestamptz not null default now()
);
create unique index notification_preferences_uniq
  on public.notification_preferences (user_id, business_id, type, channel) nulls not distinct;

-- ---------------------------------------------------------------------------
-- Connected integrations (e.g. a seller's eBay account via OAuth).
-- Tokens are envelope-encrypted by the application before storage (key id in
-- token_key_id); the database never sees plaintext. Token columns are not
-- granted to client roles at all.
-- ---------------------------------------------------------------------------
create type public.connection_status as enum ('active', 'expired', 'revoked', 'error');

create table public.integration_connections (
  id                        uuid primary key default gen_random_uuid(),
  business_id               uuid not null references public.businesses (id) on delete cascade,
  provider                  text not null check (provider ~ '^[a-z0-9_]+$'),
  marketplace_id            text references public.marketplaces (id),
  external_account_id       text not null,
  display_name              text,
  scopes                    text[] not null default '{}',
  status                    public.connection_status not null default 'active',
  access_token_ciphertext   bytea,
  refresh_token_ciphertext  bytea,
  token_key_id              text,
  access_token_expires_at   timestamptz,
  refresh_token_expires_at  timestamptz,
  connected_by              uuid references public.users (id),
  last_synced_at            timestamptz,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now(),
  unique (business_id, provider, external_account_id),
  unique (id, business_id),
  check ((access_token_ciphertext is null and refresh_token_ciphertext is null) or token_key_id is not null)
);
create trigger integration_connections_updated_at before update on public.integration_connections
  for each row execute function app.set_updated_at();

-- ---------------------------------------------------------------------------
-- Integration logs — outbound API calls and inbound webhooks. Sanitized: secrets,
-- tokens and auth headers must never be logged; a constraint rejects the common keys.
-- Retention: 90 days (scheduled purge job; see DATABASE.md).
-- ---------------------------------------------------------------------------
create type public.integration_direction as enum ('outbound', 'inbound');
create type public.integration_result    as enum ('success', 'client_error', 'server_error', 'rate_limited', 'timeout', 'network_error', 'rejected');

create table public.integration_logs (
  id             bigint generated always as identity primary key,
  business_id    uuid references public.businesses (id) on delete cascade,  -- NULL = platform-level call
  connection_id  uuid references public.integration_connections (id) on delete set null,
  provider       text not null check (provider ~ '^[a-z0-9_]+$'),
  operation      text not null,
  direction      public.integration_direction not null,
  result         public.integration_result not null,
  http_status    smallint check (http_status between 100 and 599),
  duration_ms    integer check (duration_ms >= 0),
  request_id     text,
  error_code     text,
  error_message  text check (length(error_message) <= 2000),
  metadata       jsonb not null default '{}'::jsonb,
  occurred_at    timestamptz not null default now(),
  constraint integration_logs_no_secrets check (
    not (metadata ?| array['access_token', 'refresh_token', 'authorization', 'password',
                           'client_secret', 'api_key', 'token', 'secret', 'cookie'])
  )
);
create index integration_logs_business_time_idx on public.integration_logs (business_id, occurred_at desc) where business_id is not null;
create index integration_logs_provider_time_idx on public.integration_logs (provider, occurred_at desc);
create index integration_logs_errors_idx on public.integration_logs (occurred_at desc) where result <> 'success';

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.plans                    enable row level security;
alter table public.plan_prices              enable row level security;
alter table public.billing_accounts         enable row level security;
alter table public.subscriptions            enable row level security;
alter table public.stripe_events            enable row level security;
alter table public.notifications            enable row level security;
alter table public.notification_preferences enable row level security;
alter table public.integration_connections  enable row level security;
alter table public.integration_logs         enable row level security;

-- Pricing page is public.
create policy plans_read       on public.plans       for select to anon, authenticated using (is_active);
create policy plan_prices_read on public.plan_prices for select to anon, authenticated using (is_active);

-- Billing: owners/admins read; only the server (service_role, via Stripe webhooks) writes.
create policy billing_accounts_read on public.billing_accounts for select to authenticated
  using (app.has_permission(business_id, 'billing.read'));
create policy subscriptions_read on public.subscriptions for select to authenticated
  using (app.has_permission(business_id, 'billing.read'));
-- stripe_events: no client policies at all.

-- Notifications: a user sees their own, and only while still a member of the
-- business the notification is about.
create policy notifications_select on public.notifications for select to authenticated
  using (user_id = app.current_user_id() and (business_id is null or app.is_member(business_id)));
create policy notifications_update on public.notifications for update to authenticated
  using (user_id = app.current_user_id()) with check (user_id = app.current_user_id());
create policy notifications_delete on public.notifications for delete to authenticated
  using (user_id = app.current_user_id());

create policy notification_preferences_all on public.notification_preferences for all to authenticated
  using (user_id = app.current_user_id())
  with check (user_id = app.current_user_id() and (business_id is null or app.is_member(business_id)));

-- Connections: visible to integrations.read, disconnect needs integrations.manage.
-- Creation/token refresh happens server-side (OAuth callback) as service_role.
create policy integration_connections_select on public.integration_connections for select to authenticated
  using (app.has_permission(business_id, 'integrations.read'));
create policy integration_connections_delete on public.integration_connections for delete to authenticated
  using (app.has_permission(business_id, 'integrations.manage'));

create policy integration_logs_select on public.integration_logs for select to authenticated
  using (business_id is not null and app.has_permission(business_id, 'integrations.read'));

grant select on public.plans, public.plan_prices to anon, authenticated;
grant select on public.billing_accounts, public.subscriptions to authenticated;
grant select, delete on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
grant select, insert, update, delete on public.notification_preferences to authenticated;
-- Column-level: token ciphertext and key id are never readable by clients.
grant select (id, business_id, provider, marketplace_id, external_account_id, display_name, scopes, status,
              access_token_expires_at, refresh_token_expires_at, connected_by, last_synced_at, created_at, updated_at)
  on public.integration_connections to authenticated;
grant delete on public.integration_connections to authenticated;
grant select on public.integration_logs to authenticated;

grant all on public.plans, public.plan_prices, public.billing_accounts, public.subscriptions, public.stripe_events,
             public.notifications, public.notification_preferences, public.integration_connections,
             public.integration_logs to service_role;
