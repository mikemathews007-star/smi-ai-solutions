-- 0003_identity_tenancy.sql
-- Users, businesses (tenants), memberships, role-based permissions, invitations,
-- audit log. Every individual reseller gets a business of kind 'individual'
-- (created by the app on sign-up), so one tenancy model serves both audiences.

create type public.business_kind     as enum ('individual', 'business');
create type public.member_role       as enum ('owner', 'admin', 'manager', 'member', 'viewer');
create type public.membership_status as enum ('invited', 'active', 'suspended');

-- ---------------------------------------------------------------------------
-- Users. id = the auth provider's subject (Supabase: auth.users.id). Credentials
-- are never stored here. On Supabase an extra FK to auth.users may be added
-- (see docs/architecture/DATABASE.md).
-- ---------------------------------------------------------------------------
create table public.users (
  id                  uuid primary key,
  email               extensions.citext not null unique
                      check (length(email) <= 320 and email::text ~ '^[^@\s]+@[^@\s]+$'),
  display_name        text check (length(display_name) <= 200),
  locale              text    not null default 'en-US' references public.locales (tag),
  timezone            public.iana_timezone not null default 'UTC',
  preferred_currency  char(3) references public.currencies (code),
  home_country        char(2) references public.countries (code),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  deleted_at          timestamptz
);
create trigger users_updated_at before update on public.users
  for each row execute function app.set_updated_at();

