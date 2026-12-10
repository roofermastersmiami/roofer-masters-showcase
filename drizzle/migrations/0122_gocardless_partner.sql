-- GoCardless partner integration (spec: gocardless-partner-integration-spec.md
-- §3.3, Dec 10, 2026): the partner OAuth model joins the token model.
-- Three new tables, mirroring the Stripe Connect precedents:
--
-- 1. crm_company_gocardless_accounts — one row per (company,
--    environment): the GoCardless organisation the company connected
--    through the platform's partner app, HOW it connected ('oauth'
--    through the partner app, or 'token' for a pasted access token),
--    and GoCardless's own creditor verification status
--    (successful / in_review / action_required — GoCardless's words,
--    never the CRM's guess). Rows are written by the connect server
--    functions and the GoCardless webhook only (service role); the
--    company reads its own rows. NO credential lives here — the
--    OAuth access token itself goes to the shared credential store
--    (crm_company_payment_credentials, provider 'gocardless', kind
--    'access_token'), exactly like a pasted token.
--
-- 2. crm_platform_gc_billing — role (a) of the partner model: the
--    PLATFORM's own GoCardless billing link per company — the
--    mandate a CRM customer authorised for its plan, and the
--    subscription created under it once billing activates. Ids only,
--    never amounts or bank details; written server-side only.
--
-- 3. crm_gocardless_webhook_events — the dedupe ledger for the
--    partner app's webhook deliveries (GoCardless retries deliveries;
--    each event id is processed at most once). Service role only —
--    no tenant ever reads it.
--
-- tenant-audit: reviewed — member reads are scoped by
-- is_crm_company_member(company_id); all writes are service-role
-- only (no INSERT/UPDATE/DELETE policy or grant for authenticated),
-- matching crm_company_stripe_accounts (0113).

CREATE TABLE IF NOT EXISTS public.crm_company_gocardless_accounts (
  company_id uuid NOT NULL REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'live')),
  gocardless_organisation_id text UNIQUE,
  connect_method text NOT NULL CHECK (connect_method IN ('oauth', 'token')),
  verification_status text,
  disconnected_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, environment)
);

ALTER TABLE public.crm_company_gocardless_accounts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS crm_company_gocardless_accounts_select_member
  ON public.crm_company_gocardless_accounts;
CREATE POLICY crm_company_gocardless_accounts_select_member
  ON public.crm_company_gocardless_accounts
  FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

GRANT SELECT ON public.crm_company_gocardless_accounts TO authenticated;
GRANT ALL ON public.crm_company_gocardless_accounts TO service_role;

CREATE TABLE IF NOT EXISTS public.crm_platform_gc_billing (
  company_id uuid NOT NULL REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  environment text NOT NULL CHECK (environment IN ('sandbox', 'live')),
  gocardless_customer_id text,
  gocardless_mandate_id text,
  gocardless_subscription_id text,
  mandate_status text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, environment)
);

ALTER TABLE public.crm_platform_gc_billing ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS crm_platform_gc_billing_select_member
  ON public.crm_platform_gc_billing;
CREATE POLICY crm_platform_gc_billing_select_member
  ON public.crm_platform_gc_billing
  FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

GRANT SELECT ON public.crm_platform_gc_billing TO authenticated;
GRANT ALL ON public.crm_platform_gc_billing TO service_role;

CREATE TABLE IF NOT EXISTS public.crm_gocardless_webhook_events (
  event_id text PRIMARY KEY,
  organisation_id text,
  resource_type text,
  action text,
  processed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.crm_gocardless_webhook_events ENABLE ROW LEVEL SECURITY;

GRANT ALL ON public.crm_gocardless_webhook_events TO service_role;
