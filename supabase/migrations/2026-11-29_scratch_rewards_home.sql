-- Annadata Fresh Mart: scratch-card campaign, prize credits, partial wallet use, editable home page
-- Applied 29 Nov 2026 to project annadata-fresh-mart

-- ---------- orders: how much of each order was paid by wallet / prize credit ----------
alter table public.orders add column if not exists wallet_used int not null default 0,
                          add column if not exists prize_used int not null default 0;
update public.orders set wallet_used = total where pay_method = 'wallet' and wallet_used = 0;
alter table public.wallet_txns drop constraint if exists wallet_txns_kind_check;
alter table public.wallet_txns add constraint wallet_txns_kind_check check (kind in ('membership','order','refund','adjust','prize'));

-- ---------- settings ----------
insert into public.app_settings(key, value) values
 ('scratch', '{"active": true, "need": 500, "days": 7, "start": "2026-11-29T00:00:00+05:30"}'::jsonb),
 ('home', $j${
   "theme": "winter",
   "banner": {
     "en_title": "Sardi Special", "hi_title": "सर्दी स्पेशल",
     "en_sub": "Farm-fresh winter vegetables, picked this morning and delivered across Sikar.",
     "hi_sub": "खेत की ताज़ी सर्दी की सब्ज़ियाँ, आज सुबह तोड़ी और पूरे सीकर में डिलीवर।",
     "en_cta": "Shop now", "hi_cta": "अभी खरीदें"
   },
   "offers": [
     {"en": "Weekly Sabzi Pack", "hi": "हफ़्ते का सब्ज़ी पैक", "en_sub": "Chappan kaddu, parwal, cucumber and green chilli", "hi_sub": "छप्पन कद्दू, परवल, खीरा और हरी मिर्च", "color": "orange",
      "items": [{"id": "ck", "opt": "1kg", "qty": 1}, {"id": "pw", "opt": "1kg", "qty": 1}, {"id": "co", "opt": "1kg", "qty": 1}, {"id": "ch", "opt": "250g", "qty": 1}]},
     {"en": "Zucchini Duo", "hi": "ज़ुकिनी जोड़ी", "en_sub": "Yellow + green zucchini from our farm", "hi_sub": "हमारे खेत की पीली + हरी ज़ुकिनी", "color": "gold",
      "items": [{"id": "zy", "opt": "500g", "qty": 1}, {"id": "zg", "opt": "500g", "qty": 1}]},
     {"en": "Salad Pack", "hi": "सलाद पैक", "en_sub": "Net-house cucumber and green chilli", "hi_sub": "नेट हाउस खीरा और हरी मिर्च", "color": "green",
      "items": [{"id": "cn", "opt": "1kg", "qty": 1}, {"id": "cg", "opt": "1kg", "qty": 1}, {"id": "ch", "opt": "100g", "qty": 1}]},
     {"en": "Big Family / Dhaba Lot", "hi": "बड़ा परिवार / ढाबा लॉट", "en_sub": "5 kg chappan kaddu straight from the field", "hi_sub": "खेत से सीधा 5 किलो छप्पन कद्दू", "color": "pink",
      "items": [{"id": "cl", "opt": "5kg", "qty": 1}]}
   ]
 }$j$::jsonb)
on conflict (key) do nothing;

-- ---------- scratch cards ----------
create table if not exists public.scratch_cards (
  id serial primary key,
  card_no int not null unique,
  box int not null,
  prize text not null check (prize in ('MONTH_VEG','WEEK_VEG','W500','W100','DHANIYA','OFF50','BAG')),
  user_id uuid unique references auth.users(id) on delete set null,
  phone text,
  assigned_at timestamptz,
  scratched_at timestamptz,
  fulfilled boolean not null default false,
  fulfilled_at timestamptz
);
alter table public.scratch_cards enable row level security;
drop policy if exists "own or admin cards" on public.scratch_cards;
create policy "own or admin cards" on public.scratch_cards for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_admin()));
revoke insert, update, delete, truncate on public.scratch_cards from anon, authenticated;

