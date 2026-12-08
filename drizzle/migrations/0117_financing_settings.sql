-- Company Financing Settings (migration 0117): the financing display
-- slot (Options program WS7). One row per company holding the lender
-- name and terms text THE COMPANY wrote for its own lender — shown
-- verbatim on that company's proposals, and only there.
--
-- tenant-audit: reviewed — the row is company configuration, not
-- customer data. Members of the company may read their own company's
-- row (is_crm_company_member); every write goes through role-checked
-- server functions using service_role (owner/admin/accounting
-- membership verified in the function before any write). No anon
-- access. There is no lender integration and no credential anywhere
-- in this table: two display strings, nothing else.
--
-- The slot is inert until configured: no row, a NULL lender, or NULL
-- terms all mean proposals render exactly as before. Clearing the
-- settings stores NULLs (never empty strings) so "configured" is a
-- simple both-fields-present test everywhere downstream.

CREATE TABLE IF NOT EXISTS public.crm_company_financing_settings (
  company_id uuid PRIMARY KEY
    REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  lender_name text
    CHECK (lender_name IS NULL OR char_length(btrim(lender_name)) BETWEEN 1 AND 120),
  terms_text text
    CHECK (terms_text IS NULL OR char_length(btrim(terms_text)) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.crm_company_financing_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_company_financing_settings FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.crm_company_financing_settings FROM PUBLIC, anon;
GRANT SELECT ON public.crm_company_financing_settings TO authenticated;
GRANT ALL ON public.crm_company_financing_settings TO service_role;

DROP POLICY IF EXISTS "Company members read their financing settings"
  ON public.crm_company_financing_settings;
CREATE POLICY "Company members read their financing settings"
  ON public.crm_company_financing_settings FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));

DROP TRIGGER IF EXISTS crm_company_financing_settings_updated_at
  ON public.crm_company_financing_settings;
CREATE TRIGGER crm_company_financing_settings_updated_at
  BEFORE UPDATE ON public.crm_company_financing_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

COMMENT ON TABLE public.crm_company_financing_settings IS
  'Per-company financing display settings (migration 0117): the lender name and terms text the company itself wrote, shown verbatim on its proposals when both are set. Display copy only — no lender integration, no credentials.';
