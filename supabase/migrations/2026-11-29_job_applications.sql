-- "Join Our Team" job applications
create table if not exists public.job_applications (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  name text not null check (char_length(name) between 2 and 80),
  phone text not null check (phone ~ '^[6-9][0-9]{9}$'),
  age int not null check (age between 18 and 70),
  gender text check (gender in ('male','female','other')),
  area text not null check (char_length(area) between 2 and 120),
  roles text[] not null check (cardinality(roles) between 1 and 4
    and roles <@ array['delivery','seller','support','coordinator']),
  has_bike boolean not null default false,
  has_licence boolean not null default false,
  note text check (note is null or char_length(note) <= 500),
  status text not null default 'new' check (status in ('new','called','selected','rejected')),
  admin_note text
);
create index if not exists job_applications_created on public.job_applications (created_at desc);
alter table public.job_applications enable row level security;
drop policy if exists "admin reads applications" on public.job_applications;
create policy "admin reads applications" on public.job_applications for select to authenticated using ((select public.is_admin()));
revoke insert, update, delete, truncate on public.job_applications from anon, authenticated;

-- public submit (anyone, no login). One open application per phone per 7 days.
create or replace function public.submit_job_application(
  p_name text, p_phone text, p_age int, p_gender text, p_area text, p_roles text[],
  p_bike boolean default false, p_licence boolean default false, p_note text default null)
returns bigint language plpgsql security definer set search_path to '' as $$
declare v_phone text := right(regexp_replace(coalesce(p_phone,''), '\D', '', 'g'), 10); v_id bigint;
begin
  if coalesce(p_age,0) < 18 then raise exception 'UNDER_18'; end if;
  if v_phone !~ '^[6-9][0-9]{9}$' then raise exception 'BAD_PHONE'; end if;
  if exists (select 1 from public.job_applications where phone = v_phone and created_at > now() - interval '7 days') then
    raise exception 'ALREADY_APPLIED';
  end if;
  if (select count(*) from public.job_applications where created_at > now() - interval '1 hour') > 200 then
    raise exception 'BUSY';
  end if;
  insert into public.job_applications(name, phone, age, gender, area, roles, has_bike, has_licence, note)
  values (btrim(p_name), v_phone, p_age, nullif(p_gender,''), btrim(p_area),
          (select array_agg(distinct r) from unnest(p_roles) r), coalesce(p_bike,false), coalesce(p_licence,false), nullif(btrim(coalesce(p_note,'')),''))
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.submit_job_application(text,text,int,text,text,text[],boolean,boolean,text) from public;
grant execute on function public.submit_job_application(text,text,int,text,text,text[],boolean,boolean,text) to anon, authenticated;

create or replace function public.admin_set_application(p_id bigint, p_status text, p_note text default null)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not public.is_admin() then raise exception 'NOT_ADMIN'; end if;
  update public.job_applications set status = p_status, admin_note = coalesce(p_note, admin_note) where id = p_id;
end $$;
revoke all on function public.admin_set_application(bigint,text,text) from public, anon;
grant execute on function public.admin_set_application(bigint,text,text) to authenticated;
