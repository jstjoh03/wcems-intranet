-- Fix: "uniform_accounts pickup supervisor select" referenced uniform_orders,
-- whose policies reference uniform_accounts -> 42P17 infinite recursion on
-- every uniform_orders select (admin queue and employee pages read as empty;
-- PostgREST returned 500). Route the check through a SECURITY DEFINER
-- function so policy evaluation never re-enters RLS.
-- Applied to prod 2026-12-10 via MCP (uniform_fix_rls_recursion).

create or replace function public.is_pickup_supervisor_for_account(p_account_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from uniform_orders o
    where o.account_id = p_account_id
      and o.picked_up_supervisor_user_id = current_app_user_id()
  );
$$;

drop policy if exists "uniform_accounts pickup supervisor select" on uniform_accounts;
create policy "uniform_accounts pickup supervisor select" on uniform_accounts
  for select using (is_pickup_supervisor_for_account(id));