-- 500 cards in 5 boxes of 100; each box has 1 big prize (week or month) and the same mix of the rest.
-- Card numbers are a random shuffle of 1..500, so the number tells nothing about the box or the prize.
do $$
begin
  if not exists (select 1 from public.scratch_cards) then
    with rows as (
      select b as box, p as prize
      from generate_series(1,5) b
      cross join lateral (
        select case when b in (2,4) then 'MONTH_VEG' else 'WEEK_VEG' end
        union all select 'W500'
        union all select 'W100'    from generate_series(1,18)
        union all select 'DHANIYA' from generate_series(1,40)
        union all select 'OFF50'   from generate_series(1,30)
        union all select 'BAG'     from generate_series(1,10)
      ) x(p)
    ), shuffled as (
      select box, prize, row_number() over (order by random()) as card_no from rows
    )
    insert into public.scratch_cards(card_no, box, prize) select card_no, box, prize from shuffled;
  end if;
end $$;

-- ---------- prize credits (free-sabzi weeks, ₹50 off) ----------
create table if not exists public.prize_credits (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  card_id int references public.scratch_cards(id),
  label text not null,
  amount int not null,
  remaining int not null,
  min_order int not null default 0,
  valid_from timestamptz not null default now(),
  valid_to timestamptz not null,
  created_at timestamptz not null default now()
);
alter table public.prize_credits enable row level security;
drop policy if exists "own or admin credits" on public.prize_credits;
create policy "own or admin credits" on public.prize_credits for select to authenticated
  using (user_id = (select auth.uid()) or (select public.is_admin()));
revoke insert, update, delete, truncate on public.prize_credits from anon, authenticated;

create table if not exists public.prize_uses (
  order_id bigint not null references public.orders(id) on delete cascade,
  credit_id bigint not null references public.prize_credits(id) on delete cascade,
  amount int not null,
  primary key (order_id, credit_id)
);
alter table public.prize_uses enable row level security;
drop policy if exists "admin prize uses" on public.prize_uses;
create policy "admin prize uses" on public.prize_uses for select to authenticated using ((select public.is_admin()));
revoke insert, update, delete, truncate on public.prize_uses from anon, authenticated;

-- ---------- helpers ----------
create or replace function public.prize_label(p text, lang text default 'en')
returns text language sql immutable set search_path to '' as $$
  select case p
    when 'MONTH_VEG' then case when lang = 'hi' then '1 महीना फ्री सब्ज़ी' else '1 month FREE sabzi' end
    when 'WEEK_VEG'  then case when lang = 'hi' then '1 हफ़्ता फ्री सब्ज़ी' else '1 week FREE sabzi' end
    when 'W500'      then case when lang = 'hi' then '₹500 वॉलेट' else '₹500 wallet' end
    when 'W100'      then case when lang = 'hi' then '₹100 वॉलेट' else '₹100 wallet' end
    when 'DHANIYA'   then case when lang = 'hi' then '1 महीना धनिया-मिर्च फ्री' else '1 month FREE dhaniya-mirchi' end
    when 'OFF50'     then case when lang = 'hi' then 'अगले ₹299+ ऑर्डर पर ₹50 छूट' else '₹50 off your next ₹299+ order' end
    when 'BAG'       then case when lang = 'hi' then 'अन्नदाता कपड़े का थैला' else 'Annadata cloth bag' end
  end
$$;

create or replace function public.scratch_cfg()
returns jsonb language sql stable security definer set search_path to '' as $$
  select coalesce((select value from public.app_settings where key = 'scratch'), '{"active": false, "need": 500, "days": 7}'::jsonb)
$$;
revoke all on function public.scratch_cfg() from public, anon, authenticated;

