-- Additive permit pipeline foundation: jurisdiction profiles, stage fields, and immutable audit history.
-- This migration is intentionally forward-only. It does not rewrite historical migration records.
-- Shared jurisdiction rows have company_id NULL; company-owned rows are private to their company.

CREATE TABLE public.permit_jurisdictions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid REFERENCES public.crm_companies(id) ON DELETE CASCADE,
  code text NOT NULL CHECK (char_length(trim(code)) BETWEEN 1 AND 100),
  county text NOT NULL CHECK (county IN ('Miami-Dade', 'Broward', 'Monroe')),
  municipality text NOT NULL CHECK (char_length(trim(municipality)) BETWEEN 1 AND 160),
  portal_name text NOT NULL DEFAULT '' CHECK (char_length(portal_name) <= 200),
  portal_url text CHECK (portal_url IS NULL OR (char_length(portal_url) <= 2048 AND portal_url ~* '^https://')),
  property_appraiser_url text CHECK (property_appraiser_url IS NULL OR (char_length(property_appraiser_url) <= 2048 AND property_appraiser_url ~* '^https://')),
  inspection_url text CHECK (inspection_url IS NULL OR (char_length(inspection_url) <= 2048 AND inspection_url ~* '^https://')),
  noc_threshold_cents bigint NOT NULL DEFAULT 500000 CHECK (noc_threshold_cents >= 0),
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 5000),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT permit_jurisdictions_company_code_shape
    CHECK ((company_id IS NULL AND code = lower(code)) OR company_id IS NOT NULL)
);

CREATE UNIQUE INDEX permit_jurisdictions_shared_code_uidx
  ON public.permit_jurisdictions(code) WHERE company_id IS NULL;
CREATE UNIQUE INDEX permit_jurisdictions_company_code_uidx
  ON public.permit_jurisdictions(company_id, code) WHERE company_id IS NOT NULL;
CREATE INDEX permit_jurisdictions_company_county_idx
  ON public.permit_jurisdictions(company_id, county, municipality);

ALTER TABLE public.permit_jurisdictions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permit_jurisdictions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.permit_jurisdictions FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.permit_jurisdictions TO authenticated;
GRANT ALL ON public.permit_jurisdictions TO service_role;

CREATE POLICY "Authenticated users read shared and company jurisdictions"
  ON public.permit_jurisdictions FOR SELECT TO authenticated
  USING (company_id IS NULL OR public.is_crm_company_member(company_id));
CREATE POLICY "Company admins create private jurisdictions"
  ON public.permit_jurisdictions FOR INSERT TO authenticated
  WITH CHECK (company_id IS NOT NULL AND public.is_crm_company_admin(company_id));
CREATE POLICY "Company admins update private jurisdictions"
  ON public.permit_jurisdictions FOR UPDATE TO authenticated
  USING (company_id IS NOT NULL AND public.is_crm_company_admin(company_id))
  WITH CHECK (company_id IS NOT NULL AND public.is_crm_company_admin(company_id));
CREATE POLICY "Company admins delete private jurisdictions"
  ON public.permit_jurisdictions FOR DELETE TO authenticated
  USING (company_id IS NOT NULL AND public.is_crm_company_admin(company_id));

CREATE TRIGGER permit_jurisdictions_updated_at
  BEFORE UPDATE ON public.permit_jurisdictions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

INSERT INTO public.permit_jurisdictions
  (company_id, code, county, municipality, portal_name, portal_url, property_appraiser_url, inspection_url, noc_threshold_cents, notes)
VALUES
  (NULL, 'miami-dade-unincorporated', 'Miami-Dade', 'Unincorporated Miami-Dade', 'Miami-Dade County Permits',
   'https://www.miamidade.gov/global/economy/building/how-to-apply-for-permit.page',
   'https://www.miamidadepa.gov/', NULL, 500000, 'Confirm the correct district and current checklist before filing.'),
  (NULL, 'city-of-miami', 'Miami-Dade', 'City of Miami', 'City of Miami Roofing Permits',
   'https://www.miami.gov/Permits-Construction/Permit-Catalog/Get-a-Roofing-Permit',
   'https://www.miamidadepa.gov/', NULL, 500000, 'Application and document workflow may continue through iBuild/ePlan.'),
  (NULL, 'broward-county', 'Broward', 'Broward County', 'Broward ePermits',
   'https://www.broward.org/epermits/ParticipatingCities', NULL, NULL, 500000,
   'Confirm whether the property is in an ePermits participating municipality.'),
  (NULL, 'monroe-county', 'Monroe', 'Monroe County', 'Monroe County Online Permitting',
   'https://www.monroecounty-fl.gov/onlinepermitting', NULL, NULL, 500000,
   'Verify the current online application requirements.')
