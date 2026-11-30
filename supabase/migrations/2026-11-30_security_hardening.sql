-- Applied 30 Nov 2026 via Supabase MCP (security_hardening_mfa_admin_least_privilege)
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path to '' as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false)
     and coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
$$;
do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;
grant select on public.products to anon, authenticated;
grant update (options, price, mrp, active) on public.products to authenticated;
grant select on public.profiles to authenticated;
grant update (full_name, phone, address, landmark) on public.profiles to authenticated;
grant select on public.orders, public.wallet_txns, public.wallet_topups, public.membership_requests,
                public.complaints, public.scratch_cards, public.prize_credits, public.prize_uses,
                public.job_applications to authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;

-- 30 Nov 2026 (later): owner asked to remove the authenticator-app 2-step; admin = Gmail login only again.
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path to '' as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false)
$$;