-- what a customer has won and has left (used by admin + delivery panels on each order)
create or replace function public.reward_info(p_user uuid)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare c public.scratch_cards%rowtype;
begin
  if p_user is null then return null; end if;
  select * into c from public.scratch_cards where user_id = p_user and scratched_at is not null;
  if not found then return null; end if;
  return jsonb_build_object(
    'card_id', c.id, 'card_no', c.card_no, 'prize', c.prize, 'label', public.prize_label(c.prize),
    'wallet_left', public.wallet_balance(p_user),
    'credit_left', (select coalesce(sum(remaining),0) from public.prize_credits where user_id = p_user and remaining > 0 and valid_to > now()),
    'credit_total', (select coalesce(sum(amount),0) from public.prize_credits where user_id = p_user),
    'dhaniya_until', case when c.prize = 'DHANIYA' and c.scratched_at + interval '30 days' > now() then c.scratched_at + interval '30 days' end,
    'bag_pending', c.prize = 'BAG' and not c.fulfilled,
    'fulfilled', c.fulfilled);
end $$;
revoke all on function public.reward_info(uuid) from public, anon, authenticated;

-- ---------- public: storefront settings ----------
create or replace function public.storefront()
returns jsonb language sql stable security definer set search_path to '' as $$
  select jsonb_build_object(
    'home', (select value from public.app_settings where key = 'home'),
    'scratch', (select jsonb_build_object('active', coalesce((s.value->>'active')::boolean, false), 'need', (s.value->>'need')::int, 'days', (s.value->>'days')::int,
                  'left', (select count(*) from public.scratch_cards where user_id is null))
                from public.app_settings s where s.key = 'scratch'))
$$;
grant execute on function public.storefront() to anon, authenticated;

-- ---------- customer: my rewards / progress ----------
create or replace function public.my_rewards()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare v_uid uuid := auth.uid(); cfg jsonb := public.scratch_cfg(); p public.profiles%rowtype; c public.scratch_cards%rowtype;
  v_start timestamptz; v_end timestamptz; v_prog int; v_need int; v_phone_used boolean;
begin
  if v_uid is null then raise exception 'LOGIN_REQUIRED'; end if;
  select * into p from public.profiles where id = v_uid;
  v_start := greatest(coalesce(p.created_at, now()), coalesce((cfg->>'start')::timestamptz, '-infinity'::timestamptz));
  v_end := v_start + make_interval(days => coalesce((cfg->>'days')::int, 7));
  v_need := coalesce((cfg->>'need')::int, 500);
  select coalesce(sum(subtotal),0) into v_prog from public.orders
   where user_id = v_uid and status = 'delivered' and paid and created_at >= v_start and created_at < v_end;
  select * into c from public.scratch_cards where user_id = v_uid;
  v_phone_used := p.phone is not null and exists(select 1 from public.scratch_cards x where x.phone = p.phone and x.user_id is distinct from v_uid);
  return jsonb_build_object(
    'active', coalesce((cfg->>'active')::boolean, false),
    'need', v_need, 'progress', v_prog, 'deadline', v_end, 'window_open', now() < v_end,
    'cards_left', (select count(*) from public.scratch_cards where user_id is null),
    'can_claim', c.id is null and coalesce((cfg->>'active')::boolean, false) and v_prog >= v_need and not v_phone_used
                 and exists(select 1 from public.scratch_cards where user_id is null),
    'phone_used', v_phone_used,
    'card', case when c.id is null then null else jsonb_build_object('card_no', c.card_no, 'scratched', c.scratched_at is not null,
              'prize', case when c.scratched_at is not null then c.prize end,
              'label_en', case when c.scratched_at is not null then public.prize_label(c.prize, 'en') end,
              'label_hi', case when c.scratched_at is not null then public.prize_label(c.prize, 'hi') end,
              'dhaniya_until', case when c.prize = 'DHANIYA' and c.scratched_at is not null then c.scratched_at + interval '30 days' end,
              'bag_given', c.fulfilled) end,
    'wallet', public.wallet_balance(v_uid),
    'credits', coalesce((select jsonb_agg(jsonb_build_object('label', label, 'remaining', remaining, 'amount', amount, 'min_order', min_order,
                 'valid_from', valid_from, 'valid_to', valid_to) order by valid_from)
               from public.prize_credits where user_id = v_uid and remaining > 0 and valid_to > now()), '[]'::jsonb));
