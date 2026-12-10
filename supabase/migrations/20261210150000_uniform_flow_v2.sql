-- Uniform flow v2 (Justin, 2026-12-10):
--   • per-item fulfillment lanes: galls / office_embroidery (polos) / office (undershirts)
--   • new item statuses: embroidery, ready, out (picked up, awaiting delivery confirmation)
--   • over-allowance orders: flagged at submit, admin override picks carry-negative vs zero-out
--   • supervisor pickup accountability: who took it, both parties can confirm, Laurel nudged
--   • employee pickup preference at checkout; walk-in direct delivery
--   • reimbursements editable only by Accounting (uniform_accounting: Rhonda Becvar, Tori Bell)

-- ── Fulfillment lanes ──────────────────────────────────────────────
alter table uniform_approved_items add column if not exists fulfillment text not null default 'galls';
alter table uniform_order_items    add column if not exists fulfillment text not null default 'galls';

update uniform_approved_items set fulfillment = 'office_embroidery' where provided and name ilike '%polo%';
update uniform_approved_items set fulfillment = 'office'            where provided and name not ilike '%polo%';
-- Existing provided line items follow the same split.
update uniform_order_items set fulfillment = 'office_embroidery' where is_provided and item_name ilike '%polo%';
update uniform_order_items set fulfillment = 'office'            where is_provided and item_name not ilike '%polo%';

-- ── Order columns: over-allowance, pickup chain, reminders ─────────
alter table uniform_orders
  add column if not exists over_allowance boolean not null default false,
  add column if not exists over_amount numeric,
  add column if not exists override_mode text,          -- 'carry_negative' | 'zero_out'
  add column if not exists override_by text,
  add column if not exists override_at timestamptz,
  add column if not exists pickup_preference text not null default 'supervisor',  -- 'supervisor' | 'self'
  add column if not exists picked_up_by text,
  add column if not exists picked_up_supervisor_user_id uuid references app_users(id),
  add column if not exists picked_up_at timestamptz,
  add column if not exists picked_up_recorded_by text,
  add column if not exists delivery_confirmed_at timestamptz,
  add column if not exists delivery_confirmed_by text,
  add column if not exists delivery_reminder_at timestamptz,
  add column if not exists delivery_admin_nudge_at timestamptz,
  add column if not exists accounting_nudge_at timestamptz,
  add column if not exists accounting_nudge_count int not null default 0;

-- ── Accounting role (reimbursements) ───────────────────────────────
create table if not exists uniform_accounting (
  user_id uuid primary key references app_users(id) on delete cascade,
  added_by text,
  created_at timestamptz not null default now()
);
alter table uniform_accounting enable row level security;
create policy "uniform_accounting read" on uniform_accounting for select using (is_uniform_admin());

insert into uniform_accounting (user_id, added_by)
select id, 'flow v2 migration' from app_users
 where email in ('rhonda.becvar@wallercountyems.com', 'victoria.bell@wallercountyems.com')
on conflict (user_id) do nothing;

create or replace function public.is_uniform_accounting()
returns boolean language sql stable security definer set search_path to 'public'
as $$
  select exists (
    select 1 from public.uniform_accounting where user_id = public.current_app_user_id()
  );
$$;

-- ── Ledger: explicit admin override may carry a negative balance ───
create or replace function public.uniform_apply_transaction(
  p_account_id uuid, p_amount numeric, p_type text, p_note text,
  p_order_id uuid default null, p_line_item_id uuid default null,
  p_allow_negative boolean default false
) returns numeric language plpgsql security definer set search_path to 'public'
as $$
declare
  new_balance numeric;
begin
  if not (public.is_uniform_admin() or public.is_uniform_accounting()) then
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
  if p_type = 'debit' and new_balance < 0 and not p_allow_negative then
    raise exception 'insufficient allowance: a $% debit would leave this balance at $%', p_amount, new_balance;
  end if;
  insert into public.uniform_allowance_transactions (account_id, order_id, line_item_id, amount, type, note)
  values (p_account_id, p_order_id, p_line_item_id, p_amount, p_type, p_note);
  return new_balance;
end;
$$;

-- Drop the old 6-arg overload; 6-arg calls resolve to the new signature's default.
drop function if exists public.uniform_apply_transaction(uuid, numeric, text, text, uuid, uuid);

-- ── RLS: reimbursements editable only by Accounting ────────────────
drop policy if exists "uniform_orders admin all" on uniform_orders;
create policy "uniform_orders staff select" on uniform_orders for select
  using (is_uniform_admin() or is_uniform_accounting());
create policy "uniform_orders request write" on uniform_orders for update
  using  (type = 'request' and is_uniform_admin())
  with check (type = 'request' and is_uniform_admin());
create policy "uniform_orders reimb write" on uniform_orders for update
  using  (type = 'reimbursement' and is_uniform_accounting())
  with check (type = 'reimbursement' and is_uniform_accounting());
create policy "uniform_orders request delete" on uniform_orders for delete
  using (type = 'request' and is_uniform_admin());
