-- Razorpay online payment (applied 25 Nov 2026 to project annadata-fresh-mart)
alter table public.orders add column if not exists rzp_order_id text, add column if not exists rzp_payment_id text;
create unique index if not exists orders_rzp_order_id_key on public.orders(rzp_order_id) where rzp_order_id is not null;

-- place_order: 'online' allowed, starts as 'awaiting_payment' (patched in place)
do $$
declare d text;
begin
  d := pg_get_functiondef('public.place_order(jsonb,text,text,text,text,text,text,text,double precision,double precision)'::regprocedure);
  d := replace(d, $q$p_pay not in ('wallet','cod','upi')$q$, $q$p_pay not in ('wallet','cod','upi','online')$q$);
  d := replace(d, $q$case when p_pay = 'upi' then 'awaiting_payment' else 'placed' end$q$, $q$case when p_pay in ('upi','online') then 'awaiting_payment' else 'placed' end$q$);
  execute d;
end $$;

create or replace function public.switch_to_cod(p_order bigint)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if auth.uid() is null then raise exception 'LOGIN_REQUIRED'; end if;
  update public.orders set pay_method = 'cod', status = 'placed'
   where id = p_order and user_id = auth.uid() and pay_method = 'online' and not paid and status = 'awaiting_payment';
  if not found then raise exception 'NO_ORDER'; end if;
end $$;
revoke all on function public.switch_to_cod(bigint) from public, anon;
grant execute on function public.switch_to_cod(bigint) to authenticated;

-- admin payments list shows the Razorpay payment ID
do $$
declare d text;
begin
  d := pg_get_functiondef('public.admin_payments(integer)'::regprocedure);
  d := replace(d, 'o.pay_method method, o.upi_ref note', 'o.pay_method method, coalesce(o.upi_ref, o.rzp_payment_id) note');
  execute d;
end $$;