end $$;
revoke all on function public.my_rewards() from public, anon;
grant execute on function public.my_rewards() to authenticated;

-- ---------- customer: claim a random card (once qualified) ----------
create or replace function public.claim_scratch_card()
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_uid uuid := auth.uid(); r jsonb; v_id int; v_no int; v_phone text;
begin
  if v_uid is null then raise exception 'LOGIN_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtext('annadata_scratch'));
  select card_no into v_no from public.scratch_cards where user_id = v_uid;
  if found then return jsonb_build_object('card_no', v_no); end if;
  r := public.my_rewards();
  if not (r->>'can_claim')::boolean then
    raise exception '%', case when (r->>'phone_used')::boolean then 'PHONE_USED' when (r->>'cards_left')::int = 0 then 'NO_CARDS_LEFT' else 'NOT_ELIGIBLE' end;
  end if;
  select phone into v_phone from public.profiles where id = v_uid;
  -- the lowest box that still has cards; inside it a random card nobody can predict
  select id, card_no into v_id, v_no from public.scratch_cards
   where user_id is null and box = (select min(box) from public.scratch_cards where user_id is null)
   order by random() limit 1 for update skip locked;
  if v_id is null then raise exception 'NO_CARDS_LEFT'; end if;
  update public.scratch_cards set user_id = v_uid, phone = v_phone, assigned_at = now() where id = v_id;
  return jsonb_build_object('card_no', v_no);
end $$;
revoke all on function public.claim_scratch_card() from public, anon;
grant execute on function public.claim_scratch_card() to authenticated;

-- ---------- customer: scratch = reveal + give the prize instantly ----------
create or replace function public.reveal_scratch_card()
returns jsonb language plpgsql security definer set search_path to '' as $$
declare v_uid uuid := auth.uid(); c public.scratch_cards%rowtype; k int;
begin
  if v_uid is null then raise exception 'LOGIN_REQUIRED'; end if;
  select * into c from public.scratch_cards where user_id = v_uid for update;
  if not found then raise exception 'NO_CARD'; end if;
  if c.scratched_at is null then
    update public.scratch_cards set scratched_at = now() where id = c.id;
    if c.prize in ('W500','W100') then
      insert into public.wallet_txns(user_id, amount, kind, ref_id, note)
      values (v_uid, case when c.prize = 'W500' then 500 else 100 end, 'prize', c.card_no, 'Scratch card #' || c.card_no || ' prize');
    elsif c.prize = 'WEEK_VEG' then
      insert into public.prize_credits(user_id, card_id, label, amount, remaining, valid_from, valid_to)
      values (v_uid, c.id, '1 week free sabzi', 1000, 1000, now(), now() + interval '7 days');
    elsif c.prize = 'MONTH_VEG' then
      for k in 0..3 loop
        insert into public.prize_credits(user_id, card_id, label, amount, remaining, valid_from, valid_to)
        values (v_uid, c.id, '1 month free sabzi · week ' || (k + 1), 1000, 1000, now() + make_interval(days => 7 * k), now() + make_interval(days => 7 * (k + 1)));
      end loop;
    elsif c.prize = 'OFF50' then
      insert into public.prize_credits(user_id, card_id, label, amount, remaining, min_order, valid_from, valid_to)
      values (v_uid, c.id, '₹50 off', 50, 50, 299, now(), now() + interval '15 days');
    end if;
  end if;
  return jsonb_build_object('card_no', c.card_no, 'prize', c.prize,
    'label_en', public.prize_label(c.prize, 'en'), 'label_hi', public.prize_label(c.prize, 'hi'));
end $$;
revoke all on function public.reveal_scratch_card() from public, anon;
grant execute on function public.reveal_scratch_card() to authenticated;

