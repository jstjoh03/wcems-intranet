-- Class reminder emails + public cancellation (Justin, 2026-12-08).
-- cancel_token gates the public cancel link; the two timestamps make
-- each reminder stage send once per registrant.
alter table public.training_attendance
  add column if not exists cancel_token uuid not null default gen_random_uuid(),
  add column if not exists reminder_3d_sent_at timestamptz,
  add column if not exists reminder_1d_sent_at timestamptz;
