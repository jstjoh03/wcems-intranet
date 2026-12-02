-- ─────────────────────────────────────────────────────────────────────
-- Uniform portal migration (Justin, 2026-12-02): folds the standalone
-- wcems-uniforms PWA (separate Supabase project pjvsrhsykghsffhtntjk)
-- into the employee portal. Tables mirror the legacy schema so the
-- data copy preserves every UUID; identity swaps from employees.email
-- (MSAL) to app_users via user_id. Legacy rows that never linked to
-- the roster keep user_id NULL — history is never dropped.
--
-- Also new here, per Justin's asks:
--   • uniform_approved_items  — the Chief's approved list (the legacy
--     approved_jackets table existed but was NEVER SEEDED, which is
--     why the jacket dropdown showed nothing).
--   • uniform_item_requests   — employees ask for an item to be added;
--     an email with one-click Approve/Deny goes to the Chief + Justin
--     (uniform-mail / uniform-request-decide edge functions).
--   • uniform_catalog_cache   — unfurled Galls product data (name,
--     image, price) behind the in-portal shop grid.
--   • uniform_roster_sync()   — the old cross-project uniforms-sync
--     edge cron becomes an in-database function: onboard / offboard /
--     Jan-1 allowance reset.
--
-- Mail routing (uniform-mail): Galls orders → Laurel (cc Justin),
-- reimbursements → accounting (cc Justin), add-item requests → the
-- Chief + Justin.
-- ─────────────────────────────────────────────────────────────────────

CREATE EXTENSION IF NOT EXISTS pg_net;

-- ── Accounts ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.uniform_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),  -- legacy employees.id carries over
  user_id uuid UNIQUE REFERENCES public.app_users(id) ON DELETE SET NULL,
  -- Name/email snapshots so unlinked legacy rows keep rendering.
  name text NOT NULL,
  email text,
  employee_type text NOT NULL DEFAULT 'full_time' CHECK (employee_type IN ('full_time', 'part_time')),
  annual_allowance numeric(10,2) NOT NULL DEFAULT 0,
  current_balance numeric(10,2) NOT NULL DEFAULT 0,
  is_admin boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  jacket_benefit_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS uniform_accounts_active_idx ON public.uniform_accounts (active);

