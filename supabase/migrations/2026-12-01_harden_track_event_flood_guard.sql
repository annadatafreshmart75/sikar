-- Applied 2026-12-01 via MCP during a security audit / pentest of the live app.
-- Context: full black-box + white-box pentest found the data layer solid
-- (RLS correct on every table, all admin/rider RPCs guard with is_admin()/is_rider(),
-- place_order recomputes prices server-side, wallet credit requires a verified
-- Razorpay signature, credit_topup not callable by anon/authenticated).
--
-- The one real abuse vector was track_event(): an open, anon-callable analytics
-- endpoint with no rate limit — a script could flood public.site_events and fill
-- the free-tier database, taking the project (and site) down.
--
-- Fix: a global flood guard (same pattern as submit_job_application's hourly cap).
-- If > 3000 events land in the last minute (far above any real traffic for this
-- shop; a flood script produces this instantly), silently drop. track_event is
-- fire-and-forget analytics, so shopping is completely unaffected under attack.

create index if not exists site_events_at_idx on public.site_events (at);

create or replace function public.track_event(
  p_vid text, p_sid text, p_kind text,
  p_item text default null, p_src text default null,
  p_device text default null, p_new boolean default null)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if p_vid is null or length(p_vid) not between 6 and 40
     or p_sid is null or length(p_sid) not between 6 and 40 then return; end if;
  if p_kind not in ('visit','view_item','add_cart','checkout','order') then return; end if;
  -- flood guard: drop analytics when the table is being hammered
  if (select count(*) from public.site_events where at > now() - interval '1 minute') > 3000 then return; end if;
  if p_kind = 'visit' and exists (select 1 from public.site_events where sid = p_sid and kind = 'visit') then return; end if;
  insert into public.site_events (vid, sid, kind, item, src, device, is_new)
  values (p_vid, p_sid, p_kind, left(p_item,40), left(p_src,20), left(p_device,10), p_new);
end $$;

-- Defence-in-depth: referral_commission is a trigger function, never meant to be
-- called directly via the API. Remove direct EXECUTE from public roles.
revoke execute on function public.referral_commission() from anon, authenticated;
