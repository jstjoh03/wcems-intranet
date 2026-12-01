-- Action Center dismissals + import run history.
--
-- Action Center items are COMPUTED live from the pipeline, so a
-- "dismiss" cannot delete anything — it is a persisted suppression
-- keyed by (person, item, due date). When the underlying record
-- changes (new due date, a card lands), the computed item's key no
-- longer matches the suppression and the item reopens on its own.
-- Snoozes additionally expire on their `until` date.
--
-- cert_import_runs is the audit trail behind /clinical/imports: one
-- row per Preview or Apply of the Paycom / EMS1 importers, written by
-- the client after the cert-import edge function answers.

CREATE TABLE IF NOT EXISTS public.pipeline_dismissals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  -- Name snapshot: history rows must keep rendering after the person's
  -- record changes or the computed item disappears.
  person_name text NOT NULL,
  item text NOT NULL,
  due_on date,
  reason text NOT NULL CHECK (reason IN ('handled', 'na', 'snooze')),
  until date,
  note text,
  created_by uuid REFERENCES public.app_users(id) ON DELETE SET NULL,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One suppression per computed item identity (due_on is part of the
-- identity; NULL folds to a sentinel so the uniqueness still holds).
CREATE UNIQUE INDEX IF NOT EXISTS pipeline_dismissals_item_key
  ON public.pipeline_dismissals (user_id, item, COALESCE(due_on, '0001-01-01'::date));

ALTER TABLE public.pipeline_dismissals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pipeline_dismissals editor select" ON public.pipeline_dismissals;
CREATE POLICY "pipeline_dismissals editor select"
  ON public.pipeline_dismissals FOR SELECT
  USING (public.is_pipeline_editor());

DROP POLICY IF EXISTS "pipeline_dismissals editor all" ON public.pipeline_dismissals;
CREATE POLICY "pipeline_dismissals editor all"
  ON public.pipeline_dismissals FOR ALL
  USING (public.is_pipeline_editor())
  WITH CHECK (public.is_pipeline_editor());

CREATE TABLE IF NOT EXISTS public.cert_import_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mode text NOT NULL CHECK (mode IN ('paycom', 'ems1')),
  apply boolean NOT NULL,
  file_name text,
  rows_count integer,
  summary jsonb,
  created_by uuid REFERENCES public.app_users(id) ON DELETE SET NULL,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.cert_import_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "cert_import_runs editor select" ON public.cert_import_runs;
CREATE POLICY "cert_import_runs editor select"
  ON public.cert_import_runs FOR SELECT
  USING (public.is_pipeline_editor());

DROP POLICY IF EXISTS "cert_import_runs editor insert" ON public.cert_import_runs;
CREATE POLICY "cert_import_runs editor insert"
  ON public.cert_import_runs FOR INSERT
  WITH CHECK (public.is_pipeline_editor());

-- Table-level grants: the MCP migration role's default privileges do
-- NOT grant DML to the API roles (learned 2026-12-01 — RLS policies
-- alone left authenticated with 403s). RLS still filters rows.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.pipeline_dismissals TO authenticated, service_role;
GRANT SELECT, INSERT ON public.cert_import_runs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cert_import_runs TO service_role;

-- Demo accounts read everything and write nothing (new tables must be
-- re-guarded whenever one is added — demo_readonly_role migration).
SELECT public.attach_demo_guards();
