-- 2 Dec 2026: per-size on/off, out-of-stock + "Notify me", hidden delivery zones, area requests, store pickup

-- ---------- stock ----------
alter table public.products add column if not exists in_stock boolean not null default true;
alter table public.orders add column if not exists pickup boolean not null default false;

create table if not exists public.stock_requests (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  product_id text not null references public.products(id) on delete cascade,
  created_at timestamptz not null default now(),
  notified_at timestamptz,
  called_at timestamptz
);
create unique index if not exists stock_requests_open on public.stock_requests(user_id, product_id) where notified_at is null;
alter table public.stock_requests enable row level security;
revoke all on public.stock_requests from anon, authenticated;

create or replace function public.request_stock(p_id text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'LOGIN_REQUIRED'; end if;
  if not exists (select 1 from public.products where id = p_id and active) then raise exception 'BAD_INPUT'; end if;
  if (select count(*) from public.stock_requests where user_id = v_uid and notified_at is null) >= 30 then raise exception 'TOO_MANY'; end if;
  insert into public.stock_requests(user_id, product_id) values (v_uid, p_id) on conflict do nothing;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.request_stock(text) from public, anon;
grant execute on function public.request_stock(text) to authenticated;

create or replace function public.my_stock_requests()
returns jsonb language sql stable security definer set search_path to '' as $$
  select coalesce(jsonb_agg(product_id), '[]'::jsonb) from public.stock_requests where user_id = auth.uid() and notified_at is null
$$;
revoke all on function public.my_stock_requests() from public, anon;
grant execute on function public.my_stock_requests() to authenticated;

create or replace function public.admin_stock_requests()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', r.id, 'product_id', r.product_id, 'product', p.name_en, 'product_hi', p.name_hi, 'in_stock', p.in_stock,
      'name', coalesce(nullif(pr.full_name, ''), pr.email), 'phone', pr.phone, 'email', pr.email,
      'created_at', r.created_at, 'notified_at', r.notified_at, 'called_at', r.called_at) order by r.created_at desc)
    from public.stock_requests r join public.products p on p.id = r.product_id left join public.profiles pr on pr.id = r.user_id
    where r.notified_at is null or r.notified_at > now() - interval '30 days'), '[]'::jsonb);
end $$;
revoke all on function public.admin_stock_requests() from public, anon;
grant execute on function public.admin_stock_requests() to authenticated;

create or replace function public.admin_stock_called(p_id bigint)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  update public.stock_requests set called_at = coalesce(called_at, now()) where id = p_id;
end $$;
revoke all on function public.admin_stock_called(bigint) from public, anon;
grant execute on function public.admin_stock_called(bigint) to authenticated;