ON CONFLICT DO NOTHING;

ALTER TABLE public.roof_permit_applications
  ADD COLUMN jurisdiction_id uuid REFERENCES public.permit_jurisdictions(id) ON DELETE SET NULL,
  ADD COLUMN pipeline_stage text NOT NULL DEFAULT 'draft',
  ADD COLUMN stage_changed_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN roof_system text,
  ADD COLUMN underlayment text,
  ADD COLUMN attachment_method text,
  ADD COLUMN folio_number text,
  ADD COLUMN legal_description text,
  ADD COLUMN parcel_source text,
  ADD COLUMN parcel_reviewed_at timestamptz,
  ADD COLUMN process_number text,
  ADD COLUMN contract_value_cents bigint,
  ADD COLUMN corrections_note text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'roof_permit_applications_pipeline_stage_check') THEN
    ALTER TABLE public.roof_permit_applications
      ADD CONSTRAINT roof_permit_applications_pipeline_stage_check
      CHECK (pipeline_stage IN (
        'draft','packet_ready','submitted','under_review','corrections_needed',
        'approved','dry_in_inspection','in_progress_inspection','final_inspection','closed'
      ));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'roof_permit_applications_roof_system_check') THEN
    ALTER TABLE public.roof_permit_applications
      ADD CONSTRAINT roof_permit_applications_roof_system_check
      CHECK (roof_system IS NULL OR roof_system IN ('metal','shingle','tile','flat_modbit','tpo'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'roof_permit_applications_contract_value_check') THEN
    ALTER TABLE public.roof_permit_applications
      ADD CONSTRAINT roof_permit_applications_contract_value_check
      CHECK (contract_value_cents IS NULL OR contract_value_cents >= 0);
  END IF;
END $$;

CREATE INDEX roof_permit_applications_company_pipeline_idx
  ON public.roof_permit_applications(company_id, pipeline_stage, updated_at DESC);
CREATE INDEX roof_permit_applications_jurisdiction_idx
  ON public.roof_permit_applications(jurisdiction_id);

CREATE TABLE public.permit_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.crm_companies(id) ON DELETE RESTRICT,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  entity_type text NOT NULL CHECK (char_length(entity_type) BETWEEN 1 AND 100),
  entity_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('INSERT','UPDATE','DELETE')),
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX permit_audit_log_company_created_idx
  ON public.permit_audit_log(company_id, created_at DESC);
CREATE INDEX permit_audit_log_entity_idx
  ON public.permit_audit_log(company_id, entity_type, entity_id, created_at DESC);

ALTER TABLE public.permit_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.permit_audit_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.permit_audit_log TO authenticated;
REVOKE ALL ON public.permit_audit_log FROM service_role;
CREATE POLICY "Company admins read permit audit log"
  ON public.permit_audit_log FOR SELECT TO authenticated
  USING (public.is_crm_company_admin(company_id));

CREATE OR REPLACE FUNCTION public.capture_permit_audit_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  row_data jsonb;
  old_data jsonb;
  new_data jsonb;
  target_company_id uuid;
  target_entity_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    old_data := to_jsonb(OLD);
    row_data := old_data;
  ELSE
    new_data := to_jsonb(NEW);
    row_data := new_data;
  END IF;

  target_company_id := (row_data ->> 'company_id')::uuid;
  target_entity_id := (row_data ->> 'id')::uuid;

  INSERT INTO public.permit_audit_log
    (company_id, actor_id, entity_type, entity_id, action, before_data, after_data)
  VALUES
    (target_company_id, auth.uid(), TG_TABLE_NAME, target_entity_id, TG_OP, old_data, new_data);

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.capture_permit_audit_log() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER roof_permit_applications_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.roof_permit_applications
  FOR EACH ROW EXECUTE FUNCTION public.capture_permit_audit_log();
CREATE TRIGGER roof_permit_inspections_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.roof_permit_inspections
  FOR EACH ROW EXECUTE FUNCTION public.capture_permit_audit_log();
CREATE TRIGGER roof_permit_noc_tracking_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.roof_permit_noc_tracking
  FOR EACH ROW EXECUTE FUNCTION public.capture_permit_audit_log();
CREATE TRIGGER roof_product_approvals_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.roof_product_approvals
  FOR EACH ROW EXECUTE FUNCTION public.capture_permit_audit_log();

COMMENT ON TABLE public.permit_jurisdictions IS
  'Shared official jurisdiction references and optional company-specific overrides. Portal URLs are references only; users must review and submit through the official portal.';
COMMENT ON TABLE public.permit_audit_log IS
  'Append-only audit history for permit application, inspection, NOC, and product-approval changes. Writes are performed by trigger only.';