-- ---------- place_order: prize credit applied automatically, wallet optional (partial) ----------
drop function if exists public.place_order(jsonb, text, text, text, text, text, text, text, double precision, double precision);
create or replace function public.place_order(p_items jsonb, p_slot text, p_pay text, p_name text, p_phone text, p_address text, p_landmark text, p_client_ref text,
  p_lat double precision default null, p_lng double precision default null, p_use_wallet boolean default false)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare v_uid uuid := auth.uid(); v_sub int := 0; v_mrp int := 0; v_fee int; v_total int; v_kit boolean := false;
  v_items jsonb := '[]'::jsonb; it jsonb; pr public.products%rowtype; op jsonb; v_qty int; v_id bigint; v_bal int; v_exist public.orders%rowtype;
  v_free int; v_store bigint; v_km numeric; v_max numeric;
  v_left int; v_pu int := 0; v_wu int := 0; v_due int; v_pay text; v_status text; cr record; v_take int; v_uses jsonb := '[]'::jsonb; u jsonb;
begin
  if v_uid is null then raise exception 'LOGIN_REQUIRED'; end if;
  if p_pay not in ('wallet','cod','upi','online') then raise exception 'BAD_INPUT'; end if;
  if coalesce(trim(p_name),'') = '' or coalesce(trim(p_address),'') = '' or coalesce(p_phone,'') !~ '^[6-9][0-9]{9}$' then raise exception 'BAD_DETAILS'; end if;
  if (p_lat is null) <> (p_lng is null) or (p_lat is not null and (p_lat not between 6 and 38 or p_lng not between 68 and 98)) then raise exception 'BAD_LOCATION'; end if;
  if p_client_ref is not null then
    select * into v_exist from public.orders where user_id = v_uid and client_ref = p_client_ref;
    if found then return jsonb_build_object('id', v_exist.id, 'total', v_exist.total, 'fee', v_exist.delivery_fee, 'subtotal', v_exist.subtotal, 'status', v_exist.status,
      'kit', v_exist.has_kit, 'items', v_exist.items, 'duplicate', true, 'wallet_used', v_exist.wallet_used, 'prize_used', v_exist.prize_used,
      'due', v_exist.total - v_exist.wallet_used - v_exist.prize_used, 'pay', v_exist.pay_method, 'paid', v_exist.paid); end if;
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 40 then raise exception 'BAD_ITEMS'; end if;
  for it in select * from jsonb_array_elements(p_items) loop
    select * into pr from public.products where id = it->>'id' and active;
    if not found then raise exception 'ITEM_UNAVAILABLE:%', it->>'id'; end if;
    select o into op from jsonb_array_elements(pr.options) o where o->>'k' = it->>'opt' limit 1;
    if op is null then raise exception 'ITEM_UNAVAILABLE:%', it->>'id'; end if;
    v_qty := (it->>'qty')::int;
    if v_qty < 1 or v_qty > 50 then raise exception 'BAD_QTY'; end if;
    v_sub := v_sub + (op->>'price')::int * v_qty;
    v_mrp := v_mrp + coalesce((op->>'mrp')::int, (op->>'price')::int) * v_qty;
    v_kit := v_kit or pr.kit;
    v_items := v_items || jsonb_build_object('id', pr.id, 'name', pr.name_en, 'opt', op->>'en', 'qty', v_qty, 'price', (op->>'price')::int);
  end loop;
  perform pg_advisory_xact_lock(hashtext(v_uid::text));
  select n.store_id, n.km into v_store, v_km from public.nearest_store(p_lat, p_lng) n;
  select (value->>'max_km')::numeric into v_max from public.app_settings where key = 'delivery';
  if v_max is not null and v_km is not null and v_km > v_max then raise exception 'OUT_OF_AREA'; end if;
  v_free := public.free_deliveries_left(v_uid, p_phone);
  v_fee := public.delivery_fee_for(v_sub, v_free, v_km);
  v_total := v_sub + v_fee;

  -- 1) prize credits (free-sabzi weeks, ₹50 off) are always applied automatically
  v_left := v_total;
  for cr in select id, remaining from public.prize_credits
            where user_id = v_uid and remaining > 0 and now() >= valid_from and now() < valid_to and v_sub >= min_order
            order by valid_to, id for update loop
    exit when v_left <= 0;
    v_take := least(cr.remaining, v_left);
    v_uses := v_uses || jsonb_build_object('id', cr.id, 'amt', v_take);
    v_pu := v_pu + v_take; v_left := v_left - v_take;
  end loop;
  -- 2) wallet: when the customer chose to use it (or chose "wallet" as the payment)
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

  insert into public.orders(user_id, items, subtotal, delivery_fee, total, pay_method, zone, slot, name, phone, address, landmark, has_kit, status, paid, client_ref, lat, lng, store_id, distance_km, wallet_used, prize_used)
  values (v_uid, v_items, v_sub, v_fee, v_total, v_pay, 'sikar', left(p_slot,40), left(trim(p_name),80), p_phone, left(trim(p_address),300),
    left(trim(coalesce(p_landmark,'')),120), v_kit, v_status, v_due = 0, p_client_ref, p_lat, p_lng, v_store, v_km, v_wu, v_pu)
  returning id into v_id;
  for u in select * from jsonb_array_elements(v_uses) loop
    insert into public.prize_uses(order_id, credit_id, amount) values (v_id, (u->>'id')::bigint, (u->>'amt')::int);
    update public.prize_credits set remaining = remaining - (u->>'amt')::int where id = (u->>'id')::bigint;
  end loop;
  if v_wu > 0 then
    insert into public.wallet_txns(user_id, amount, kind, ref_id, note) values (v_uid, -v_wu, 'order', v_id, 'Order #' || v_id);
  end if;
  update public.profiles set full_name = left(trim(p_name),80), phone = p_phone, address = left(trim(p_address),300),
    landmark = left(trim(coalesce(p_landmark,'')),120), lat = coalesce(p_lat, lat), lng = coalesce(p_lng, lng) where id = v_uid;
  return jsonb_build_object('id', v_id, 'subtotal', v_sub, 'mrp', v_mrp, 'fee', v_fee, 'total', v_total, 'kit', v_kit, 'items', v_items,
    'status', v_status, 'balance', public.wallet_balance(v_uid), 'free_left', greatest(0, v_free - 1),
    'wallet_used', v_wu, 'prize_used', v_pu, 'due', v_due, 'pay', v_pay, 'paid', v_due = 0);
