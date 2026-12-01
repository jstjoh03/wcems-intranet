-- Automation heartbeats for the Admin Console health strip.
--
-- One row per automation, upserted by the edge function at the end of
-- every applied run (excel-to-list, m365-lifecycle, roster-sync). The
-- console reads it to show "last run 4 min ago · healthy" — and a row
-- that stops refreshing is the early warning that a pg_cron job
-- stalled silently. Writes come only from the service role; clients
-- (admins) read.

CREATE TABLE IF NOT EXISTS public.automation_status (
  key text PRIMARY KEY,
  ok boolean NOT NULL DEFAULT true,
  detail text,
  meta jsonb,
  last_run_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.automation_status ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "automation_status admin select" ON public.automation_status;
CREATE POLICY "automation_status admin select"
  ON public.automation_status FOR SELECT
  USING (public.is_admin());

-- No INSERT/UPDATE/DELETE policies: only the service role writes.

-- Table-level grants: the MCP migration role's default privileges do
-- NOT grant DML to the API roles (learned 2026-12-01 — the heartbeat
-- upserts 403'd until these were added). RLS still filters rows.
GRANT SELECT ON public.automation_status TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.automation_status TO service_role;

-- Demo accounts read everything and write nothing (new tables must be
-- re-guarded whenever one is added — demo_readonly_role migration).
SELECT public.attach_demo_guards();