-- ---------- delivery zones (never readable by customers) ----------
create table if not exists public.delivery_zones (
  id bigserial primary key,
  name text not null,
  lat double precision not null,
  lng double precision not null,
  radius_km numeric not null check (radius_km > 0 and radius_km <= 50),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.delivery_zones enable row level security;
revoke all on public.delivery_zones from anon, authenticated;
insert into public.delivery_zones(name, lat, lng, radius_km)
select 'Sikar railway station', 27.616760, 75.153264, 6
where not exists (select 1 from public.delivery_zones);

create or replace function public.in_delivery_area(p_lat double precision, p_lng double precision)
returns boolean language sql stable security definer set search_path to '' as $$
  select p_lat is not null and p_lng is not null and (
    not exists (select 1 from public.delivery_zones where active)
    or exists (select 1 from public.delivery_zones z where z.active and public.km_between(p_lat, p_lng, z.lat, z.lng) <= z.radius_km))
$$;
revoke all on function public.in_delivery_area(double precision, double precision) from public, anon, authenticated;

create table if not exists public.area_requests (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  lat double precision not null,
  lng double precision not null,
  address text,
  requested boolean not null default false,
  status text not null default 'new' check (status in ('new','called','added','no')),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists area_requests_user on public.area_requests(user_id);
alter table public.area_requests enable row level security;
revoke all on public.area_requests from anon, authenticated;

create or replace function public.log_area(p_uid uuid, p_lat double precision, p_lng double precision, p_address text, p_req boolean)
returns void language plpgsql security definer set search_path to '' as $$
declare v_id bigint;
begin
  if p_uid is null or p_lat is null or p_lng is null then return; end if;
  if p_lat not between 6 and 38 or p_lng not between 68 and 98 then return; end if;
  select id into v_id from public.area_requests
    where user_id = p_uid and public.km_between(p_lat, p_lng, lat, lng) < 0.3 order by id desc limit 1;
  if v_id is not null then
    update public.area_requests set requested = requested or p_req, address = coalesce(nullif(left(trim(p_address), 300), ''), address),
      status = case when p_req and status = 'no' then 'new' else status end, updated_at = now() where id = v_id;
  elsif (select count(*) from public.area_requests where user_id = p_uid) < 20 then
    insert into public.area_requests(user_id, lat, lng, address, requested) values (p_uid, p_lat, p_lng, nullif(left(trim(p_address), 300), ''), p_req);
  end if;
end $$;
revoke all on function public.log_area(uuid, double precision, double precision, text, boolean) from public, anon, authenticated;

create or replace function public.request_area(p_lat double precision, p_lng double precision, p_address text default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
begin
  if auth.uid() is null then raise exception 'LOGIN_REQUIRED'; end if;
  perform public.log_area(auth.uid(), p_lat, p_lng, p_address, true);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.request_area(double precision, double precision, text) from public, anon;
grant execute on function public.request_area(double precision, double precision, text) to authenticated;

create or replace function public.pickup_stores()
returns jsonb language sql stable security definer set search_path to '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'address', address, 'lat', lat, 'lng', lng) order by id), '[]'::jsonb)
  from public.stores where active
$$;
revoke all on function public.pickup_stores() from public;
grant execute on function public.pickup_stores() to anon, authenticated;

-- delivery quote now answers "in area?" from the hidden zones and remembers out-of-area pins of logged-in customers
drop function if exists public.delivery_quote(integer, double precision, double precision, text);
create function public.delivery_quote(p_sub integer, p_lat double precision default null, p_lng double precision default null, p_phone text default null, p_address text default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_uid uuid := auth.uid(); v_free int; v_store bigint; v_km numeric; v_name text; v_out boolean;
begin
  -- p_phone is ignored on purpose: a quote must not reveal whether some other phone number has ordered before
  v_free := case when v_uid is null then coalesce((select (value->>'free_first')::int from public.app_settings where key = 'delivery'), 2)
                 else public.free_deliveries_left(v_uid, (select phone from public.profiles where id = v_uid)) end;
  select n.store_id, n.km into v_store, v_km from public.nearest_store(p_lat, p_lng) n;
  select name into v_name from public.stores where id = v_store;
  v_out := p_lat is not null and p_lng is not null and not public.in_delivery_area(p_lat, p_lng);
  if v_out then perform public.log_area(v_uid, p_lat, p_lng, p_address, false); end if;
  return jsonb_build_object('free_left', v_free, 'km', case when v_out then null else v_km end, 'store', case when v_out then null else v_name end,
    'out_of_area', v_out, 'fee', public.delivery_fee_for(coalesce(p_sub, 0), v_free, v_km), 'stores', public.pickup_stores());
end $$;
revoke all on function public.delivery_quote(integer, double precision, double precision, text, text) from public;
grant execute on function public.delivery_quote(integer, double precision, double precision, text, text) to anon, authenticated;

-- pickup orders don't use up the free deliveries
create or replace function public.free_deliveries_left(p_uid uuid, p_phone text)
returns integer language sql stable security definer set search_path to '' as $$
  select greatest(0, coalesce((select (value->>'free_first')::int from public.app_settings where key = 'delivery'), 2)
    - (select count(*) from public.orders o
       where o.status <> 'cancelled' and not o.pickup and (o.user_id = p_uid or (p_phone is not null and o.phone = p_phone))))::int
$$;

-- ---------- admin: zones + area requests ----------
create or replace function public.admin_zones()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  return jsonb_build_object(
    'zones', coalesce((select jsonb_agg(to_jsonb(z) order by z.id) from public.delivery_zones z), '[]'::jsonb),
    'requests', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'lat', a.lat, 'lng', a.lng, 'address', a.address, 'requested', a.requested,
        'status', a.status, 'note', a.note, 'created_at', a.created_at, 'updated_at', a.updated_at,
        'name', coalesce(nullif(p.full_name, ''), p.email), 'phone', p.phone, 'email', p.email,
        'inside', public.in_delivery_area(a.lat, a.lng)) order by a.requested desc, a.updated_at desc)
      from public.area_requests a left join public.profiles p on p.id = a.user_id where a.updated_at > now() - interval '120 days'), '[]'::jsonb));
