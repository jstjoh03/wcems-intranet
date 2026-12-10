-- A supervisor carrying a delivery can see the employee name on that account.
create policy "uniform_accounts pickup supervisor select" on uniform_accounts for select
  using (exists (
    select 1 from uniform_orders o
    where o.account_id = uniform_accounts.id
      and o.picked_up_supervisor_user_id = current_app_user_id()
  ));
