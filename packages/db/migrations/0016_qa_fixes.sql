-- 0016_qa_fixes.sql — fixes from the launch-readiness QA review.
--
-- QA-01  Changing a business's reporting currency after financial records exist
--        would mix currencies: existing purchases, lots and sales keep amounts
--        converted into the OLD currency while reports sum everything as the new
--        one. Converting history silently would require inventing rates, so the
--        change is refused once records exist (a new business can be created instead).
create or replace function app.business_base_currency_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.base_currency is distinct from old.base_currency and (
       exists (select 1 from public.purchases where business_id = new.id)
    or exists (select 1 from public.inventory_items where business_id = new.id)
    or exists (select 1 from public.sales where business_id = new.id)
    or exists (select 1 from public.expenses where business_id = new.id)
  ) then
    raise exception 'the reporting currency cannot change after purchases, inventory or sales are recorded'
      using errcode = 'PLN10', detail = 'base_currency_locked';
  end if;
  return new;
end;
$$;
create trigger businesses_base_currency_guard before update of base_currency on public.businesses
  for each row execute function app.business_base_currency_guard();