end $$;
revoke all on function public.admin_zones() from public, anon;
grant execute on function public.admin_zones() to authenticated;

create or replace function public.admin_save_zone(p_id bigint, p_name text, p_lat double precision, p_lng double precision, p_radius numeric, p_active boolean)
returns bigint language plpgsql security definer set search_path to '' as $$
declare v_id bigint;
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  if coalesce(trim(p_name), '') = '' or p_lat not between 6 and 38 or p_lng not between 68 and 98 or p_radius is null or p_radius <= 0 or p_radius > 50 then raise exception 'BAD_INPUT'; end if;
  if p_id is null then
    insert into public.delivery_zones(name, lat, lng, radius_km, active) values (left(trim(p_name), 80), p_lat, p_lng, p_radius, coalesce(p_active, true)) returning id into v_id;
  else
    update public.delivery_zones set name = left(trim(p_name), 80), lat = p_lat, lng = p_lng, radius_km = p_radius, active = coalesce(p_active, true) where id = p_id returning id into v_id;
  end if;
  return v_id;
end $$;
revoke all on function public.admin_save_zone(bigint, text, double precision, double precision, numeric, boolean) from public, anon;
grant execute on function public.admin_save_zone(bigint, text, double precision, double precision, numeric, boolean) to authenticated;

create or replace function public.admin_delete_zone(p_id bigint)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  delete from public.delivery_zones where id = p_id;
end $$;
revoke all on function public.admin_delete_zone(bigint) from public, anon;
grant execute on function public.admin_delete_zone(bigint) to authenticated;

create or replace function public.admin_area_status(p_id bigint, p_status text, p_note text)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  if p_status not in ('new','called','added','no') then raise exception 'BAD_INPUT'; end if;
  update public.area_requests set status = p_status, note = left(p_note, 300), updated_at = now() where id = p_id;
end $$;
revoke all on function public.admin_area_status(bigint, text, text) from public, anon;
grant execute on function public.admin_area_status(bigint, text, text) to authenticated;

-- ---------- place_order: stock, size on/off, hidden zones, store pickup ----------
drop function if exists public.place_order(jsonb, text, text, text, text, text, text, text, double precision, double precision, boolean);
create function public.place_order(p_items jsonb, p_slot text, p_pay text, p_name text, p_phone text, p_address text, p_landmark text, p_client_ref text,
  p_lat double precision default null, p_lng double precision default null, p_use_wallet boolean default false, p_pickup_store bigint default null)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_uid uuid := auth.uid(); v_sub int := 0; v_mrp int := 0; v_fee int; v_total int; v_kit boolean := false;
  v_items jsonb := '[]'::jsonb; it jsonb; pr public.products%rowtype; op jsonb; v_qty int; v_id bigint; v_bal int; v_exist public.orders%rowtype;
  v_free int; v_store bigint; v_km numeric; v_max numeric; v_pick boolean := p_pickup_store is not null; v_sname text; v_addr text;
  v_left int; v_pu int := 0; v_wu int := 0; v_due int; v_pay text; v_status text; cr record; v_take int; v_uses jsonb := '[]'::jsonb; u jsonb;
