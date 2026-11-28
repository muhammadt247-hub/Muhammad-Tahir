-- Step 15: pressing the purchase button several times never creates duplicate inquiries.
-- When the same buyer sends the same package with the same details again within 30 minutes and the first
-- request is still "requested", the first request is returned instead of making a new one.
-- Everything else in mp_create_order is unchanged. No data is changed.
create or replace function public.mp_create_order(p_listing uuid, p_name text, p_whatsapp text, p_email text, p_notes text)
 returns table(out_order_id uuid, out_order_no text)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  uid uuid := auth.uid(); rec record; cost numeric; conf_h int; new_id uuid; new_no text; eff_price numeric;
  clean_name text := btrim(coalesce(p_name, '')); clean_wa text := btrim(coalesce(p_whatsapp, ''));
  clean_email text := nullif(btrim(coalesce(p_email, '')), ''); clean_notes text := nullif(btrim(coalesce(p_notes, '')), '');
begin
  if uid is null then raise exception 'please log in'; end if;
  if char_length(clean_name) < 2 or char_length(clean_name) > 100 then raise exception 'name must be 2 to 100 characters'; end if;
  if clean_wa !~ '^\+?[0-9 -]{7,20}$' then raise exception 'enter a valid WhatsApp number'; end if;
  if p_email is not null and char_length(p_email) > 200 then raise exception 'email is too long'; end if;
  if p_notes is not null and char_length(p_notes) > 1000 then raise exception 'notes are too long'; end if;

  -- One request at a time per buyer, so two clicks at the same moment cannot both create a record
  perform pg_advisory_xact_lock(hashtextextended('mp_create_order:' || uid::text, 0));

  select l.id as listing_id, l.title, l.price, l.delivery_hours, l.vendor_id, l.offer_price, l.offer_ends_at,
         l.description as pkg_description, l.has_warranty, l.warranty_text, l.duration_months,
         v.name as vendor_name, p.name as product_name
    into rec
    from public.mp_listings l
    join public.mp_vendors v on v.id = l.vendor_id
    join public.mp_products p on p.id = l.product_id
   where l.id = p_listing and l.status = 'active' and v.status = 'approved' and p.status = 'active';
  if not found then raise exception 'this package is not available'; end if;

  select c.vendor_price, c.offer_vendor_price into cost, eff_price from public.mp_listing_costs c where c.listing_id = p_listing;
  if cost is null then raise exception 'this package is not available'; end if;
  if rec.offer_price is not null and rec.offer_ends_at > now() and eff_price is not null then
    rec.price := rec.offer_price; cost := eff_price;
  end if;

  -- The same request again: give back the first one
  select o.id, o.order_no into new_id, new_no
    from public.mp_orders o
   where o.customer_id = uid and o.listing_id = p_listing and o.status = 'requested'
     and o.created_at > now() - interval '30 minutes'
     and o.price = rec.price and o.customer_name = clean_name and o.customer_whatsapp = clean_wa
     and o.customer_email is not distinct from clean_email and o.notes is not distinct from clean_notes
   order by o.created_at desc limit 1;
  if new_id is not null then
    return query select new_id, new_no;
    return;
  end if;

  if (select count(*) from public.mp_orders where customer_id = uid and created_at > now() - interval '10 minutes') >= 5 then
    raise exception 'too many orders, please wait a few minutes'; end if;
  if (select count(*) from public.mp_orders where customer_id = uid and status in ('requested','awaiting_payment')) >= 10 then
    raise exception 'you have too many unpaid orders'; end if;

  conf_h := coalesce((select s.value::int from public.mp_settings s where s.key = 'confirm_hours'), 6);
  new_no := 'OC-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('public.mp_order_seq')::text, 6, '0');

  insert into public.mp_orders (order_no, customer_id, listing_id, vendor_id, product_name, package_title, vendor_name,
                                price, customer_name, customer_whatsapp, customer_email, notes, delivery_hours, confirm_hours,
                                package_description, package_warranty, package_duration_months)
  values (new_no, uid, rec.listing_id, rec.vendor_id, rec.product_name, rec.title, rec.vendor_name,
          rec.price, clean_name, clean_wa, clean_email, clean_notes,
          rec.delivery_hours, conf_h,
          rec.pkg_description, case when rec.has_warranty then coalesce(rec.warranty_text, 'Warranty included') end, rec.duration_months)
  returning id into new_id;

  insert into public.mp_order_private (order_id, vendor_price, commission) values (new_id, cost, rec.price - cost);
  perform public.mp_log_event(new_id, 'customer', 'order_placed');
  return query select new_id, new_no;
end; $function$;

revoke all on function public.mp_create_order(uuid, text, text, text, text) from public, anon;
grant execute on function public.mp_create_order(uuid, text, text, text, text) to authenticated;
