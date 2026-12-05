-- Permit documents package: sign → notarize → record tracking for the two
-- signable permit papers (Notice of Commencement + HVHZ roof deck nailing
-- affidavit).
-- tenant-audit: reviewed — the affidavit tracking table is company-scoped
-- exactly like roof_permit_noc_tracking (composite FK to the application,
-- forced RLS, member-read / admin-write policies, service_role full access
-- for the membership-checked server functions). The new NOC columns only
-- record human-confirmed signing/notarization dates; "recorded" still
-- requires the pre-existing clerk evidence guard (county + instrument
-- number + recording date). Nothing here marks a document signed,
-- notarized, or recorded automatically. All changes are additive.

-- ---------------------------------------------------------------------------
-- 1. NOC paper lifecycle dates (recording evidence columns already exist).
-- ---------------------------------------------------------------------------
ALTER TABLE public.roof_permit_noc_tracking
  ADD COLUMN IF NOT EXISTS signed_on date;
ALTER TABLE public.roof_permit_noc_tracking
  ADD COLUMN IF NOT EXISTS notarized_on date;

COMMENT ON COLUMN public.roof_permit_noc_tracking.signed_on IS
  'Date the owner signed the Notice of Commencement, as confirmed by staff. Never set automatically.';
COMMENT ON COLUMN public.roof_permit_noc_tracking.notarized_on IS
  'Date the Notice of Commencement was notarized, as confirmed by staff. Never set automatically.';

-- ---------------------------------------------------------------------------
-- 2. Roof deck nailing affidavit tracking (one row per application).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.roof_permit_affidavit_tracking (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.crm_companies(id) ON DELETE RESTRICT,
  permit_application_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'not_prepared'
    CHECK (status IN ('not_prepared','prepared','signed','notarized','filed')),
  signed_on date,
  notarized_on date,
  filed_on date,
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 4000),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT roof_permit_affidavit_application_company_key UNIQUE (permit_application_id, company_id),
  CONSTRAINT roof_permit_affidavit_application_company_fkey
    FOREIGN KEY (permit_application_id, company_id)
    REFERENCES public.roof_permit_applications(id, company_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS roof_permit_affidavit_company_status_idx
  ON public.roof_permit_affidavit_tracking(company_id, status);

ALTER TABLE public.roof_permit_affidavit_tracking ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roof_permit_affidavit_tracking FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.roof_permit_affidavit_tracking FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.roof_permit_affidavit_tracking TO authenticated;
GRANT ALL ON public.roof_permit_affidavit_tracking TO service_role;

DROP POLICY IF EXISTS "Company members read affidavit tracking" ON public.roof_permit_affidavit_tracking;
CREATE POLICY "Company members read affidavit tracking"
  ON public.roof_permit_affidavit_tracking FOR SELECT TO authenticated
  USING (public.is_crm_company_member(company_id));
DROP POLICY IF EXISTS "Company admins create affidavit tracking" ON public.roof_permit_affidavit_tracking;
CREATE POLICY "Company admins create affidavit tracking"
  ON public.roof_permit_affidavit_tracking FOR INSERT TO authenticated
  WITH CHECK (public.is_crm_company_admin(company_id));
DROP POLICY IF EXISTS "Company admins update affidavit tracking" ON public.roof_permit_affidavit_tracking;
CREATE POLICY "Company admins update affidavit tracking"
  ON public.roof_permit_affidavit_tracking FOR UPDATE TO authenticated
  USING (public.is_crm_company_admin(company_id))
  WITH CHECK (public.is_crm_company_admin(company_id));
DROP POLICY IF EXISTS "Company admins delete affidavit tracking" ON public.roof_permit_affidavit_tracking;
CREATE POLICY "Company admins delete affidavit tracking"
  ON public.roof_permit_affidavit_tracking FOR DELETE TO authenticated
  USING (public.is_crm_company_admin(company_id));

DROP TRIGGER IF EXISTS roof_permit_affidavit_tracking_updated_at ON public.roof_permit_affidavit_tracking;
CREATE TRIGGER roof_permit_affidavit_tracking_updated_at
  BEFORE UPDATE ON public.roof_permit_affidavit_tracking
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- The append-only permit audit history (migration 0079) captures this
-- table's changes through the same trigger as the other permit tables.
DROP TRIGGER IF EXISTS roof_permit_affidavit_tracking_audit ON public.roof_permit_affidavit_tracking;
CREATE TRIGGER roof_permit_affidavit_tracking_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.roof_permit_affidavit_tracking
  FOR EACH ROW EXECUTE FUNCTION public.capture_permit_audit_log();

COMMENT ON TABLE public.roof_permit_affidavit_tracking IS
  'Company-owned tracking for the HVHZ roof deck nailing affidavit paper: prepared → signed → notarized → filed with the inspector. Every step is staff-confirmed; the CRM never advances it automatically.';
