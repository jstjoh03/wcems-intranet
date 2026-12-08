-- A debit may never take a uniform allowance below zero (Justin, 2026-12-08).
-- The exception aborts the whole call, so the balance update rolls back.
create or replace function public.uniform_apply_transaction(
  p_account_id uuid, p_amount numeric, p_type text, p_note text,
  p_order_id uuid default null, p_line_item_id uuid default null
) returns numeric
language plpgsql security definer set search_path to 'public'
as $function$
declare
  new_balance numeric;
begin
  if not public.is_uniform_admin() then
    raise exception 'uniform admins only';
  end if;
  if p_type not in ('debit', 'credit') or p_amount <= 0 then
    raise exception 'invalid transaction';
  end if;
  update public.uniform_accounts
     set current_balance = current_balance + case when p_type = 'credit' then p_amount else -p_amount end
   where id = p_account_id
   returning current_balance into new_balance;
  if new_balance is null then
    raise exception 'account not found';
  end if;
  if p_type = 'debit' and new_balance < 0 then
    raise exception 'insufficient allowance: a $% debit would leave this balance at $%', p_amount, new_balance;
  end if;
  insert into public.uniform_allowance_transactions (account_id, order_id, line_item_id, amount, type, note)
  values (p_account_id, p_order_id, p_line_item_id, p_amount, p_type, p_note);
  return new_balance;
end;
$function$;
