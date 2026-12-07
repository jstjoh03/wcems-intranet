-- Pinned schedule credentials that now disagree with the pipeline
-- derivation (ladder values only — deliberate designations like Chief/
-- CDO/P4 never match the pattern). Surfaced on the clinical board so a
-- promotion that is masked by a stale pin is visible the moment it
-- happens (Justin, 2026-12-08). Applied to production 2026-12-08 via MCP.
create or replace function public.sched_credential_mismatches()
returns table (user_id uuid, pinned text, derived text)
language sql stable security definer
set search_path to 'public'
as $$
  select c.user_id, c.credential, d.credential
  from public.sched_credentials c
  join public.sched_pipeline_credentials() d on d.user_id = c.user_id
  where c.credential is distinct from d.credential
    and c.credential ~ '^(EMT|AEMT|P1C|P1|P2|P3)(-FTO)?$'
    and d.credential ~ '^(EMT|AEMT|P1C|P1|P2|P3)(-FTO)?$'
    and (is_supervisor() or is_pipeline_editor() or is_fto_viewer());
$$;

grant execute on function public.sched_credential_mismatches() to authenticated;
