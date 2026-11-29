-- 0001_foundation.sql
-- Extensions, private helper schema, API roles, shared domains and helper functions.
--
-- Portability: this schema targets vanilla PostgreSQL 15+ and is compatible with
-- Supabase. Supabase already provides the `anon`, `authenticated` and `service_role`
-- roles and the `extensions` schema; the guarded blocks below create them only when
-- they are missing (local development, CI, self-hosted Postgres).

-- ---------------------------------------------------------------------------
-- Extensions (installed into `extensions`, matching Supabase's layout)
-- ---------------------------------------------------------------------------
create schema if not exists extensions;
create extension if not exists citext     with schema extensions;  -- case-insensitive email
create extension if not exists btree_gist with schema extensions;  -- exclusion constraints on scalar types
create extension if not exists pg_trgm    with schema extensions;  -- fuzzy product-title search

-- Private schema for helper functions. Never exposed through the API layer.
create schema if not exists app;

-- ---------------------------------------------------------------------------
-- API roles (Supabase convention). service_role bypasses RLS and is used only by
-- trusted server code (webhooks, workers). It is never shipped to a browser.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end
$$;

grant usage on schema public, extensions to anon, authenticated, service_role;
grant usage on schema app to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Deny by default. Supabase's stock configuration grants ALL on new public tables
-- to anon/authenticated, and PostgreSQL grants EXECUTE on new functions to PUBLIC.
-- Both would undercut the column-level grants used below, so for objects created
-- by the migration role every privilege must be granted explicitly.
-- ---------------------------------------------------------------------------
alter default privileges revoke execute on functions from public;
alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;
alter default privileges in schema app    revoke all on functions from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Request identity
-- Reads the authenticated user's id from the JWT claims that PostgREST/Supabase
-- set per request (`request.jwt.claims`). Self-hosted API code sets the same
-- setting with SET LOCAL inside each transaction, so RLS behaves identically.
-- ---------------------------------------------------------------------------
create or replace function app.current_user_id()
returns uuid
language sql
stable
set search_path = ''
as $$
  select nullif(
    coalesce(
      nullif(current_setting('request.jwt.claim.sub', true), ''),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
    ), ''
  )::uuid
$$;

-- ---------------------------------------------------------------------------
-- Shared domains
-- ---------------------------------------------------------------------------

-- IANA time-zone validation. Declared IMMUTABLE so it can back a domain CHECK.
-- tzdata changes over time only ever add zones or keep old names as links, so a
-- value that was valid at write time stays readable. Validation happens on write.
create or replace function app.is_valid_timezone(tz text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
begin
  if tz is null then
    return true;
  end if;
  perform now() at time zone tz;
  return true;
exception when others then
  return false;
end;
$$;

-- Note: POSIX-style offsets ("+05") are rejected; only IANA region names are allowed.
create domain public.iana_timezone as text
  check (value is null or (value ~ '^[A-Za-z_]+(/[A-Za-z0-9_+\-]+)*$' and app.is_valid_timezone(value)));

-- Monetary amounts are always integer minor units (cents, pence, yen) next to an
-- ISO-4217 currency column. No floats anywhere.
create domain public.money_minor as bigint;

-- Basis points (1/100 of a percent) for margins, ROI and fee percentages.
create domain public.basis_points as integer;

-- ---------------------------------------------------------------------------
-- Generic triggers
-- ---------------------------------------------------------------------------
create or replace function app.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Principle: no fabricated data in production. Tables that hold observed prices,
-- listings, sales or FX rates carry `is_synthetic`. Rows flagged synthetic are
-- rejected unless the session explicitly opts in (tests and local seed scripts:
-- SET app.allow_synthetic = 'on'). Production never sets this.
create or replace function app.guard_synthetic()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.is_synthetic and coalesce(current_setting('app.allow_synthetic', true), 'off') <> 'on' then
    raise exception 'synthetic data is not allowed in this environment (table %)', tg_table_name
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

grant execute on function app.current_user_id(), app.is_valid_timezone(text)
  to anon, authenticated, service_role;
