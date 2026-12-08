-- Post-pass test review (Justin, 2026-12-08): once someone has PASSED a
-- required-training test, they can see what they missed — question,
-- their pick, and the correct answer, from their latest passing
-- attempt. Locked until a pass so the answer key can't be farmed
-- across retakes.
create or replace function public.rt_quiz_review(p_training_id uuid)
returns jsonb
language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_uid uuid;
  v_score numeric;
  v_answers jsonb;
  v_qs jsonb;
begin
  select id into v_uid from app_users where auth_user_id = auth.uid() and active;
  if v_uid is null then
    raise exception 'Not signed in.';
  end if;
  select quiz_score into v_score
  from required_training_completions
  where required_training_id = p_training_id and user_id = v_uid;
  if v_score is null then
    raise exception 'Pass the test first — the review unlocks after a passing score.';
  end if;
  select answers into v_answers
  from rt_quiz_attempts
  where training_id = p_training_id and user_id = v_uid and passed
  order by created_at desc
  limit 1;
  select coalesce(jsonb_agg(jsonb_build_object(
      'no', q.no,
      'prompt', q.prompt,
      'options', q.options,
      'correctIdx', q.correct_idx,
      'pickedIdx', nullif(coalesce(v_answers->>(q.id::text), ''), '')::int
    ) order by q.no), '[]'::jsonb)
  into v_qs
  from (
    select id, prompt, options, correct_idx,
           row_number() over (order by sort, created_at) as no
    from rt_quiz_questions
    where training_id = p_training_id and active
  ) q;
  return jsonb_build_object('score', v_score, 'questions', v_qs);
end
$function$;
grant execute on function public.rt_quiz_review(uuid) to authenticated;
