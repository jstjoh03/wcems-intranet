-- Upcoming-classes seat counts under-read when someone registered in
-- the portal without a Wix booking (Justin, 2026-12-08: BLS 12/15
-- showed 0/8 with 2 registered). Signed-in users may read per-session
-- REGISTERED COUNTS (no names) to overlay on the Wix numbers.
create or replace function public.training_portal_registered_counts()
returns table(wix_service_id text, class_date date, registered bigint)
language sql stable security definer set search_path to 'public'
as $$
  select cs.wix_service_id, cs.class_date, count(ta.id)
  from course_sessions cs
  join training_attendance ta
    on ta.session_id = cs.session_id and ta.phase = 'registered'
  where cs.class_date >= (now() at time zone 'America/Chicago')::date
    and cs.wix_service_id is not null
  group by 1, 2
$$;
grant execute on function public.training_portal_registered_counts() to authenticated;