create policy "uniform_orders reimb delete" on uniform_orders for delete
  using (type = 'reimbursement' and is_uniform_accounting());

drop policy if exists "uniform_order_items admin all" on uniform_order_items;
create policy "uniform_order_items staff select" on uniform_order_items for select
  using (is_uniform_admin() or is_uniform_accounting());
create policy "uniform_order_items request write" on uniform_order_items for update
  using (exists (select 1 from uniform_orders o where o.id = order_id and o.type = 'request') and is_uniform_admin())
  with check (is_uniform_admin());
create policy "uniform_order_items reimb write" on uniform_order_items for update
  using (exists (select 1 from uniform_orders o where o.id = order_id and o.type = 'reimbursement') and is_uniform_accounting())
  with check (is_uniform_accounting());
create policy "uniform_order_items request delete" on uniform_order_items for delete
  using (exists (select 1 from uniform_orders o where o.id = order_id and o.type = 'request') and is_uniform_admin());
create policy "uniform_order_items reimb delete" on uniform_order_items for delete
  using (exists (select 1 from uniform_orders o where o.id = order_id and o.type = 'reimbursement') and is_uniform_accounting());

-- Accounting can see accounts (names/balances behind reimbursements).
drop policy if exists "uniform_accounts own select" on uniform_accounts;
create policy "uniform_accounts own select" on uniform_accounts for select
  using (user_id = current_app_user_id() or is_uniform_admin() or is_uniform_accounting());

-- Accounting can read receipts.
drop policy if exists "uniform-receipts own or admin read" on storage.objects;
create policy "uniform-receipts own or admin read" on storage.objects for select
  using (bucket_id = 'uniform-receipts' and (
    is_uniform_admin() or is_uniform_accounting() or exists (
      select 1 from uniform_accounts a
      where a.id::text = (storage.foldername(name))[1] and a.user_id = current_app_user_id()
    )
  ));

-- ── Delivery confirmation (employee, named supervisor, or admin) ───
create or replace function public.uniform_confirm_delivery(p_order_id uuid)
returns void language plpgsql security definer set search_path to 'public'
as $$
declare
  o record;
  me uuid := public.current_app_user_id();
  who text;
begin
  select * into o from uniform_orders where id = p_order_id;
  if o.id is null then raise exception 'order not found'; end if;
  if o.picked_up_at is null then raise exception 'order has not been picked up'; end if;
  if o.delivery_confirmed_at is not null then return; end if;

  if public.is_uniform_admin() then
    who := 'admin';
  elsif o.picked_up_supervisor_user_id is not null and o.picked_up_supervisor_user_id = me then
    who := 'supervisor';
  elsif exists (select 1 from uniform_accounts a where a.id = o.account_id and a.user_id = me) then
    who := 'employee';
  else
    raise exception 'not your delivery to confirm';
  end if;

  update uniform_order_items
     set status = 'delivered',
         delivered_at = now(),
         delivered_by = coalesce((select full_name from app_users where id = me), who),
         delivery_method = case when who = 'employee' then 'confirmed_by_employee'
                                when who = 'supervisor' then 'confirmed_by_supervisor'
                                else 'confirmed_by_admin' end
   where order_id = p_order_id and status = 'out';

  update uniform_orders
     set delivery_confirmed_at = now(),
         delivery_confirmed_by = who || ' — ' || coalesce((select full_name from app_users where id = me), ''),
         status = 'delivered'
   where id = p_order_id;
end;
$$;
grant execute on function public.uniform_confirm_delivery(uuid) to authenticated;

-- Employees must see their pickup fields; supervisors must see orders they hold.
create policy "uniform_orders supervisor pickup select" on uniform_orders for select
  using (picked_up_supervisor_user_id = current_app_user_id());
create policy "uniform_order_items supervisor pickup select" on uniform_order_items for select
  using (exists (select 1 from uniform_orders o
                 where o.id = order_id and o.picked_up_supervisor_user_id = current_app_user_id()));

-- ── Notifications: pickup + override push through uniform-mail ─────
create or replace function public.notify_uniform_pickup()
returns trigger language plpgsql security definer set search_path to 'public'
as $$
begin
  if new.picked_up_at is not null and old.picked_up_at is null and new.delivery_confirmed_at is null then
    perform net.http_post(
      url     := 'https://orywxdbusnhsrkopmtme.supabase.co/functions/v1/uniform-mail',
      headers := '{"Content-Type": "application/json"}'::jsonb,
      body    := jsonb_build_object('kind', 'pickup', 'id', new.id)
    );
  end if;
  if new.override_at is not null and old.override_at is null then
    perform net.http_post(
      url     := 'https://orywxdbusnhsrkopmtme.supabase.co/functions/v1/uniform-mail',
      headers := '{"Content-Type": "application/json"}'::jsonb,
      body    := jsonb_build_object('kind', 'override', 'id', new.id)
    );
  end if;
  return new;
end;
$$;
drop trigger if exists uniform_orders_pickup_notify on uniform_orders;
create trigger uniform_orders_pickup_notify
  after update on uniform_orders
  for each row execute function public.notify_uniform_pickup();