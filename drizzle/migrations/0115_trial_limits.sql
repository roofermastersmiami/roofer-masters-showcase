-- Trial limits (Fredy, Dec 7 2026): the 30-day Pro trial that
-- create_crm_company_with_setup (0100) starts is a tasting menu, not the
-- whole kitchen.
--
--   * A trialing company gets TRIAL_MEASUREMENT_LIMIT (3) roof
--     measurements in total across the whole trial. The 3rd measurement
--     succeeds; the 4th is refused.
--   * When the trial window ends with no plan chosen, creating new work
--     pauses: no new measurements, leads, customers, properties, jobs,
--     proposals or estimates. Every existing record stays fully readable
--     and exportable — nothing is deleted, hidden or locked away.
--   * Picking a plan (status leaving 'trialing') lifts both gates at
--     once. Billing is still NOT live (see 0100): this migration gates
--     access only, it charges nothing and collects nothing.
--
-- Who is NEVER gated: companies with no subscription row (legacy),
-- companies on a real plan (status <> 'trialing'), and companies whose
-- trial carries no end date (trial_ends_at IS NULL — the 0100 backfill
-- state of every company that existed before self-serve signup,
-- Roofer Masters itself included). Only a company inside a real,
-- dated trial window — one a self-serve signup started — is measured
-- against these limits.
--
-- Enforcement lives here, in BEFORE INSERT triggers, not in app code,
-- so every creation path is covered by construction: all three
-- create_roof_report_request overloads, the manual-lead RPC, direct
-- client inserts under RLS, and any future caller. A measurement is
-- one roof_report_orders row; the automatic finish/refresh pipeline
-- only ever UPDATEs an existing order (0072/0087/0091 bookkeeping), so
-- refreshes of an existing report can never mint a newly counted
-- measurement — the count below only ever moves when a genuinely new
-- report is created.
--
-- The cap count runs under a per-company advisory transaction lock so
-- two simultaneous creations cannot both slip past the limit.
--
-- tenant-audit: reviewed — the guard reads only the target row's own
-- company subscription (NEW.company_id) and that same company's order
-- count; it exposes nothing across companies, writes nothing, and the
-- helper functions are not callable by any client role (trigger
-- invocation needs no EXECUTE grant).

CREATE OR REPLACE FUNCTION public.crm_trial_insert_block(
  p_company_id uuid,
  p_measurement boolean
) RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  sub record;
  used integer;
BEGIN
  IF p_company_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT status, trial_ends_at, created_at
    INTO sub
  FROM public.crm_company_subscriptions
  WHERE company_id = p_company_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  -- Not in a dated trial window: a real plan, a canceled record, or a
  -- grandfathered company whose backfilled trial has no end date.
  IF sub.status <> 'trialing' OR sub.trial_ends_at IS NULL THEN
    RETURN NULL;
  END IF;
  IF sub.trial_ends_at <= now() THEN
    RETURN 'trial_expired';
  END IF;
  IF p_measurement THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('crm-trial-cap:' || p_company_id::text, 0)
    );
    SELECT count(*) INTO used
    FROM public.roof_report_orders
    WHERE company_id = p_company_id
      AND created_at >= sub.created_at;
    -- The trial measurement limit: 3 in total. Mirrored by
    -- TRIAL_MEASUREMENT_LIMIT in src/lib/subscription.ts, which drives
    -- the meter and the copy; this trigger is the enforcement source
    -- of truth and the migration test pins both to the same number.
    IF used >= 3 THEN
      RETURN 'trial_measurement_limit';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_trial_measurement_insert()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  block_reason text := public.crm_trial_insert_block(NEW.company_id, true);
BEGIN
  IF block_reason = 'trial_expired' THEN
    RAISE EXCEPTION 'trial_expired: this company''s free trial has ended, so new measurements are paused until a plan is chosen';
  ELSIF block_reason = 'trial_measurement_limit' THEN
    RAISE EXCEPTION 'trial_measurement_limit: this company has used all 3 measurements included in its free trial';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_trial_new_work_insert()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  block_reason text := public.crm_trial_insert_block(NEW.company_id, false);
BEGIN
  IF block_reason = 'trial_expired' THEN
    RAISE EXCEPTION 'trial_expired: this company''s free trial has ended, so creating new work is paused until a plan is chosen';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.crm_trial_insert_block(uuid, boolean)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_trial_measurement_insert()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_trial_new_work_insert()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS crm_trial_guard_measurement ON public.roof_report_orders;
CREATE TRIGGER crm_trial_guard_measurement
  BEFORE INSERT ON public.roof_report_orders
  FOR EACH ROW EXECUTE FUNCTION public.guard_trial_measurement_insert();

DROP TRIGGER IF EXISTS crm_trial_guard_new_work ON public.leads;
CREATE TRIGGER crm_trial_guard_new_work
  BEFORE INSERT ON public.leads
  FOR EACH ROW EXECUTE FUNCTION public.guard_trial_new_work_insert();

DROP TRIGGER IF EXISTS crm_trial_guard_new_work ON public.crm_customers;
CREATE TRIGGER crm_trial_guard_new_work
  BEFORE INSERT ON public.crm_customers
  FOR EACH ROW EXECUTE FUNCTION public.guard_trial_new_work_insert();

DROP TRIGGER IF EXISTS crm_trial_guard_new_work ON public.crm_properties;
CREATE TRIGGER crm_trial_guard_new_work
  BEFORE INSERT ON public.crm_properties
  FOR EACH ROW EXECUTE FUNCTION public.guard_trial_new_work_insert();

DROP TRIGGER IF EXISTS crm_trial_guard_new_work ON public.roof_jobs;
CREATE TRIGGER crm_trial_guard_new_work
  BEFORE INSERT ON public.roof_jobs
  FOR EACH ROW EXECUTE FUNCTION public.guard_trial_new_work_insert();

DROP TRIGGER IF EXISTS crm_trial_guard_new_work ON public.proposals;
CREATE TRIGGER crm_trial_guard_new_work
  BEFORE INSERT ON public.proposals
  FOR EACH ROW EXECUTE FUNCTION public.guard_trial_new_work_insert();

DROP TRIGGER IF EXISTS crm_trial_guard_new_work ON public.roof_estimates;
CREATE TRIGGER crm_trial_guard_new_work
  BEFORE INSERT ON public.roof_estimates
  FOR EACH ROW EXECUTE FUNCTION public.guard_trial_new_work_insert();
