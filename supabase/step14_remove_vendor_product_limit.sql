-- Step 14: vendors can add any number of new products (the limit of 10 is removed).
-- All other checks stay the same. No data is changed. Already applied.
create or replace function public.mp_vendor_add_product(p_name text)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  uid uuid := auth.uid();
  v record;
  nm text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  base text; slug_try text; pid uuid; pst text;
begin
  if uid is null then raise exception 'please log in'; end if;
  select id, status into v from public.mp_vendors where owner_id = uid;
  if not found then raise exception 'you are not a vendor'; end if;
  if v.status <> 'approved' then raise exception 'your shop is not approved'; end if;
  if char_length(nm) < 2 or char_length(nm) > 40 then raise exception 'product name must be 2 to 40 characters'; end if;
  if public.mp_contact_flag(nm, v.id) is not null then raise exception 'the product name cannot contain contact details or real names'; end if;

  select id, status into pid, pst from public.mp_products where lower(name) = lower(nm) order by (status = 'active') desc limit 1;
  if pid is not null then
    if pst <> 'active' then raise exception 'this product is not available'; end if;
    return pid;
  end if;

  if not public.mp_ai_ok(v.id, nm) then raise exception 'the product name was not approved by the safety check. Please try again'; end if;

  base := trim(both '-' from regexp_replace(lower(nm), '[^a-z0-9]+', '-', 'g'));
  if base = '' then base := 'product'; end if;
  slug_try := base;
  if exists (select 1 from public.mp_products where slug = slug_try) then
    slug_try := base || '-' || substr(md5(random()::text), 1, 5);
  end if;
  insert into public.mp_products (name, slug, category, status, created_by_vendor)
  values (nm, slug_try, 'Other', 'active', v.id) returning id into pid;

  insert into public.mp_audit_log (admin_id, action, details)
  values (uid, 'vendor_add_product', jsonb_build_object('vendor', v.id, 'product', pid, 'name', nm));
  return pid;
end; $function$;

revoke all on function public.mp_vendor_add_product(text) from public, anon;
grant execute on function public.mp_vendor_add_product(text) to authenticated;