begin
  if v_uid is null then raise exception 'LOGIN_REQUIRED'; end if;
  if p_pay not in ('wallet','cod','upi','online') then raise exception 'BAD_INPUT'; end if;
  if v_pick then
    select name into v_sname from public.stores where id = p_pickup_store and active;
    if v_sname is null then raise exception 'BAD_STORE'; end if;
  end if;
  v_addr := coalesce(nullif(trim(p_address), ''), case when v_pick then 'Store pickup' end);
  if coalesce(trim(p_name),'') = '' or v_addr is null or coalesce(p_phone,'') !~ '^[6-9][0-9]{9}$' then raise exception 'BAD_DETAILS'; end if;
  if (p_lat is null) <> (p_lng is null) or (p_lat is not null and (p_lat not between 6 and 38 or p_lng not between 68 and 98)) then raise exception 'BAD_LOCATION'; end if;
  if not v_pick and p_lat is null then raise exception 'BAD_LOCATION'; end if;
  if p_client_ref is not null then
    select * into v_exist from public.orders where user_id = v_uid and client_ref = p_client_ref;
    if found then return jsonb_build_object('id', v_exist.id, 'total', v_exist.total, 'fee', v_exist.delivery_fee, 'subtotal', v_exist.subtotal, 'status', v_exist.status,
      'kit', v_exist.has_kit, 'items', v_exist.items, 'duplicate', true, 'wallet_used', v_exist.wallet_used, 'prize_used', v_exist.prize_used,
      'due', v_exist.total - v_exist.wallet_used - v_exist.prize_used, 'pay', v_exist.pay_method, 'paid', v_exist.paid, 'pickup', v_exist.pickup); end if;
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 40 then raise exception 'BAD_ITEMS'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    select * into pr from public.products where id = it->>'id' and active and in_stock;
    if not found then raise exception 'ITEM_UNAVAILABLE:%', it->>'id'; end if;
    op := null;
    select o into op from jsonb_array_elements(pr.options) o where o->>'k' = it->>'opt' and coalesce((o->>'off')::boolean, false) = false limit 1;
    if op is null then raise exception 'ITEM_UNAVAILABLE:%', it->>'id'; end if;
    v_qty := (it->>'qty')::int;
    if v_qty < 1 or v_qty > 50 then raise exception 'BAD_QTY'; end if;
    v_sub := v_sub + (op->>'price')::int * v_qty;
    v_mrp := v_mrp + coalesce((op->>'mrp')::int, (op->>'price')::int) * v_qty;
    v_kit := v_kit or pr.kit;
    v_items := v_items || jsonb_build_object('id', pr.id, 'name', pr.name_en, 'opt', op->>'en', 'qty', v_qty, 'price', (op->>'price')::int);
  end loop;
  perform pg_advisory_xact_lock(hashtext(v_uid::text));
  v_free := public.free_deliveries_left(v_uid, p_phone);
  if v_pick then
    v_store := p_pickup_store; v_km := null; v_fee := 0;
  else
    if not public.in_delivery_area(p_lat, p_lng) then raise exception 'OUT_OF_AREA'; end if;
    select n.store_id, n.km into v_store, v_km from public.nearest_store(p_lat, p_lng) n;
    select (value->>'max_km')::numeric into v_max from public.app_settings where key = 'delivery';
    if v_max is not null and v_km is not null and v_km > v_max then raise exception 'OUT_OF_AREA'; end if;
    v_fee := public.delivery_fee_for(v_sub, v_free, v_km);
  end if;
  v_total := v_sub + v_fee;

  v_left := v_total;
  for cr in select id, remaining from public.prize_credits
            where user_id = v_uid and remaining > 0 and now() >= valid_from and now() < valid_to and v_sub >= min_order
            order by valid_to, id for update loop
    exit when v_left <= 0;
    v_take := least(cr.remaining, v_left);
    v_uses := v_uses || jsonb_build_object('id', cr.id, 'amt', v_take);
    v_pu := v_pu + v_take; v_left := v_left - v_take;
  end loop;
  if v_left > 0 and (p_use_wallet or p_pay = 'wallet') then
    v_bal := public.wallet_balance(v_uid);
    v_wu := least(greatest(v_bal, 0), v_left);
    if p_pay = 'wallet' and v_wu < v_left then raise exception 'LOW_BALANCE'; end if;
    v_left := v_left - v_wu;
  end if;
  v_due := v_left;
  v_pay := case when v_due = 0 then 'wallet' else p_pay end;
  if v_pay = 'wallet' and v_due > 0 then raise exception 'LOW_BALANCE'; end if;
  v_status := case when v_pay in ('upi','online') then 'awaiting_payment' else 'placed' end;

  insert into public.orders(user_id, items, subtotal, delivery_fee, total, pay_method, zone, slot, name, phone, address, landmark, has_kit, status, paid, client_ref, lat, lng, store_id, distance_km, wallet_used, prize_used, pickup)
  values (v_uid, v_items, v_sub, v_fee, v_total, v_pay, 'sikar', left(p_slot,40), left(trim(p_name),80), p_phone, left(v_addr,300),
    left(trim(coalesce(p_landmark,'')),120), v_kit, v_status, v_due = 0, p_client_ref, p_lat, p_lng, v_store, v_km, v_wu, v_pu, v_pick)
  returning id into v_id;
  for u in select * from jsonb_array_elements(v_uses) loop
    insert into public.prize_uses(order_id, credit_id, amount) values (v_id, (u->>'id')::bigint, (u->>'amt')::int);
    update public.prize_credits set remaining = remaining - (u->>'amt')::int where id = (u->>'id')::bigint;
  end loop;
  if v_wu > 0 then
    insert into public.wallet_txns(user_id, amount, kind, ref_id, note) values (v_uid, -v_wu, 'order', v_id, 'Order #' || v_id);
  end if;
  update public.profiles set full_name = left(trim(p_name),80), phone = p_phone,
    address = case when v_pick and nullif(trim(p_address), '') is null then address else left(v_addr,300) end,
    landmark = case when v_pick then landmark else left(trim(coalesce(p_landmark,'')),120) end,
    lat = case when v_pick then lat else coalesce(p_lat, lat) end, lng = case when v_pick then lng else coalesce(p_lng, lng) end where id = v_uid;
  return jsonb_build_object('id', v_id, 'subtotal', v_sub, 'mrp', v_mrp, 'fee', v_fee, 'total', v_total, 'kit', v_kit, 'items', v_items,
    'status', v_status, 'balance', public.wallet_balance(v_uid), 'free_left', case when v_pick then v_free else greatest(0, v_free - 1) end,
    'wallet_used', v_wu, 'prize_used', v_pu, 'due', v_due, 'pay', v_pay, 'paid', v_due = 0, 'pickup', v_pick, 'store', v_sname);
