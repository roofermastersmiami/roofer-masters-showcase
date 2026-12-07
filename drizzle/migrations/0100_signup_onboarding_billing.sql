-- Self-serve roofer signup/onboarding + platform subscription billing PLUMBING.
--
-- What this migration does:
--   * a plan catalog (crm_subscription_plans) and one subscription record per
--     company (crm_company_subscriptions) so the CRM can show each company its
--     plan and status;
--   * a company profile row (phone, service area) collected at signup;
--   * onboarding checklist step rows for the guided first run;
--   * create_crm_company_with_setup(): the atomic signup RPC — company, owner
--     membership, profile, default trial subscription, and the legacy owner
--     role the dashboard gate reads — in one transaction.
--
-- BILLING IS NOT LIVE. Nothing here (or anywhere in the app) charges a
-- subscription: there is no checkout, no payment method collection and no
-- provider subscription object. Subscription rows are platform-managed state
-- only — clients can read their own company's row and can never write one, so
-- no company can mark itself active/trialing from the browser.
--
-- tenant-audit: reviewed — every company-scoped table here
-- (crm_company_subscriptions, crm_company_profiles,
-- crm_company_onboarding_steps) enables FORCE RLS and scopes reads/writes
-- through is_crm_company_member / is_crm_company_admin, the same helpers as
-- 0041. crm_company_subscriptions deliberately grants authenticated SELECT
-- only, with no INSERT/UPDATE/DELETE policy at all: subscription state is
-- writable solely by service_role. The plan catalog is platform reference
-- data (no tenant rows) and is read-only to clients. The one SECURITY
-- DEFINER function, create_crm_company_with_setup, derives the actor only
-- from auth.uid(), refuses accounts that already hold a membership, and
-- writes only rows keyed to the company it creates in the same transaction
-- for that same uid (company, owner membership, profile, trial
-- subscription, onboarding step); its user_roles insert targets the
-- caller's own uid with ON CONFLICT DO NOTHING, mirroring the 0000 owner
-- trigger. EXECUTE is revoked from PUBLIC/anon.