-- ---------------------------------------------------------------------------
-- Businesses (tenants)
-- ---------------------------------------------------------------------------
create table public.businesses (
  id              uuid primary key default gen_random_uuid(),
  name            text not null check (length(btrim(name)) between 1 and 200),
  kind            public.business_kind not null default 'individual',
  legal_name      text check (length(legal_name) <= 300),
  base_currency   char(3) not null references public.currencies (code),  -- reporting currency
  home_country    char(2) not null references public.countries (code),
  default_locale  text    not null default 'en-US' references public.locales (tag),
  timezone        public.iana_timezone not null default 'UTC',            -- defines "business day" for reports
  created_by      uuid not null references public.users (id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz
);
create index businesses_created_by_idx on public.businesses (created_by);
create trigger businesses_updated_at before update on public.businesses
  for each row execute function app.set_updated_at();

-- ---------------------------------------------------------------------------
-- Memberships
-- ---------------------------------------------------------------------------
create table public.business_memberships (
  business_id  uuid not null references public.businesses (id) on delete cascade,
  user_id      uuid not null references public.users (id) on delete cascade,
  role         public.member_role not null,
  status       public.membership_status not null default 'active',
  invited_by   uuid references public.users (id),
  joined_at    timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (business_id, user_id)
);
create index business_memberships_user_idx on public.business_memberships (user_id) where status = 'active';
create trigger business_memberships_updated_at before update on public.business_memberships
  for each row execute function app.set_updated_at();

-- Invitations (team management UI ships later; the model exists now).
create table public.business_invitations (
  id           uuid primary key default gen_random_uuid(),
  business_id  uuid not null references public.businesses (id) on delete cascade,
  email        extensions.citext not null,
  role         public.member_role not null check (role <> 'owner'),
  token_hash   bytea not null unique,           -- only a hash of the emailed token is stored
  invited_by   uuid not null references public.users (id),
  expires_at   timestamptz not null,
  accepted_at  timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz not null default now()
);
create unique index business_invitations_open_uniq
  on public.business_invitations (business_id, email)
  where accepted_at is null and revoked_at is null;

-- ---------------------------------------------------------------------------
-- Role → permission matrix. Versioned here so RLS and the API share one source.
-- ---------------------------------------------------------------------------
create table public.role_permissions (
  role        public.member_role not null,
  permission  text not null check (permission ~ '^[a-z_]+\.[a-z_]+$'),
  primary key (role, permission)
);

insert into public.role_permissions (role, permission)
select r::public.member_role, p
from (values
  -- permission            owner admin manager member viewer
  ('business.read',        true, true,  true,   true,  true),
  ('business.update',      true, true,  false,  false, false),
  ('business.delete',      true, false, false,  false, false),
  ('members.read',         true, true,  true,   true,  true),
  ('members.manage',       true, true,  false,  false, false),
  ('billing.read',         true, true,  false,  false, false),
  ('billing.manage',       true, false, false,  false, false),
  ('sourcing.read',        true, true,  true,   true,  true),
  ('sourcing.write',       true, true,  true,   true,  false),
  ('watchlists.read',      true, true,  true,   true,  true),
  ('watchlists.write',     true, true,  true,   true,  false),
  ('inventory.read',       true, true,  true,   true,  true),
  ('inventory.write',      true, true,  true,   true,  false),
  ('purchases.read',       true, true,  true,   true,  false),
  ('purchases.write',      true, true,  true,   true,  false),
  ('sales.read',           true, true,  true,   true,  true),
  ('sales.write',          true, true,  true,   false, false),
  ('expenses.read',        true, true,  true,   false, false),
  ('expenses.write',       true, true,  true,   false, false),
  ('integrations.read',    true, true,  true,   false, false),
  ('integrations.manage',  true, true,  false,  false, false),
  ('audit.read',           true, true,  false,  false, false)
) as m(p, owner, admin, manager, member, viewer)
cross join lateral (values
  ('owner', m.owner), ('admin', m.admin), ('manager', m.manager),
  ('member', m.member), ('viewer', m.viewer)
) as x(r, allowed)
where x.allowed;

-- ---------------------------------------------------------------------------
-- Authorization helpers. SECURITY DEFINER so policies can consult memberships
-- without recursive RLS evaluation; search_path is pinned to prevent hijacking.
-- ---------------------------------------------------------------------------
create or replace function app.is_member(p_business uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.business_memberships m
    join public.businesses b on b.id = m.business_id
    where m.business_id = p_business
      and m.user_id = app.current_user_id()
      and m.status = 'active'
      and b.deleted_at is null
  )
$$;

create or replace function app.has_permission(p_business uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.business_memberships m
    join public.businesses b        on b.id = m.business_id
    join public.role_permissions rp on rp.role = m.role
    where m.business_id = p_business
      and m.user_id = app.current_user_id()
      and m.status = 'active'
      and b.deleted_at is null
      and rp.permission = p_permission
  )
$$;

create or replace function app.member_role(p_business uuid)
returns public.member_role
language sql
stable
security definer
set search_path = ''
as $$
  select m.role
  from public.business_memberships m
  where m.business_id = p_business
    and m.user_id = app.current_user_id()
    and m.status = 'active'
$$;

create or replace function app.shares_business(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.business_memberships mine
    join public.business_memberships theirs on theirs.business_id = mine.business_id
    where mine.user_id = app.current_user_id()
      and mine.status = 'active'
      and theirs.user_id = p_user
  )
$$;

-- The creator of a business automatically becomes its owner.
create or replace function app.add_creator_as_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.business_memberships (business_id, user_id, role, status, joined_at)
  values (new.id, new.created_by, 'owner', 'active', now());
  return new;
end;
$$;
create trigger businesses_add_owner after insert on public.businesses
  for each row execute function app.add_creator_as_owner();

-- Membership integrity:
--  * only an owner may grant, change or remove the owner role;
--  * a business must always keep at least one active owner.
-- Trusted server code (no JWT subject, e.g. service_role) is exempt from the
-- first rule but never from the second.
create or replace function app.guard_memberships()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor         uuid := app.current_user_id();
  v_touches_owner boolean;
  v_remaining     integer;
begin
  v_touches_owner :=
       (tg_op in ('UPDATE', 'DELETE') and old.role = 'owner')
    or (tg_op in ('INSERT', 'UPDATE') and new.role = 'owner');

  -- Allow the creator-as-owner bootstrap (no owner exists yet for a new business).
  if v_touches_owner and v_actor is not null and tg_op = 'INSERT'
     and not exists (select 1 from public.business_memberships
                     where business_id = new.business_id and role = 'owner') then
    v_touches_owner := false;
  end if;

  if v_touches_owner and v_actor is not null then
    if coalesce(app.member_role(coalesce(new.business_id, old.business_id)) = 'owner', false) is false then
      raise exception 'only an owner can grant, change or remove the owner role'
        using errcode = 'insufficient_privilege';
    end if;
  end if;

  if tg_op in ('UPDATE', 'DELETE') and old.role = 'owner' and old.status = 'active' then
    if tg_op = 'DELETE' or new.role <> 'owner' or new.status <> 'active' then
      select count(*) into v_remaining
      from public.business_memberships
      where business_id = old.business_id
        and role = 'owner' and status = 'active'
        and user_id <> old.user_id;
      -- Deleting the whole business cascades here; allow that.
      if v_remaining = 0 and exists (select 1 from public.businesses where id = old.business_id) then
        raise exception 'a business must keep at least one active owner'
          using errcode = 'check_violation';
      end if;
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;
create trigger business_memberships_guard
  before insert or update or delete on public.business_memberships
  for each row execute function app.guard_memberships();

-- ---------------------------------------------------------------------------
-- Audit log (append-only; written by triggers / trusted server code only)
-- ---------------------------------------------------------------------------
create table public.audit_log (
  id             bigint generated always as identity primary key,
  business_id    uuid,          -- no FK: audit history outlives deleted businesses
  actor_user_id  uuid,
  action         text not null,
  entity_table   text not null,
  entity_id      text,
  old_data       jsonb,
  new_data       jsonb,
  occurred_at    timestamptz not null default now()
);
create index audit_log_business_time_idx on public.audit_log (business_id, occurred_at desc);

create or replace function app.audit_memberships()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (business_id, actor_user_id, action, entity_table, entity_id, old_data, new_data)
  values (
    coalesce(new.business_id, old.business_id),
    app.current_user_id(),
    lower(tg_op),
    tg_table_name,
    coalesce(new.user_id, old.user_id)::text,
    case when tg_op <> 'INSERT' then jsonb_build_object('role', old.role, 'status', old.status) end,
    case when tg_op <> 'DELETE' then jsonb_build_object('role', new.role, 'status', new.status) end
  );
  return null;
end;
$$;
create trigger business_memberships_audit
  after insert or update or delete on public.business_memberships
  for each row execute function app.audit_memberships();

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.users                enable row level security;
alter table public.businesses           enable row level security;
alter table public.business_memberships enable row level security;
alter table public.business_invitations enable row level security;
alter table public.role_permissions     enable row level security;
alter table public.audit_log            enable row level security;

-- users: see yourself and teammates; edit only your own profile fields.
create policy users_select on public.users for select to authenticated
  using (id = app.current_user_id() or app.shares_business(id));
create policy users_insert on public.users for insert to authenticated
  with check (id = app.current_user_id());
create policy users_update on public.users for update to authenticated
  using (id = app.current_user_id()) with check (id = app.current_user_id());

-- businesses
-- The second branch only matters during INSERT ... RETURNING: PostgreSQL checks
-- the SELECT policy before the AFTER trigger has created the owner membership.
-- Once any membership exists, visibility is decided by membership alone, so a
-- creator who is later removed loses access.
create or replace function app.is_unclaimed_creator(p_business uuid, p_created_by uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_created_by = app.current_user_id()
     and not exists (select 1 from public.business_memberships where business_id = p_business)
$$;

create policy businesses_select on public.businesses for select to authenticated
  using (app.is_member(id) or app.is_unclaimed_creator(id, created_by));
create policy businesses_insert on public.businesses for insert to authenticated
  with check (created_by = app.current_user_id());
create policy businesses_update on public.businesses for update to authenticated
  using (app.has_permission(id, 'business.update'))
  with check (app.has_permission(id, 'business.update'));
create policy businesses_delete on public.businesses for delete to authenticated
  using (app.has_permission(id, 'business.delete'));

-- memberships
create policy memberships_select on public.business_memberships for select to authenticated
  using (app.has_permission(business_id, 'members.read'));
create policy memberships_insert on public.business_memberships for insert to authenticated
  with check (app.has_permission(business_id, 'members.manage'));
create policy memberships_update on public.business_memberships for update to authenticated
  using (app.has_permission(business_id, 'members.manage'))
  with check (app.has_permission(business_id, 'members.manage'));
create policy memberships_delete on public.business_memberships for delete to authenticated
  using (app.has_permission(business_id, 'members.manage') or user_id = app.current_user_id());

-- invitations
create policy invitations_all on public.business_invitations for all to authenticated
  using (app.has_permission(business_id, 'members.manage'))
  with check (app.has_permission(business_id, 'members.manage') and invited_by = app.current_user_id());

-- role matrix is public knowledge to signed-in users (drives UI affordances)
create policy role_permissions_read on public.role_permissions for select to authenticated using (true);

-- audit log: owners/admins read; nobody writes directly
create policy audit_log_read on public.audit_log for select to authenticated
  using (app.has_permission(business_id, 'audit.read'));

-- Grants (column-level where clients may only touch some fields)
grant select, insert on public.users to authenticated;
grant update (display_name, locale, timezone, preferred_currency, home_country) on public.users to authenticated;
grant select, insert, delete on public.businesses to authenticated;
grant update (name, kind, legal_name, base_currency, home_country, default_locale, timezone, deleted_at)
  on public.businesses to authenticated;
grant select, insert, delete on public.business_memberships to authenticated;
grant update (role, status) on public.business_memberships to authenticated;
grant select, insert, update, delete on public.business_invitations to authenticated;
grant select on public.role_permissions, public.audit_log to authenticated;
grant all on public.users, public.businesses, public.business_memberships, public.business_invitations,
             public.role_permissions, public.audit_log to service_role;

grant execute on function app.current_user_id(), app.is_member(uuid), app.has_permission(uuid, text),
                          app.member_role(uuid), app.shares_business(uuid), app.is_unclaimed_creator(uuid, uuid)
  to authenticated, service_role;