-- ── Orders ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.uniform_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.uniform_accounts(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('request', 'reimbursement')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','ordered','received','notified','delivered','approved','issued','denied','cancelled')),
  receipt_path text,
  notes text,
  denial_reason text,
  balance_deducted boolean NOT NULL DEFAULT false,
  reimbursement_issued_at timestamptz,
  reimbursement_issued_by text,
  reimbursement_method text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS uniform_orders_account_idx ON public.uniform_orders (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS uniform_orders_status_idx ON public.uniform_orders (status);

DROP TRIGGER IF EXISTS uniform_orders_touch_updated_at ON public.uniform_orders;
CREATE TRIGGER uniform_orders_touch_updated_at
  BEFORE UPDATE ON public.uniform_orders
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- ── Order line items ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.uniform_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.uniform_orders(id) ON DELETE CASCADE,
  item_name text NOT NULL,
  item_url text,
  size text,
  qty integer NOT NULL DEFAULT 1,
  amount numeric(10,2),          -- reimbursement line amount (employee-entered)
  final_price numeric(10,2),     -- Galls confirmed price (admin-entered)
  tracking_number text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','ordered','received','notified','delivered','approved','denied','cancelled')),
  denial_reason text,
  is_jacket boolean NOT NULL DEFAULT false,
  jacket_benefit boolean NOT NULL DEFAULT false,
  notified_at timestamptz,
  notified_by text,
  delivered_at timestamptz,
  delivered_by text,
  delivery_method text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS uniform_order_items_order_idx ON public.uniform_order_items (order_id);

-- ── Allowance ledger + annual-reset archive ──────────────────────────
CREATE TABLE IF NOT EXISTS public.uniform_allowance_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.uniform_accounts(id) ON DELETE CASCADE,
  order_id uuid REFERENCES public.uniform_orders(id) ON DELETE SET NULL,
  line_item_id uuid REFERENCES public.uniform_order_items(id) ON DELETE SET NULL,
  amount numeric(10,2) NOT NULL,
  type text NOT NULL CHECK (type IN ('debit', 'credit')),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS uniform_allowance_tx_account_idx
  ON public.uniform_allowance_transactions (account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.uniform_allowance_resets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.uniform_accounts(id) ON DELETE CASCADE,
  year integer NOT NULL,
  employee_type text NOT NULL,
  amount numeric(10,2) NOT NULL,
  prev_balance numeric(10,2),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, year)
);

-- ── The Chief's approved list ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.uniform_approved_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  item_url text,
  price_note text,
  notes text,
  category text NOT NULL DEFAULT 'jacket',
  sort integer NOT NULL DEFAULT 100,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Add-an-item requests (one-click email approval) ──────────────────
CREATE TABLE IF NOT EXISTS public.uniform_item_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid REFERENCES public.uniform_accounts(id) ON DELETE SET NULL,
  requested_by_name text NOT NULL,
  item_name text NOT NULL,
  item_url text,
  reason text,
  category text NOT NULL DEFAULT 'jacket',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied')),
  -- sha-256 of the single-use decide token; the raw token lives only
  -- in the Approve/Deny links mailed to the Chief + Justin.
  decide_token_hash text,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Unfurled Galls product cache (the shop grid) ─────────────────────
CREATE TABLE IF NOT EXISTS public.uniform_catalog_cache (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_url text NOT NULL UNIQUE,
  name text,
  image_url text,
  price numeric(10,2),
  -- Popularity seed: how many legacy line items ordered this URL.
  order_count integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  fetched_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ── Admin helper ─────────────────────────────────────────────────────
-- Portal admins run the uniform program; legacy per-account is_admin
-- carries over so non-portal-admin uniform admins (if any) keep access.
CREATE OR REPLACE FUNCTION public.is_uniform_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.is_admin() OR EXISTS (
    SELECT 1 FROM public.uniform_accounts
    WHERE user_id = public.current_app_user_id() AND is_admin AND active
  );
$$;

-- ── Atomic balance move: ledger row + balance update together ────────
-- The legacy app did read-modify-write from the client; this keeps the
-- ledger and the balance from drifting apart. Admin-gated.
CREATE OR REPLACE FUNCTION public.uniform_apply_transaction(
  p_account_id uuid,
  p_amount numeric,
  p_type text,
  p_note text,
  p_order_id uuid DEFAULT NULL,
  p_line_item_id uuid DEFAULT NULL
)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  new_balance numeric;
BEGIN
  IF NOT public.is_uniform_admin() THEN
    RAISE EXCEPTION 'uniform admins only';
  END IF;
  IF p_type NOT IN ('debit', 'credit') OR p_amount <= 0 THEN
    RAISE EXCEPTION 'invalid transaction';
  END IF;
  UPDATE public.uniform_accounts
     SET current_balance = current_balance + CASE WHEN p_type = 'credit' THEN p_amount ELSE -p_amount END
   WHERE id = p_account_id
   RETURNING current_balance INTO new_balance;
  IF new_balance IS NULL THEN
    RAISE EXCEPTION 'account not found';
  END IF;
  INSERT INTO public.uniform_allowance_transactions (account_id, order_id, line_item_id, amount, type, note)
  VALUES (p_account_id, p_order_id, p_line_item_id, p_amount, p_type, p_note);
  RETURN new_balance;
END;
$$;

REVOKE ALL ON FUNCTION public.uniform_apply_transaction(uuid, numeric, text, text, uuid, uuid) FROM public;
GRANT EXECUTE ON FUNCTION public.uniform_apply_transaction(uuid, numeric, text, text, uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_uniform_admin() TO authenticated;

-- ── RLS ──────────────────────────────────────────────────────────────
ALTER TABLE public.uniform_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uniform_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uniform_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uniform_allowance_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uniform_allowance_resets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uniform_approved_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uniform_item_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uniform_catalog_cache ENABLE ROW LEVEL SECURITY;

-- accounts: own row visible; admins manage everyone.
DROP POLICY IF EXISTS "uniform_accounts own select" ON public.uniform_accounts;
CREATE POLICY "uniform_accounts own select"
  ON public.uniform_accounts FOR SELECT TO authenticated
  USING (user_id = public.current_app_user_id() OR public.is_uniform_admin());
DROP POLICY IF EXISTS "uniform_accounts admin all" ON public.uniform_accounts;
CREATE POLICY "uniform_accounts admin all"
  ON public.uniform_accounts FOR ALL TO authenticated
  USING (public.is_uniform_admin()) WITH CHECK (public.is_uniform_admin());

-- orders: own orders visible + insertable while pending; admins all.
DROP POLICY IF EXISTS "uniform_orders own select" ON public.uniform_orders;
CREATE POLICY "uniform_orders own select"
  ON public.uniform_orders FOR SELECT TO authenticated
  USING (
    public.is_uniform_admin() OR EXISTS (
      SELECT 1 FROM public.uniform_accounts a
      WHERE a.id = account_id AND a.user_id = public.current_app_user_id()
    )
  );
DROP POLICY IF EXISTS "uniform_orders own insert" ON public.uniform_orders;
CREATE POLICY "uniform_orders own insert"
  ON public.uniform_orders FOR INSERT TO authenticated
  WITH CHECK (
    status = 'pending' AND EXISTS (
      SELECT 1 FROM public.uniform_accounts a
      WHERE a.id = account_id AND a.user_id = public.current_app_user_id() AND a.active
    )
  );
DROP POLICY IF EXISTS "uniform_orders admin all" ON public.uniform_orders;
CREATE POLICY "uniform_orders admin all"
  ON public.uniform_orders FOR ALL TO authenticated
  USING (public.is_uniform_admin()) WITH CHECK (public.is_uniform_admin());

-- items: visible with their order; insertable while the parent order
-- is the caller's and still pending; admins all.
DROP POLICY IF EXISTS "uniform_order_items own select" ON public.uniform_order_items;
CREATE POLICY "uniform_order_items own select"
  ON public.uniform_order_items FOR SELECT TO authenticated
  USING (
    public.is_uniform_admin() OR EXISTS (
      SELECT 1 FROM public.uniform_orders o
      JOIN public.uniform_accounts a ON a.id = o.account_id
      WHERE o.id = order_id AND a.user_id = public.current_app_user_id()
    )
  );
DROP POLICY IF EXISTS "uniform_order_items own insert" ON public.uniform_order_items;
CREATE POLICY "uniform_order_items own insert"
  ON public.uniform_order_items FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.uniform_orders o
      JOIN public.uniform_accounts a ON a.id = o.account_id
      WHERE o.id = order_id AND a.user_id = public.current_app_user_id()
        AND o.status = 'pending'
    )
  );
DROP POLICY IF EXISTS "uniform_order_items admin all" ON public.uniform_order_items;
CREATE POLICY "uniform_order_items admin all"
  ON public.uniform_order_items FOR ALL TO authenticated
  USING (public.is_uniform_admin()) WITH CHECK (public.is_uniform_admin());

-- ledger + resets: own rows readable; writes go through the RPC/cron.
DROP POLICY IF EXISTS "uniform_allowance_tx own select" ON public.uniform_allowance_transactions;
CREATE POLICY "uniform_allowance_tx own select"
  ON public.uniform_allowance_transactions FOR SELECT TO authenticated
  USING (
    public.is_uniform_admin() OR EXISTS (
      SELECT 1 FROM public.uniform_accounts a
      WHERE a.id = account_id AND a.user_id = public.current_app_user_id()
    )
  );
DROP POLICY IF EXISTS "uniform_allowance_tx admin all" ON public.uniform_allowance_transactions;
CREATE POLICY "uniform_allowance_tx admin all"
  ON public.uniform_allowance_transactions FOR ALL TO authenticated
  USING (public.is_uniform_admin()) WITH CHECK (public.is_uniform_admin());

DROP POLICY IF EXISTS "uniform_allowance_resets own select" ON public.uniform_allowance_resets;
CREATE POLICY "uniform_allowance_resets own select"
  ON public.uniform_allowance_resets FOR SELECT TO authenticated
  USING (
    public.is_uniform_admin() OR EXISTS (
      SELECT 1 FROM public.uniform_accounts a
      WHERE a.id = account_id AND a.user_id = public.current_app_user_id()
    )
  );
DROP POLICY IF EXISTS "uniform_allowance_resets admin all" ON public.uniform_allowance_resets;
CREATE POLICY "uniform_allowance_resets admin all"
  ON public.uniform_allowance_resets FOR ALL TO authenticated
  USING (public.is_uniform_admin()) WITH CHECK (public.is_uniform_admin());

-- approved items + catalog: everyone signed in reads; admins write.
DROP POLICY IF EXISTS "uniform_approved_items select" ON public.uniform_approved_items;
CREATE POLICY "uniform_approved_items select"
  ON public.uniform_approved_items FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "uniform_approved_items admin all" ON public.uniform_approved_items;
CREATE POLICY "uniform_approved_items admin all"
  ON public.uniform_approved_items FOR ALL TO authenticated
  USING (public.is_uniform_admin()) WITH CHECK (public.is_uniform_admin());

DROP POLICY IF EXISTS "uniform_catalog_cache select" ON public.uniform_catalog_cache;
CREATE POLICY "uniform_catalog_cache select"
  ON public.uniform_catalog_cache FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "uniform_catalog_cache admin all" ON public.uniform_catalog_cache;
CREATE POLICY "uniform_catalog_cache admin all"
  ON public.uniform_catalog_cache FOR ALL TO authenticated
  USING (public.is_uniform_admin()) WITH CHECK (public.is_uniform_admin());

-- item requests: own rows insertable/readable; admins all; the decide
-- edge function writes with service role.
DROP POLICY IF EXISTS "uniform_item_requests own select" ON public.uniform_item_requests;
CREATE POLICY "uniform_item_requests own select"
  ON public.uniform_item_requests FOR SELECT TO authenticated
  USING (
    public.is_uniform_admin() OR EXISTS (
      SELECT 1 FROM public.uniform_accounts a
      WHERE a.id = account_id AND a.user_id = public.current_app_user_id()
    )
  );
DROP POLICY IF EXISTS "uniform_item_requests own insert" ON public.uniform_item_requests;
CREATE POLICY "uniform_item_requests own insert"
  ON public.uniform_item_requests FOR INSERT TO authenticated
  WITH CHECK (
    status = 'pending' AND decide_token_hash IS NULL AND EXISTS (
      SELECT 1 FROM public.uniform_accounts a
      WHERE a.id = account_id AND a.user_id = public.current_app_user_id() AND a.active
    )
  );
DROP POLICY IF EXISTS "uniform_item_requests admin all" ON public.uniform_item_requests;
CREATE POLICY "uniform_item_requests admin all"
  ON public.uniform_item_requests FOR ALL TO authenticated
  USING (public.is_uniform_admin()) WITH CHECK (public.is_uniform_admin());

-- Table-level grants: MCP-applied migrations give the API roles NO
-- default privileges (RLS alone = 403s — learned 2026-12-01).
GRANT SELECT, INSERT, UPDATE, DELETE ON public.uniform_accounts,
  public.uniform_orders, public.uniform_order_items,
  public.uniform_allowance_transactions, public.uniform_allowance_resets,
  public.uniform_approved_items, public.uniform_item_requests,
  public.uniform_catalog_cache TO authenticated, service_role;

-- Demo accounts read everything, write nothing.
SELECT public.attach_demo_guards();

-- ── Receipts bucket (private) ────────────────────────────────────────
INSERT INTO storage.buckets (id, name, public)
VALUES ('uniform-receipts', 'uniform-receipts', false)
ON CONFLICT (id) DO NOTHING;

-- Path convention: <account_id>/<ts>.<ext> (same as legacy). Owners
-- write/read their own prefix; uniform admins read everything.
DROP POLICY IF EXISTS "uniform-receipts own insert" ON storage.objects;
CREATE POLICY "uniform-receipts own insert"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'uniform-receipts' AND EXISTS (
      SELECT 1 FROM public.uniform_accounts a
      WHERE a.id::text = (storage.foldername(name))[1]
        AND a.user_id = public.current_app_user_id() AND a.active
    )
  );