end $function$;
revoke all on function public.place_order(jsonb, text, text, text, text, text, text, text, double precision, double precision, boolean) from public, anon;
grant execute on function public.place_order(jsonb, text, text, text, text, text, text, text, double precision, double precision, boolean) to authenticated;

-- ---------- cancel: give back wallet + prize credit ----------
create or replace function public.admin_set_order_status(p_id bigint, p_status text)
returns void language plpgsql security definer set search_path to '' as $function$
declare o public.orders%rowtype;
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  if p_status not in ('awaiting_payment','placed','confirmed','out_for_delivery','delivered','cancelled') then raise exception 'BAD_STATUS'; end if;
  select * into o from public.orders where id = p_id for update;
  if not found then raise exception 'NO_ORDER'; end if;
  if o.status = 'cancelled' then raise exception 'ALREADY_CANCELLED'; end if;
  update public.orders set status = p_status where id = p_id;
  if p_status = 'cancelled' then
    if o.wallet_used > 0 then
      insert into public.wallet_txns(user_id, amount, kind, ref_id, note) values (o.user_id, o.wallet_used, 'refund', o.id, 'Refund for cancelled order #' || o.id);
    end if;
    update public.prize_credits c set remaining = c.remaining + u.amount from public.prize_uses u where u.order_id = o.id and u.credit_id = c.id;
    delete from public.prize_uses where order_id = o.id;
  end if;
