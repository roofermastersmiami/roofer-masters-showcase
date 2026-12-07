-- Payment provider layer (migration 0102).
--
-- Why: until now the CRM's online invoice payment was hard-wired to
-- Stripe, card-only, through the platform's connector gateway. Fredy's
-- direction (own-payment-processing plan, Dec 4 2026; build approved
-- Dec 7 2026) is a provider-independent payment layer that OTHER
-- BUSINESSES can be sold: every company connects its OWN provider
-- account, money settles to that company's own bank, and the CRM
-- never holds funds and never sees or stores a raw card or bank
-- number (customers pay only on provider-hosted pages/fields).
--
-- This migration is the settings half of that layer. It stores, per
-- company, WHICH providers the company uses and which rails are
-- switched on — never money, never card/bank data:
--
--   crm_company_payment_settings — one row per company:
--     card_provider  the card rail's provider ('stripe' today; the
--                    check leaves room for a future own-merchant
--                    gateway without a redesign)
--     card_enabled   the card rail is offered on invoice links
--     ach_provider   the bank-payment rail's provider
--                    ('gocardless', or NULL when none is chosen)
--     ach_enabled    the owner switched the bank rail on. The rail
--                    is only actually OFFERED when a matching
--                    credential also exists (see below) — the flag
--                    alone never renders a checkout.
--     tap_to_pay_enabled — the company accepts tap-to-pay on phones
--                    (Stripe Terminal; platform-neutral — iPhone or
--                    Android). A capability flag only: the tap itself
--                    happens in a native app, never in this web app.
--
--   crm_company_payment_credentials — the company's OWN provider
--   credentials (today: a GoCardless access token / webhook secret),
--   stored SERVER-SIDE ONLY. Design note, flagged deliberately:
--   the codebase's existing secret pattern is platform-level Lovable
--   env secrets (SMTP_*, STRIPE_*), which cannot express per-company
--   accounts — each tenant's money must settle to the tenant's own
--   bank under the tenant's own provider account. This table is
--   therefore the per-company credential store, and it is locked
--   down accordingly: RLS on and forced, NO grant of any kind to
--   anon or authenticated, no policy at all for browser roles — only
--   service_role (server functions) can read or write it, and no
--   server function ever returns a secret value to a caller; the
--   app only ever asks "does a credential exist?" (existence is
--   read through has_payment_credential below, which returns a
--   boolean and nothing else).
--
-- Existing companies are backfilled with the honest default that
-- matches today's behavior exactly: Stripe card on, bank rail not
-- chosen and off, tap-to-pay off. Nothing about the live Stripe
-- checkout changes in this migration — no invoice, checkout or
-- payment table is touched.
--
-- tenant-audit: reviewed — settings rows are company-scoped and
-- readable only by members of that company (is_crm_company_member);
-- writes happen only through role-checked server functions using
-- service_role (owner/admin/accounting membership verified in the
-- function before any write). The credentials table has no browser
-- access path at all. has_payment_credential is service_role-only
-- and returns only a boolean.

CREATE TABLE IF NOT EXISTS public.crm_company_payment_settings (
  company_id uuid PRIMARY KEY
    REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  card_provider text NOT NULL DEFAULT 'stripe'
    CHECK (card_provider IN ('stripe')),
  card_enabled boolean NOT NULL DEFAULT true,
  ach_provider text
    CHECK (ach_provider IS NULL OR ach_provider IN ('gocardless')),
  ach_enabled boolean NOT NULL DEFAULT false,
  tap_to_pay_enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.crm_company_payment_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_company_payment_settings FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.crm_company_payment_settings FROM PUBLIC, anon;
GRANT SELECT ON public.crm_company_payment_settings TO authenticated;
GRANT ALL ON public.crm_company_payment_settings TO service_role;

DROP POLICY IF EXISTS "Company members read their payment settings"
  ON public.crm_company_payment_settings;
CREATE POLICY "Company members read their payment settings"
  ON public.crm_company_payment_settings FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

DROP TRIGGER IF EXISTS crm_company_payment_settings_updated_at
  ON public.crm_company_payment_settings;
CREATE TRIGGER crm_company_payment_settings_updated_at
  BEFORE UPDATE ON public.crm_company_payment_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Every company that already exists gets the default that matches
-- today's live behavior: Stripe card on, no bank rail, no tap-to-pay.
INSERT INTO public.crm_company_payment_settings (company_id)
SELECT id FROM public.crm_companies
ON CONFLICT (company_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.crm_company_payment_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL
    REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('stripe', 'gocardless')),
  credential_kind text NOT NULL
    CHECK (credential_kind IN ('access_token', 'webhook_secret')),
  environment text NOT NULL DEFAULT 'live'
    CHECK (environment IN ('sandbox', 'live')),
  secret_value text NOT NULL CHECK (char_length(secret_value) BETWEEN 1 AND 4096),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, provider, credential_kind, environment)
);

ALTER TABLE public.crm_company_payment_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_company_payment_credentials FORCE ROW LEVEL SECURITY;

-- No browser role gets anything on this table — not even SELECT.
-- Only the trusted server (service_role) reads or writes credentials.
REVOKE ALL ON public.crm_company_payment_credentials FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.crm_company_payment_credentials TO service_role;

DROP TRIGGER IF EXISTS crm_company_payment_credentials_updated_at
  ON public.crm_company_payment_credentials;
CREATE TRIGGER crm_company_payment_credentials_updated_at
  BEFORE UPDATE ON public.crm_company_payment_credentials
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Existence check used by the payment layer: answers "has this
-- company connected provider X for environment Y?" and nothing more.
-- service_role-only, like settle_invoice_checkout — the caller is a
-- trusted server function that has already established which company
-- it is acting for.
CREATE OR REPLACE FUNCTION public.has_payment_credential(
  p_company_id uuid, p_provider text, p_environment text
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.crm_company_payment_credentials
    WHERE company_id = p_company_id
      AND provider = p_provider
      AND environment = p_environment
  );
$$;

REVOKE ALL ON FUNCTION public.has_payment_credential(uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.has_payment_credential(uuid, text, text)
  TO service_role;

COMMENT ON TABLE public.crm_company_payment_settings IS
  'Per-company payment provider choices and rail switches (migration 0102). Members read their own company''s row; writes only via role-checked server functions. Holds no money and no card/bank data.';
COMMENT ON TABLE public.crm_company_payment_credentials IS
  'Per-company payment provider credentials, SERVER-SIDE ONLY (migration 0102). No anon/authenticated grant or policy exists; service_role only, and no server function returns a secret value.';
COMMENT ON FUNCTION public.has_payment_credential(uuid, text, text) IS
  'Boolean existence check for a company''s provider credential; service_role only; never returns the secret itself.';
