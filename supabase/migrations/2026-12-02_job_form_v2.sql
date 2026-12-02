-- Job form v2: one role only (delivery / seller / hr / field), role-wise answers,
-- education, experience and a required introduction.
alter table public.job_applications
  add column if not exists education text,
  add column if not exists experience text,
  add column if not exists intro text,
  add column if not exists answers jsonb not null default '{}'::jsonb;

do $$ declare c text; begin
  for c in select conname from pg_constraint
    where conrelid = 'public.job_applications'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%roles%' loop
    execute format('alter table public.job_applications drop constraint %I', c);
  end loop;
end $$;
alter table public.job_applications
  add constraint job_applications_roles_check check (cardinality(roles) between 1 and 4
    and roles <@ array['delivery','seller','support','coordinator','hr','field']),
  add constraint job_applications_intro_check check (intro is null or char_length(intro) between 30 and 1000),
  add constraint job_applications_answers_check check (jsonb_typeof(answers) = 'object' and pg_column_size(answers) < 4000),
  add constraint job_applications_v2_text_check check (
    (education is null or char_length(education) <= 40) and (experience is null or char_length(experience) <= 40));

create or replace function public.submit_job_application_v2(
  p_role text, p_name text, p_phone text, p_age int, p_gender text, p_area text,
  p_education text, p_experience text, p_exp_where text, p_intro text, p_answers jsonb)
returns bigint language plpgsql security definer set search_path to '' as $$
declare v_phone text := right(regexp_replace(coalesce(p_phone,''), '\D', '', 'g'), 10); v_id bigint;
begin
  if p_role not in ('delivery','seller','hr','field') then raise exception 'BAD_ROLE'; end if;
  if coalesce(p_age,0) < 18 then raise exception 'UNDER_18'; end if;
  if v_phone !~ '^[6-9][0-9]{9}$' then raise exception 'BAD_PHONE'; end if;
  if char_length(btrim(coalesce(p_intro,''))) < 30 then raise exception 'SHORT_INTRO'; end if;
  if exists (select 1 from public.job_applications where phone = v_phone and created_at > now() - interval '7 days') then
    raise exception 'ALREADY_APPLIED';
  end if;
  if (select count(*) from public.job_applications where created_at > now() - interval '1 hour') > 200 then
    raise exception 'BUSY';
  end if;
  insert into public.job_applications(name, phone, age, gender, area, roles, has_bike, has_licence, note,
                                      education, experience, intro, answers)
  values (btrim(p_name), v_phone, p_age, nullif(p_gender,''), btrim(p_area), array[p_role],
          coalesce(p_answers->>'bike','') = 'Haan', coalesce(p_answers->>'lic','') = 'Haan',
          nullif(btrim(coalesce(p_exp_where,'')),''),
          nullif(btrim(coalesce(p_education,'')),''), nullif(btrim(coalesce(p_experience,'')),''),
          btrim(p_intro), coalesce(p_answers,'{}'::jsonb))
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.submit_job_application_v2(text,text,text,int,text,text,text,text,text,text,jsonb) from public;
grant execute on function public.submit_job_application_v2(text,text,text,int,text,text,text,text,text,text,jsonb) to anon, authenticated;
