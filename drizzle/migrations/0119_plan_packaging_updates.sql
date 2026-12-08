-- Plan packaging updates (Fredy, Dec 8 2026): the Dec 7 packaging gets
-- its final numbers, and the trial cap learns which plan is on trial.
--
--   * Starter: 2 seats, 3 measurements a month included. Pro: 8
--     measurements a month. PDF studio, supplier price watch and
--     neighbor marketing move to Scale only. Those are PLAN_CATALOG
--     entitlements in src/lib/subscription.ts — display/catalog data,
--     so they need no SQL; what needs SQL is the trial cap and the
--     owner record below.
--   * The trial measurement cap (migration 0115) becomes plan-aware:
--     a company trialing the Starter plan gets 1 measurement in total
--     — just enough to see how measurement works — while every other
--     trial keeps the limit of 3. The cap is read from the
--     subscription row's plan_id, in both the block helper and (via
--     it) the measurement guard trigger. The guard's refusal message
--     no longer names a number, because the number now depends on the
--     plan; the stable 'trial_measurement_limit:' prefix the app
--     translates is unchanged.
--   * The platform owner's own company (crm_companies.slug =
--     'roofer-masters' — Roofer Masters) is carried on the full Scale
--     plan as an owner comp: its subscription's plan_id becomes
--     'scale'. ONLY plan_id changes — status and trial_ends_at are
--     untouched, so the record stays the open-ended, never-gated 0100
--     backfill state it has always been; the Plan & billing page now
--     shows it as the $249 Scale plan instead of a "$149 free trial".
--
-- Who is NEVER gated is unchanged from 0115: companies with no
-- subscription row, companies on a real plan (status <> 'trialing'),
-- and companies whose trial carries no end date. Billing is still NOT
-- live: this migration gates access only, it charges nothing.
--
-- tenant-audit: reviewed — the guard reads only the target row's own
-- company subscription (NEW.company_id) and that same company's order
-- count; it exposes nothing across companies, writes nothing, and the
-- helper functions are not callable by any client role (trigger
-- invocation needs no EXECUTE grant). The owner UPDATE targets exactly
-- one company by its platform slug and touches plan_id only.

CREATE OR REPLACE FUNCTION public.crm_trial_insert_block(
  p_company_id uuid,
  p_measurement boolean
) RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  sub record;
  used integer;
  measurement_cap integer;
BEGIN
  IF p_company_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT status, trial_ends_at, created_at, plan_id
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
    -- The trial measurement limit, per trialed plan (migration 0119):
    -- 1 in total on a Starter trial, 3 on any other. Mirrored by
    -- trialMeasurementLimitForPlan in src/lib/subscription.ts, which
    -- drives the meters and the copy; this trigger is the enforcement
    -- source of truth and the migration test pins both to the same
    -- numbers.
    measurement_cap := CASE WHEN sub.plan_id = 'starter' THEN 1 ELSE 3 END;
    IF used >= measurement_cap THEN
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
    RAISE EXCEPTION 'trial_measurement_limit: this company has used all measurements included in its free trial';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.crm_trial_insert_block(uuid, boolean)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_trial_measurement_insert()
  FROM PUBLIC, anon, authenticated;

-- The owner comp: Roofer Masters itself runs on the full Scale plan.
-- plan_id only — status and trial_ends_at stay exactly as they are, so
-- the company remains open-ended and never gated (migration 0115).
UPDATE public.crm_company_subscriptions AS sub
SET plan_id = 'scale'
FROM public.crm_companies AS company
WHERE company.id = sub.company_id
  AND company.slug = 'roofer-masters';