DO $$ BEGIN
  CREATE TYPE public.crm_subscription_status AS ENUM (
    'trialing', 'active', 'past_due', 'canceled'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ---------------------------------------------------------------------------
-- Plan catalog (platform reference data; proposed prices — see
-- docs/subscription-pricing.md. Fredy sets the final numbers.)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.crm_subscription_plans (
  id text PRIMARY KEY CHECK (char_length(btrim(id)) BETWEEN 2 AND 40),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 2 AND 80),
  monthly_price_cents integer NOT NULL CHECK (monthly_price_cents >= 0),
  blurb text NOT NULL DEFAULT '' CHECK (char_length(blurb) <= 240),
  sort_order integer NOT NULL DEFAULT 0,
  is_listed boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.crm_subscription_plans (id, name, monthly_price_cents, blurb, sort_order)
VALUES
  ('starter', 'Starter', 7900,
   'For a solo roofer: the full CRM, roof measurements included, one workspace.', 1),
  ('pro', 'Pro', 14900,
   'For a growing company: team seats, proposals, permitting and priority measurement queue.', 2),
  ('scale', 'Scale', 24900,
   'For multi-crew operations: everything in Pro, more seats and multiple workspaces.', 3)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.crm_subscription_plans ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON public.crm_subscription_plans TO authenticated;
GRANT ALL ON public.crm_subscription_plans TO service_role;

DROP POLICY IF EXISTS "Signed-in users can read the plan catalog" ON public.crm_subscription_plans;
CREATE POLICY "Signed-in users can read the plan catalog"
  ON public.crm_subscription_plans FOR SELECT TO authenticated
  USING (true);

DROP TRIGGER IF EXISTS crm_subscription_plans_updated_at ON public.crm_subscription_plans;
CREATE TRIGGER crm_subscription_plans_updated_at
  BEFORE UPDATE ON public.crm_subscription_plans
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- One subscription record per company. Platform-managed: members may read
-- their own company's record; only service_role can write, so billing state
-- can never be self-granted from a client.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.crm_company_subscriptions (
  company_id uuid PRIMARY KEY
    REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  plan_id text NOT NULL
    REFERENCES public.crm_subscription_plans(id) ON DELETE RESTRICT,
  status public.crm_subscription_status NOT NULL DEFAULT 'trialing',
  trial_ends_at timestamptz,
  current_period_start timestamptz,
  current_period_end timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.crm_company_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_company_subscriptions FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.crm_company_subscriptions FROM PUBLIC, anon;
GRANT SELECT ON public.crm_company_subscriptions TO authenticated;
GRANT ALL ON public.crm_company_subscriptions TO service_role;

DROP POLICY IF EXISTS "Company members read their subscription" ON public.crm_company_subscriptions;
CREATE POLICY "Company members read their subscription"
  ON public.crm_company_subscriptions FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

DROP TRIGGER IF EXISTS crm_company_subscriptions_updated_at ON public.crm_company_subscriptions;
CREATE TRIGGER crm_company_subscriptions_updated_at
  BEFORE UPDATE ON public.crm_company_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Every company that already exists gets the same honest default a new
-- signup gets: Pro plan, trialing, and — because billing is not live — no
-- charge of any kind.
INSERT INTO public.crm_company_subscriptions (company_id, plan_id, status, trial_ends_at)
SELECT id, 'pro', 'trialing', NULL
FROM public.crm_companies
ON CONFLICT (company_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Company profile basics collected at signup (phone, service area).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.crm_company_profiles (
  company_id uuid PRIMARY KEY
    REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  phone text
    CHECK (phone IS NULL OR char_length(phone) <= 40),
  service_area text
    CHECK (service_area IS NULL OR char_length(service_area) <= 160),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.crm_company_profiles IS
  'Company basics collected at self-serve signup (phone, service area); shown on proposals, invoices and the billing page.';

ALTER TABLE public.crm_company_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_company_profiles FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.crm_company_profiles FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON public.crm_company_profiles TO authenticated;
GRANT ALL ON public.crm_company_profiles TO service_role;

DROP POLICY IF EXISTS "Company members read company profile" ON public.crm_company_profiles;
CREATE POLICY "Company members read company profile"
  ON public.crm_company_profiles FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

DROP POLICY IF EXISTS "Company admins create company profile" ON public.crm_company_profiles;
CREATE POLICY "Company admins create company profile"
  ON public.crm_company_profiles FOR INSERT TO authenticated
  WITH CHECK (public.is_crm_company_admin(company_id));

DROP POLICY IF EXISTS "Company admins update company profile" ON public.crm_company_profiles;
CREATE POLICY "Company admins update company profile"
  ON public.crm_company_profiles FOR UPDATE TO authenticated
  USING (public.is_crm_company_admin(company_id))
  WITH CHECK (public.is_crm_company_admin(company_id));

DROP TRIGGER IF EXISTS crm_company_profiles_updated_at ON public.crm_company_profiles;
CREATE TRIGGER crm_company_profiles_updated_at
  BEFORE UPDATE ON public.crm_company_profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Onboarding checklist steps. A row means "this first-run step is done".
-- The checklist itself (titles, order, links) lives in src/lib/subscription.ts.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.crm_company_onboarding_steps (
  company_id uuid NOT NULL
    REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  step_key text NOT NULL CHECK (
    step_key IN ('company_details', 'logo_branding', 'pricing', 'first_measurement')
  ),
  completed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, step_key)
);

ALTER TABLE public.crm_company_onboarding_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_company_onboarding_steps FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.crm_company_onboarding_steps FROM PUBLIC, anon;
GRANT SELECT, INSERT, DELETE ON public.crm_company_onboarding_steps TO authenticated;
GRANT ALL ON public.crm_company_onboarding_steps TO service_role;

DROP POLICY IF EXISTS "Company members read onboarding steps" ON public.crm_company_onboarding_steps;
CREATE POLICY "Company members read onboarding steps"
  ON public.crm_company_onboarding_steps FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

DROP POLICY IF EXISTS "Company admins complete onboarding steps" ON public.crm_company_onboarding_steps;
CREATE POLICY "Company admins complete onboarding steps"
  ON public.crm_company_onboarding_steps FOR INSERT TO authenticated
  WITH CHECK (public.is_crm_company_admin(company_id));

DROP POLICY IF EXISTS "Company admins reopen onboarding steps" ON public.crm_company_onboarding_steps;
CREATE POLICY "Company admins reopen onboarding steps"
  ON public.crm_company_onboarding_steps FOR DELETE TO authenticated
  USING (public.is_crm_company_admin(company_id));

-- ---------------------------------------------------------------------------
-- Atomic self-serve signup: company + owner membership + profile + default
-- trial subscription + the legacy owner role the dashboard gate reads.
-- One workspace per account on this path: the company-context resolver is
-- single-company, so a second workspace must not be created here.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_crm_company_with_setup(
  p_name text,
  p_phone text,
  p_service_area text
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  company_uuid uuid;
  normalized_name text := btrim(coalesce(p_name, ''));
  normalized_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  normalized_area text := nullif(btrim(coalesce(p_service_area, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  IF char_length(normalized_name) NOT BETWEEN 2 AND 120 THEN
    RAISE EXCEPTION 'Company name must be between 2 and 120 characters';
  END IF;
  IF normalized_phone IS NOT NULL AND char_length(normalized_phone) > 40 THEN
    RAISE EXCEPTION 'Company phone must be 40 characters or fewer';
  END IF;
  IF normalized_area IS NOT NULL AND char_length(normalized_area) > 160 THEN
    RAISE EXCEPTION 'Service area must be 160 characters or fewer';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.crm_company_memberships WHERE user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'This account already has a company workspace';
  END IF;

  INSERT INTO public.crm_companies(name, created_by)
  VALUES (normalized_name, auth.uid())
  RETURNING id INTO company_uuid;

  INSERT INTO public.crm_company_memberships(company_id, user_id, role)
  VALUES (company_uuid, auth.uid(), 'owner');

  INSERT INTO public.crm_company_profiles(company_id, phone, service_area)
  VALUES (company_uuid, normalized_phone, normalized_area);

  -- Default trial: Pro plan, 30 days, and billing is not live — the trial
  -- ending never starts a charge; it only changes what the billing page says.
  INSERT INTO public.crm_company_subscriptions(
    company_id, plan_id, status, trial_ends_at
  )
  VALUES (company_uuid, 'pro', 'trialing', now() + interval '30 days');

  IF normalized_phone IS NOT NULL AND normalized_area IS NOT NULL THEN
    INSERT INTO public.crm_company_onboarding_steps(company_id, step_key)
    VALUES (company_uuid, 'company_details');
  END IF;

  -- The dashboard gate still reads the legacy role table; a company owner is
  -- the workspace admin there, exactly like the original business owner.
  INSERT INTO public.user_roles(user_id, role)
  VALUES (auth.uid(), 'admin')
  ON CONFLICT (user_id, role) DO NOTHING;

  RETURN company_uuid;
END;
$$;

REVOKE ALL ON FUNCTION public.create_crm_company_with_setup(text, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_crm_company_with_setup(text, text, text)
  TO authenticated, service_role;
