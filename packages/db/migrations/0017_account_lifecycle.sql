-- 0017_account_lifecycle.sql — account deletion (GDPR / UK GDPR / PIPEDA / APP)
-- and the link between platform users and the auth provider (launch blocker B6).
--
-- Deleting an account ANONYMISES the person instead of deleting shared records:
--   * businesses where the person is the only member are deleted with all their data;
--   * other memberships are removed; records they created for a business stay with that
--     business, attributed to an anonymised user;
--   * notifications, notification preferences and open invitations to them are deleted;
--   * the users row keeps only its id: email becomes deleted-<id>@deleted.invalid.
-- Deletion is refused while the person is the sole owner of a business that still has
-- other members (transfer ownership first) or one with a live paid subscription (cancel first).

create or replace function app.forget_user(p_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  b record;
begin
  if not exists (select 1 from public.users where id = p_user and deleted_at is null) then
    return;
  end if;

  for b in
    select m.business_id,
           (select count(*) from public.business_memberships x
             where x.business_id = m.business_id and x.status = 'active' and x.user_id <> p_user) as others,
           (select count(*) from public.business_memberships x
             where x.business_id = m.business_id and x.status = 'active' and x.user_id <> p_user and x.role = 'owner') as other_owners
    from public.business_memberships m
    where m.user_id = p_user and m.status = 'active' and m.role = 'owner'
  loop
    if b.other_owners > 0 then
      continue; -- membership removed below
    elsif b.others > 0 then
      raise exception 'transfer ownership of business % before deleting this account', b.business_id
        using errcode = 'PLN20', detail = b.business_id::text;
    elsif exists (select 1 from public.subscriptions s where s.business_id = b.business_id and s.provider = 'stripe'
                    and s.status in ('trialing', 'active', 'past_due', 'unpaid', 'paused', 'incomplete')) then
      raise exception 'cancel the subscription of business % before deleting this account', b.business_id
        using errcode = 'PLN21', detail = b.business_id::text;
    else
      delete from public.businesses where id = b.business_id;
    end if;
  end loop;

  -- Remaining memberships (the owner guard allows removing a non-last owner).
  delete from public.business_memberships where user_id = p_user;
  delete from public.business_invitations
   where lower(email::text) = lower((select email::text from public.users where id = p_user)) and accepted_at is null;
  delete from public.notifications where user_id = p_user;
  delete from public.notification_preferences where user_id = p_user;

  update public.users
     set email = 'deleted-' || id::text || '@deleted.invalid', display_name = null, home_country = null,
         preferred_currency = null, deleted_at = now()
   where id = p_user;
end;
$$;
revoke execute on function app.forget_user(uuid) from public;

-- Self-service deletion. The caller confirms with their email address.
create or replace function public.delete_my_account(p_confirm_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := app.current_user_id();
begin
  if v_user is null then
    raise exception 'authentication required' using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from public.users where id = v_user and deleted_at is null
                   and lower(email::text) = lower(btrim(coalesce(p_confirm_email, '')))) then
    raise exception 'confirmation email does not match' using errcode = 'PLN22';
  end if;
  perform app.forget_user(v_user);
  -- Remove the login itself where the auth provider's table lives in this database (Supabase).
  if to_regclass('auth.users') is not null then
    execute 'delete from auth.users where id = $1' using v_user;
  end if;
end;
$$;
revoke execute on function public.delete_my_account(text) from public;
grant execute on function public.delete_my_account(text) to authenticated;

-- What deletion would do, for the confirmation screen.
create or replace function public.account_deletion_preview()
returns table (business_id uuid, business_name text, outcome text)
language sql
stable
security definer
set search_path = ''
as $$
  select m.business_id, b.name,
    case
      when m.role <> 'owner' then 'leave'
      when exists (select 1 from public.business_memberships x where x.business_id = m.business_id and x.status = 'active'
                     and x.user_id <> m.user_id and x.role = 'owner') then 'leave'
      when exists (select 1 from public.business_memberships x where x.business_id = m.business_id and x.status = 'active'
                     and x.user_id <> m.user_id) then 'transfer_required'
      when exists (select 1 from public.subscriptions s where s.business_id = m.business_id and s.provider = 'stripe'
                     and s.status in ('trialing', 'active', 'past_due', 'unpaid', 'paused', 'incomplete')) then 'cancel_required'
      else 'delete'
    end
  from public.business_memberships m join public.businesses b on b.id = m.business_id
  where m.user_id = app.current_user_id() and m.status = 'active'
  order by b.name
$$;
revoke execute on function public.account_deletion_preview() from public;
grant execute on function public.account_deletion_preview() to authenticated;

-- ---------------------------------------------------------------------------
-- Auth provider hooks (Supabase: auth.users in the same database). Installed only
-- where auth.users exists; re-runnable. A login deleted by an administrator in the
-- auth dashboard is anonymised the same way; an email change is mirrored.
-- ---------------------------------------------------------------------------
create or replace function app.on_auth_user_deleted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.forget_user(old.id);
  return old;
end;
$$;

create or replace function app.on_auth_user_email_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email is distinct from old.email and new.email is not null then
    update public.users set email = new.email where id = new.id and deleted_at is null;
  end if;
  return new;
end;
$$;

create or replace function app.install_auth_hooks()
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  if to_regclass('auth.users') is null then
    return false;
  end if;
  execute 'drop trigger if exists platform_user_deleted on auth.users';
  execute 'create trigger platform_user_deleted before delete on auth.users for each row execute function app.on_auth_user_deleted()';
  execute 'drop trigger if exists platform_user_email_changed on auth.users';
  execute 'create trigger platform_user_email_changed after update of email on auth.users for each row execute function app.on_auth_user_email_changed()';
  return true;
end;
$$;
revoke execute on function app.install_auth_hooks() from public;
select app.install_auth_hooks();