DROP POLICY IF EXISTS "uniform-receipts own or admin read" ON storage.objects;
CREATE POLICY "uniform-receipts own or admin read"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'uniform-receipts' AND (
      public.is_uniform_admin() OR EXISTS (
        SELECT 1 FROM public.uniform_accounts a
        WHERE a.id::text = (storage.foldername(name))[1]
          AND a.user_id = public.current_app_user_id()
      )
    )
  );

-- ── Mail triggers → uniform-mail edge function ───────────────────────
-- verify_jwt is OFF on uniform-mail (pg_net sends no JWT). The
-- function fetches the row + line items itself (retrying briefly,
-- since items are inserted right after the order).
CREATE OR REPLACE FUNCTION public.notify_uniform_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM net.http_post(
    url     := 'https://orywxdbusnhsrkopmtme.supabase.co/functions/v1/uniform-mail',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body    := jsonb_build_object('kind', 'order', 'id', NEW.id)
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS uniform_orders_notify ON public.uniform_orders;
CREATE TRIGGER uniform_orders_notify
  AFTER INSERT ON public.uniform_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_uniform_order();

CREATE OR REPLACE FUNCTION public.notify_uniform_item_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM net.http_post(
    url     := 'https://orywxdbusnhsrkopmtme.supabase.co/functions/v1/uniform-mail',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body    := jsonb_build_object('kind', 'item_request', 'id', NEW.id)
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS uniform_item_requests_notify ON public.uniform_item_requests;
CREATE TRIGGER uniform_item_requests_notify
  AFTER INSERT ON public.uniform_item_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_uniform_item_request();

-- ── Roster sync, now in-database ─────────────────────────────────────
-- Replaces the cross-project uniforms-sync edge cron. Same semantics:
--   ONBOARD  active person-accounts (role ≠ admin) created on/after
--            2026-10-27 with no uniform account get one at the
--            standard allowance (part_time $150 / full_time $250).
--            Volunteers are SKIPPED — the uniform program covers paid
--            staff; a volunteer who needs an account is added by an
--            admin by hand.
--   LINK     unlinked accounts adopt a roster row matching by email.
--   OFFBOARD accounts whose roster person went inactive deactivate
--            (one-way; reactivation stays a deliberate admin action).
--   RESET    on/after Jan 1 2027 (America/Chicago) each active account
--            missing a uniform_allowance_resets row for the new year
--            is topped up to the full amount; the prior balance is
--            archived on the reset row (use it or lose it). The
--            UNIQUE (account_id, year) claim makes this idempotent.
CREATE OR REPLACE FUNCTION public.uniform_roster_sync()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  yr integer := EXTRACT(year FROM (now() AT TIME ZONE 'America/Chicago'))::integer;
  linked integer; onboarded integer; offboarded integer; resets integer := 0;
BEGIN
  -- LINK by exact email (case-insensitive) where user_id is missing.
  WITH l AS (
    UPDATE public.uniform_accounts ua
       SET user_id = au.id
      FROM public.app_users au
     WHERE ua.user_id IS NULL AND ua.email IS NOT NULL
       AND lower(au.email) = lower(ua.email)
       AND NOT EXISTS (SELECT 1 FROM public.uniform_accounts x WHERE x.user_id = au.id)
     RETURNING ua.id
  ) SELECT count(*) INTO linked FROM l;

  -- ONBOARD paid staff hired on/after the watermark.
  WITH o AS (
    INSERT INTO public.uniform_accounts (user_id, name, email, employee_type, annual_allowance, current_balance)
    SELECT au.id, au.full_name, au.email,
           CASE WHEN au.employment_type = 'part_time' THEN 'part_time' ELSE 'full_time' END,
           CASE WHEN au.employment_type = 'part_time' THEN 150 ELSE 250 END,
           CASE WHEN au.employment_type = 'part_time' THEN 150 ELSE 250 END
      FROM public.app_users au
     WHERE au.active AND au.account_type = 'person' AND au.role <> 'admin'
       AND COALESCE(au.employment_type, 'full_time') IN ('full_time', 'part_time')
       AND au.created_at >= '2026-10-27'
       AND NOT EXISTS (SELECT 1 FROM public.uniform_accounts x WHERE x.user_id = au.id)
       AND (au.email IS NULL OR NOT EXISTS (
             SELECT 1 FROM public.uniform_accounts x WHERE lower(x.email) = lower(au.email)))
    RETURNING id
  ) SELECT count(*) INTO onboarded FROM o;

  -- OFFBOARD when the roster person went inactive.
  WITH f AS (
    UPDATE public.uniform_accounts ua
       SET active = false
      FROM public.app_users au
     WHERE ua.user_id = au.id AND ua.active AND NOT au.active
     RETURNING ua.id
  ) SELECT count(*) INTO offboarded FROM f;

  -- RESET: 2027 and later only; 2026 balances are never touched.
  IF yr >= 2027 THEN
    WITH candidates AS (
      SELECT ua.id, ua.current_balance,
             CASE WHEN COALESCE(au.employment_type, ua.employee_type) = 'part_time'
                  THEN 'part_time' ELSE 'full_time' END AS etype
        FROM public.uniform_accounts ua
        LEFT JOIN public.app_users au ON au.id = ua.user_id
       WHERE ua.active
         AND NOT EXISTS (SELECT 1 FROM public.uniform_allowance_resets r
                          WHERE r.account_id = ua.id AND r.year = yr)
    ), stamped AS (
      INSERT INTO public.uniform_allowance_resets (account_id, year, employee_type, amount, prev_balance)
      SELECT id, yr, etype, CASE WHEN etype = 'part_time' THEN 150 ELSE 250 END, current_balance
        FROM candidates
      ON CONFLICT (account_id, year) DO NOTHING
      RETURNING account_id, employee_type, amount
    )
    UPDATE public.uniform_accounts ua
       SET employee_type = s.employee_type,
           annual_allowance = s.amount,
           current_balance = s.amount
      FROM stamped s
     WHERE ua.id = s.account_id;
    GET DIAGNOSTICS resets = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object('linked', linked, 'onboarded', onboarded,
                            'offboarded', offboarded, 'resets', resets);
END;
$$;

-- Hourly, replacing the retired uniforms-sync edge cron. Guarded for
-- replays.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'uniform-roster-sync-hourly') THEN
    PERFORM cron.schedule('uniform-roster-sync-hourly', '25 * * * *',
                          'SELECT public.uniform_roster_sync();');
  END IF;
END $$;
