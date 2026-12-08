-- Stripe Connect (migration 0113): per-company connected accounts.
--
-- Until now the card rail ran only through the platform's Stripe
-- gateway (migrations 0102–0106 kept it that way on purpose). Fredy
-- pulled per-company Stripe Connect forward: each roofing company
-- connects its OWN Stripe account, and that company's invoice card
-- payments run as destination charges to its account, with an
-- optional platform application fee (basis points, platform-level
-- configuration, default 0 — the mechanism ships ready; Fredy sets
-- his rate when he activates Connect on the platform account).
--
-- Account type is Express: Stripe carries onboarding, identity
-- verification, compliance and payouts, which is the fastest path
-- for a roofer to get connected. Onboarding runs through
-- Stripe-hosted account links; status syncs from the account.updated
-- Connect webhook and from an on-demand refresh in settings.
--
-- This table stores the connected-account RECORD: the Stripe account
-- id (an identifier, NOT a secret — charges route to it in the open),
-- the capability flags and the outstanding-requirements snapshot the
-- settings page renders. It is deliberately separate from
-- crm_company_payment_credentials (0102): that table's credential-kind
-- vocabulary is for secrets the app must never read back, and an
-- account id is not one. The discipline is otherwise identical:
-- company-scoped rows, members may read their own company's record
-- (the settings page shows status), and every write goes through
-- service_role from role-checked server functions — the app never
-- writes this table directly, so a client cannot fake a connected
-- state or point charges at somebody else's account.
--
-- One row per company per environment: a sandbox (test-mode) account
-- and a live account are different Stripe accounts and never mix.
--
-- tenant-audit: reviewed — the only policy is scoped by
-- is_crm_company_member(company_id) on the row's own company for
-- SELECT; all writes go through service_role from the server
-- functions after they verify the caller's company and role, the
-- webhook resolves the company FROM the stored account id (never
-- from event metadata a caller could supply), and stripe_account_id
-- is globally unique so one Stripe account can only ever be bound to
-- one company row per environment.

CREATE TABLE IF NOT EXISTS public.crm_company_stripe_accounts (
  company_id uuid NOT NULL
    REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  environment text NOT NULL
    CHECK (environment IN ('sandbox', 'live')),
  stripe_account_id text NOT NULL,
  account_type text NOT NULL DEFAULT 'express'
    CHECK (account_type IN ('express')),
  charges_enabled boolean NOT NULL DEFAULT false,
  payouts_enabled boolean NOT NULL DEFAULT false,
  details_submitted boolean NOT NULL DEFAULT false,
  requirements_due text[] NOT NULL DEFAULT '{}',
  disabled_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, environment),
  UNIQUE (stripe_account_id)
);

ALTER TABLE public.crm_company_stripe_accounts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Company members read stripe connect accounts"
  ON public.crm_company_stripe_accounts;
CREATE POLICY "Company members read stripe connect accounts"
  ON public.crm_company_stripe_accounts
  FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

GRANT SELECT ON public.crm_company_stripe_accounts TO authenticated;
GRANT ALL ON public.crm_company_stripe_accounts TO service_role;
