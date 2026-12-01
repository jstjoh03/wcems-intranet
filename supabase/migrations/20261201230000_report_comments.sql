-- Month-level comments on the board report (Justin, 2026-12-01):
-- things that aren't a class — conference attendance, program notes —
-- typed once in the builder and printed as ADDITIONAL NOTES on the
-- generated PDF. Snapshotted into the report jsonb at filing so the
-- archive never drifts. Column inherits the table's existing grants.
ALTER TABLE public.training_monthly_reports ADD COLUMN IF NOT EXISTS comments text;
