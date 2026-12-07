-- FTEP test scheduling (Justin, 2026-12-08): schedule credentialing
-- tests from the portal on days the trainee is on shift, link to an
-- Outlook event (.ics). Trainees read their own; pipeline editors manage.
-- Applied to production 2026-12-08 via MCP (restore_service_role_grants
-- default privileges cover service_role).

create table public.ftep_test_schedules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.app_users(id) on delete cascade,
  transition text not null,
  kind text not null default 'credentialing'
    check (kind in ('credentialing','protocol_exam','megacode','other')),
  scheduled_date date not null,
  start_time time not null default '09:00',
  end_time time not null default '10:30',
  location text not null default 'Training Room - EMS Admin',
  status text not null default 'scheduled'
    check (status in ('scheduled','completed','canceled')),
  note text,
  created_by uuid references public.app_users(id) on delete set null,
  invite_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.ftep_test_schedules enable row level security;

create policy "test_schedules board or self select" on public.ftep_test_schedules
  for select to authenticated
  using (
    is_supervisor() or is_pipeline_editor() or is_fto_viewer()
    or user_id = (select id from public.app_users where auth_user_id = auth.uid())
  );

create policy "test_schedules editor all" on public.ftep_test_schedules
  for all to authenticated
  using (is_pipeline_editor())
  with check (is_pipeline_editor());

grant select, insert, update, delete on public.ftep_test_schedules to authenticated;

-- Which days is this user on shift? Rotation (B,B,C,C,A,A anchored
-- 2026-04-06) plus explicit entries, minus time off and seat
-- displacement — the same resolution the schedule board uses. SECURITY
-- DEFINER so clinical editors can read availability without broad
-- sched table access; callers limited to the board roles or self.
create or replace function public.user_shift_days(p_user uuid, p_from date default current_date, p_days int default 45)
returns table (work_date date, unit_code text, how text)
language plpgsql stable security definer
set search_path to 'public'
as $$
begin
  if not (
    is_supervisor() or is_pipeline_editor() or is_fto_viewer()
    or p_user = (select id from public.app_users where auth_user_id = auth.uid())
  ) then
    raise exception 'not allowed';
  end if;

  return query
  with days as (
    select (p_from + g)::date as d from generate_series(0, greatest(p_days, 1) - 1) g
  ), platoon_day as (
    select d, (array['B','B','C','C','A','A'])[ (((d - date '2026-04-06') % 6) + 6) % 6 + 1 ] as platoon
    from days
  ), rot as (
    select pd.d, ra.seat_id
    from platoon_day pd
    join sched_rotation_assignments ra
      on ra.user_id = p_user and ra.platoon = pd.platoon
     and ra.effective_from <= pd.d
     and (ra.effective_to is null or ra.effective_to >= pd.d)
  ), ent as (
    select e.work_date as d, e.seat_id, e.kind, e.status, e.user_id
    from sched_entries e
    where e.work_date between p_from and p_from + greatest(p_days, 1)
  ), rotation_days as (
    select r.d, r.seat_id, 'rotation'::text as how
    from rot r
    where not exists (
      select 1 from ent x
      where x.d = r.d and x.seat_id = r.seat_id and x.user_id <> p_user
        and x.kind in ('event','pickup','trade','giveaway_cover') and x.status = 'scheduled')
      and not exists (
      select 1 from ent t where t.d = r.d and t.user_id = p_user and t.kind = 'timeoff')
  ), entry_days as (
    select e.d, e.seat_id, e.kind as how
    from ent e
    where e.user_id = p_user and e.status = 'scheduled'
      and e.kind in ('pickup','trade','giveaway_cover','event','rider','extra','rotation')
      and not exists (
        select 1 from ent t where t.d = e.d and t.user_id = p_user and t.kind = 'timeoff')
  ), all_days as (
    select * from rotation_days union select * from entry_days
  )
  select a.d, coalesce(u.code, u.label), min(a.how)
  from all_days a
  left join sched_seats s on s.id = a.seat_id
  left join sched_units u on u.id = s.unit_id
  group by a.d, coalesce(u.code, u.label)
  order by a.d;
end;
$$;

grant execute on function public.user_shift_days(uuid, date, int) to authenticated;