end $function$;
revoke all on function public.place_order(jsonb, text, text, text, text, text, text, text, double precision, double precision, boolean, bigint) from public, anon;
grant execute on function public.place_order(jsonb, text, text, text, text, text, text, text, double precision, double precision, boolean, bigint) to authenticated;

-- tokri: skip sizes/items that are switched off or out of stock
create or replace function public.run_baskets()
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare d date := (now() at time zone 'Asia/Kolkata')::date + 1; b public.baskets%rowtype; items jsonb; it jsonb; res jsonb; ok int := 0; bad int := 0;
begin
  for b in select * from public.baskets where active and extract(isodow from d)::int = any(days)
             and skip_date is distinct from d and last_run is distinct from d loop
    items := '[]'::jsonb;
    for it in select * from jsonb_array_elements(b.items) loop
      if exists (select 1 from public.products x, jsonb_array_elements(x.options) o where x.id = it->>'id' and x.active and x.in_stock
                 and o->>'k' = it->>'opt' and coalesce((o->>'off')::boolean, false) = false) then
        items := items || it;
      end if;
    end loop;
    begin
      if jsonb_array_length(items) = 0 then raise exception 'NO_ITEMS_AVAILABLE'; end if;
      perform set_config('request.jwt.claims', json_build_object('sub', b.user_id, 'role', 'authenticated')::text, true);
      res := public.place_order(items, to_char(d, 'Dy, FMDD Mon') || ', ' || b.slot, b.pay, b.name, b.phone, b.address, b.landmark,
                                'basket-' || b.id || '-' || d, b.lat, b.lng, true);
      update public.baskets set last_run = d, last_order = (res->>'id')::bigint, last_error = null where id = b.id;
      ok := ok + 1;
    exception when others then
      update public.baskets set last_run = d, last_error = left(sqlerrm, 200) where id = b.id;
      bad := bad + 1;
    end;
  end loop;
  perform set_config('request.jwt.claims', '', true);
  return jsonb_build_object('day', d, 'placed', ok, 'failed', bad);
end $function$;

-- admin saves rates / stock through a checked function (products table is read-only for signed-in users)
-- see migration admin_save_product_ordered: public.admin_save_product(p_id text, p_options jsonb, p_active boolean, p_in_stock boolean)