end $function$;

-- ---------- money still to collect = total − wallet − prize ----------
do $$
declare d text;
begin
  d := pg_get_functiondef('public.admin_dashboard()'::regprocedure);
  d := replace(d, $q$'received_today', (select coalesce(sum(total),0)$q$, $q$'received_today', (select coalesce(sum(total - wallet_used - prize_used),0)$q$);
  d := replace(d, $q$'cash_pending', (select coalesce(sum(total),0)$q$, $q$'cash_pending', (select coalesce(sum(total - wallet_used - prize_used),0)$q$);
  if position('wallet_used' in d) = 0 then raise exception 'admin_dashboard patch failed'; end if;
  execute d;
  d := pg_get_functiondef('public.admin_payments(integer)'::regprocedure);
  d := replace(d, 'o.name who, o.total amount', 'o.name who, o.total - o.wallet_used - o.prize_used amount');
  if position('wallet_used' in d) = 0 then raise exception 'admin_payments patch failed'; end if;
  execute d;
  d := pg_get_functiondef('public.rider_orders()'::regprocedure);
  d := replace(d, $q$'distance_km', o.distance_km,$q$, $q$'distance_km', o.distance_km, 'wallet_used', o.wallet_used, 'prize_used', o.prize_used, 'due', o.total - o.wallet_used - o.prize_used, 'reward', public.reward_info(o.user_id),$q$);
  if position('reward_info' in d) = 0 then raise exception 'rider_orders patch failed'; end if;
  execute d;
end $$;

-- ---------- admin ----------
create or replace function public.admin_reward_infos(p_users uuid[])
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  return coalesce((select jsonb_object_agg(u, public.reward_info(u)) from unnest(p_users) u where public.reward_info(u) is not null), '{}'::jsonb);
end $$;

create or replace function public.admin_scratch()
returns jsonb language plpgsql stable security definer set search_path to '' as $$
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  return jsonb_build_object(
    'settings', public.scratch_cfg(),
    'home', (select value from public.app_settings where key = 'home'),
    'summary', (select jsonb_agg(x order by x.total) from (
        select prize, public.prize_label(prize) label, count(*) total, count(user_id) given, count(scratched_at) scratched,
               count(*) filter (where fulfilled) fulfilled from public.scratch_cards group by prize) x),
    'cards', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'card_no', c.card_no, 'box', c.box, 'prize', c.prize, 'label', public.prize_label(c.prize),
        'assigned_at', c.assigned_at, 'scratched_at', c.scratched_at, 'fulfilled', c.fulfilled, 'phone', coalesce(p.phone, c.phone),
        'name', p.full_name, 'email', p.email) order by c.assigned_at desc)
      from public.scratch_cards c left join public.profiles p on p.id = c.user_id where c.user_id is not null), '[]'::jsonb));
end $$;

create or replace function public.admin_card_fulfilled(p_id int, p_done boolean)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  update public.scratch_cards set fulfilled = p_done, fulfilled_at = case when p_done then now() end where id = p_id;
end $$;

create or replace function public.admin_save_setting(p_key text, p_value jsonb)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  if p_key not in ('home','scratch') or jsonb_typeof(p_value) <> 'object' then raise exception 'BAD_INPUT'; end if;
  insert into public.app_settings(key, value, updated_at) values (p_key, p_value, now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
end $$;

revoke all on function public.admin_reward_infos(uuid[]) from public, anon;
revoke all on function public.admin_scratch() from public, anon;
revoke all on function public.admin_card_fulfilled(int, boolean) from public, anon;
revoke all on function public.admin_save_setting(text, jsonb) from public, anon;
grant execute on function public.admin_reward_infos(uuid[]) to authenticated;
grant execute on function public.admin_scratch() to authenticated;
grant execute on function public.admin_card_fulfilled(int, boolean) to authenticated;
grant execute on function public.admin_save_setting(text, jsonb) to authenticated;
