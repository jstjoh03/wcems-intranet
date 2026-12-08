-- Reminder cadence moves to 7d + 3d (Justin, 2026-12-08: 3d + 1d too
-- close together); nothing had sent yet, so the 1d column simply
-- becomes the 7d column. precourse_sent_at tracks the one-time
-- registration email (ACLS/PALS self-assessment).
alter table public.training_attendance
  rename column reminder_1d_sent_at to reminder_7d_sent_at;
alter table public.training_attendance
  add column if not exists precourse_sent_at timestamptz;
