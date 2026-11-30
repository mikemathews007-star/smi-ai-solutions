-- 0018_ebay_deletion_rate_limits.sql
--   * eBay Marketplace Account Deletion processing (launch blocker B2)
--   * per-user rate limits for write actions (QA-08)

-- ---------------------------------------------------------------------------
-- eBay account deletions. Idempotent per notification; the eBay username is
-- never stored — only the same HMAC used for seller references.
-- ---------------------------------------------------------------------------
create table public.ebay_account_deletions (
  notification_id   text primary key check (length(notification_id) between 1 and 200),
  seller_ref_hash   text not null check (seller_ref_hash ~ '^[0-9a-f]{64}$'),
  listings_removed  integer not null default 0,
  connections_removed integer not null default 0,
  received_at       timestamptz not null default now(),
  processed_at      timestamptz
);
alter table public.ebay_account_deletions enable row level security;
create policy ebay_account_deletions_writer on public.ebay_account_deletions for all to marketplace_writer using (true) with check (true);
grant select, insert, update on public.ebay_account_deletions to marketplace_writer;
grant all on public.ebay_account_deletions to service_role;

-- Erases what the platform holds about one eBay user: cached listings by that seller
-- and any connection to that eBay account. Callable only by marketplace_writer.
create or replace function app.ebay_forget_user(p_seller_ref_hash text, p_external_ids text[])
returns table (listings_removed integer, connections_removed integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  l integer;
  c integer;
begin
  if p_seller_ref_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid seller reference' using errcode = 'invalid_parameter_value';
  end if;
  delete from public.marketplace_listings where seller_ref_hash = p_seller_ref_hash;
  get diagnostics l = row_count;
  delete from public.integration_connections
   where provider = 'ebay' and external_account_id = any(coalesce(p_external_ids, '{}'));
  get diagnostics c = row_count;
  return query select l, c;
end;
$$;
revoke execute on function app.ebay_forget_user(text, text[]) from public;
grant execute on function app.ebay_forget_user(text, text[]) to marketplace_writer;

-- ---------------------------------------------------------------------------
-- Rate limits: fixed windows per (bucket, user). Database-backed so limits hold
-- across server instances. Old windows are pruned opportunistically.
-- ---------------------------------------------------------------------------
create table app.rate_limit_counters (
  bucket        text not null check (bucket ~ '^[a-z_.]{1,60}$'),
  subject       uuid not null,
  window_start  timestamptz not null,
  hits          integer not null default 0,
  primary key (bucket, subject, window_start)
);

create or replace function public.hit_rate_limit(p_bucket text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
  v_window timestamptz;
  v_hits integer;
begin
  if v_user is null then
    raise exception 'authentication required' using errcode = 'insufficient_privilege';
  end if;
  if p_limit < 1 or p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception 'invalid rate limit' using errcode = 'invalid_parameter_value';
  end if;
  v_window := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into app.rate_limit_counters as r (bucket, subject, window_start, hits)
  values (p_bucket, v_user, v_window, 1)
  on conflict (bucket, subject, window_start) do update set hits = r.hits + 1
  returning hits into v_hits;
  if random() < 0.01 then
    delete from app.rate_limit_counters where window_start < now() - interval '2 days';
  end if;
  return v_hits <= p_limit;
end;
$$;
revoke execute on function public.hit_rate_limit(text, integer, integer) from public;
grant execute on function public.hit_rate_limit(text, integer, integer) to authenticated;
