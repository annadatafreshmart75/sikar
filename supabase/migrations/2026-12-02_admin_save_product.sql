-- Admin saves rates / size on-off / stock through this checked function.
-- (products table is read-only for signed-in users since the 30 Nov security hardening)
create or replace function public.admin_save_product(p_id text, p_options jsonb, p_active boolean, p_in_stock boolean)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare pr public.products%rowtype; o jsonb; n jsonb; v_out jsonb := '[]'::jsonb; v_price int; v_mrp int; v_off boolean; v_def text; v_any boolean := false; d jsonb;
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  select * into pr from public.products where id = p_id for update;
  if not found then raise exception 'BAD_INPUT'; end if;
  if jsonb_typeof(p_options) <> 'array' then raise exception 'BAD_INPUT'; end if;
  for o in select x from jsonb_array_elements(pr.options) with ordinality t(x, i) order by i loop
    n := null;
    select x into n from jsonb_array_elements(p_options) x where x->>'k' = o->>'k' limit 1;
    v_price := coalesce(nullif(n->>'price', '')::int, (o->>'price')::int);
    v_mrp := coalesce(nullif(n->>'mrp', '')::int, (o->>'mrp')::int, v_price);
    if v_price < 1 or v_price > 100000 then raise exception 'BAD_PRICE'; end if;
    v_mrp := greatest(v_mrp, v_price);
    v_off := coalesce((n->>'off')::boolean, false);
    if not v_off then v_any := true; end if;
    if v_def is null and not v_off and coalesce((o->>'def')::boolean, false) then v_def := o->>'k'; end if;
    v_out := v_out || ((o - 'price' - 'mrp' - 'off' - 'def') || jsonb_build_object('price', v_price, 'mrp', v_mrp)
             || case when v_off then '{"off":true}'::jsonb else '{}'::jsonb end);
  end loop;
  if v_def is null then select x->>'k' into v_def from jsonb_array_elements(v_out) with ordinality t(x, i) where not coalesce((x->>'off')::boolean, false) order by i limit 1; end if;
  if v_def is null then v_def := v_out->0->>'k'; end if;
  select coalesce(jsonb_agg(case when x->>'k' = v_def then x || '{"def":true}'::jsonb else x end order by i), '[]'::jsonb) into v_out from jsonb_array_elements(v_out) with ordinality t(x, i);
  select x into d from jsonb_array_elements(v_out) x where x->>'k' = v_def limit 1;
  update public.products set options = v_out, price = (d->>'price')::int, mrp = (d->>'mrp')::int,
    active = coalesce(p_active, active), in_stock = coalesce(p_in_stock, in_stock) and v_any
  where id = p_id;
  return jsonb_build_object('options', v_out, 'in_stock', coalesce(p_in_stock, pr.in_stock) and v_any, 'active', coalesce(p_active, pr.active), 'was_in_stock', pr.in_stock);
end $$;
revoke all on function public.admin_save_product(text, jsonb, boolean, boolean) from public, anon;
grant execute on function public.admin_save_product(text, jsonb, boolean, boolean) to authenticated;
