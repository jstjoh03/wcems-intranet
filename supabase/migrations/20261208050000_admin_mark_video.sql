-- Group viewings (Justin, 2026-12-08): an admin can mark just the VIDEO
-- portion watched — e.g. two part-timers watching together on one
-- screen — so the quiz + attestation unlock for the employee to finish
-- themselves. Leaves completed_at / attestation untouched.
create or replace function public.admin_mark_required_training_video(
  training_id uuid, target_user_id uuid, note text default null
) returns uuid
language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_marker_id uuid;
  v_duration  numeric;
  v_row_id    uuid;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select id into v_marker_id from public.app_users where auth_user_id = auth.uid();
  select coalesce(duration_seconds, 0) into v_duration
    from public.required_trainings where id = training_id;
  insert into public.required_training_completions
    (required_training_id, user_id, started_at, watch_seconds, video_completed_at, marked_by, marked_note)
  values (training_id, target_user_id, now(), v_duration, now(), v_marker_id, note)
  on conflict (required_training_id, user_id) do update
    set started_at = coalesce(required_training_completions.started_at, excluded.started_at),
        watch_seconds = greatest(coalesce(required_training_completions.watch_seconds, 0), excluded.watch_seconds),
        video_completed_at = coalesce(required_training_completions.video_completed_at, excluded.video_completed_at),
        marked_by = v_marker_id,
        marked_note = coalesce(excluded.marked_note, required_training_completions.marked_note),
        updated_at = now()
  returning id into v_row_id;
  return v_row_id;
end;
$function$;
