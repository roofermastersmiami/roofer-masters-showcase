-- Permitting completion: jurisdiction records, application detail fields,
-- the ten-stage status pipeline, append-only audit history, and company
-- permit identity settings.
-- tenant-audit: reviewed — jurisdiction reference rows are shared
-- (company_id NULL) or company-owned; writes through the API are limited
-- to a caller's own company rows by RLS (company admins) and by the
-- membership-derived company predicate in permitting.functions.ts. The
-- audit log is trigger-written for the four permit tables, readable only
-- by company admins of the owning company, and structurally append-only
-- (an update/delete guard trigger plus revoked write grants). No
-- historical migration is rewritten; every change below is additive
-- except the application_status CHECK, which is widened to the extended
-- pipeline on a table the constraints already govern.

-- ---------------------------------------------------------------------------
-- 1. Jurisdiction records: shared reference data + company overrides.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.permit_jurisdictions (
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
  CONSTRAINT permit_jurisdictions_shared_code_shape
    CHECK (company_id IS NOT NULL OR code = lower(code))
);

CREATE UNIQUE INDEX IF NOT EXISTS permit_jurisdictions_shared_code_idx
  ON public.permit_jurisdictions (code) WHERE company_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS permit_jurisdictions_company_code_idx
  ON public.permit_jurisdictions (company_id, code) WHERE company_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS permit_jurisdictions_company_county_idx
  ON public.permit_jurisdictions (company_id, county, municipality);

ALTER TABLE public.permit_jurisdictions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permit_jurisdictions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.permit_jurisdictions FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.permit_jurisdictions TO authenticated;
GRANT ALL ON public.permit_jurisdictions TO service_role;

DROP POLICY IF EXISTS "Members read shared and own jurisdictions" ON public.permit_jurisdictions;
CREATE POLICY "Members read shared and own jurisdictions"
  ON public.permit_jurisdictions FOR SELECT TO authenticated
  USING (company_id IS NULL OR public.is_crm_company_member(company_id));
DROP POLICY IF EXISTS "Admins create company jurisdictions" ON public.permit_jurisdictions;
CREATE POLICY "Admins create company jurisdictions"
  ON public.permit_jurisdictions FOR INSERT TO authenticated
  WITH CHECK (company_id IS NOT NULL AND public.is_crm_company_admin(company_id));
DROP POLICY IF EXISTS "Admins update company jurisdictions" ON public.permit_jurisdictions;
CREATE POLICY "Admins update company jurisdictions"
  ON public.permit_jurisdictions FOR UPDATE TO authenticated
  USING (company_id IS NOT NULL AND public.is_crm_company_admin(company_id))
  WITH CHECK (company_id IS NOT NULL AND public.is_crm_company_admin(company_id));
DROP POLICY IF EXISTS "Admins delete company jurisdictions" ON public.permit_jurisdictions;
CREATE POLICY "Admins delete company jurisdictions"
  ON public.permit_jurisdictions FOR DELETE TO authenticated
  USING (company_id IS NOT NULL AND public.is_crm_company_admin(company_id));

DROP TRIGGER IF EXISTS permit_jurisdictions_updated_at ON public.permit_jurisdictions;
CREATE TRIGGER permit_jurisdictions_updated_at
  BEFORE UPDATE ON public.permit_jurisdictions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

COMMENT ON TABLE public.permit_jurisdictions IS
  'Permitting authority records. company_id NULL rows are shared reference data seeded from official sources; company rows are that company''s overrides/additions. Portal and inspection URLs are stored only when verified on the authority''s official site; NULL means not verified, never a guess.';

-- Shared seeds. Codes match the researched checklist profiles in
-- src/lib/permit-jurisdiction-checklists.ts. URLs are the authorities'
-- official pages already researched for those profiles; where no online
-- portal page was verified, portal_url stays NULL and the notes say so.
-- NOC screening threshold: $5,000 everywhere in Florida — a Notice of
-- Commencement is recorded under Fla. Stat. 713.13 (exempt at or below
-- $2,500 per 713.02(5)) and the building department must hold a copy
-- before the first inspection when the direct contract exceeds $5,000
-- (Fla. Stat. 713.135(1)(e)).
INSERT INTO public.permit_jurisdictions (company_id, code, county, municipality, portal_name, portal_url, property_appraiser_url, inspection_url, noc_threshold_cents, notes)
VALUES
  (NULL, 'miami-dade-unincorporated', 'Miami-Dade', 'Unincorporated Miami-Dade', 'Miami-Dade County — how to apply for a permit', 'https://www.miamidade.gov/global/economy/building/how-to-apply-for-permit.page', 'https://www.miamidadepa.gov/', NULL, 500000, 'County permitting for unincorporated properties (folios beginning with 30 use this process). Do not use for properties inside a municipality.'),
  (NULL, 'miami-city-residential-roofing', 'Miami-Dade', 'City of Miami', 'City of Miami — Get a Roofing Permit (iBuild)', 'https://www.miami.gov/Permits-Construction/Permit-Catalog/Get-a-Roofing-Permit', 'https://www.miamidadepa.gov/', NULL, 500000, 'Residential reroof applications run through the City of Miami iBuild / ePlan workflow.'),
  (NULL, 'miami-gardens-residential-roofing', 'Miami-Dade', 'City of Miami Gardens', '', NULL, 'https://www.miamidadepa.gov/', NULL, 500000, 'Online portal not verified; use the City of Miami Gardens building department pages linked in the CRM checklist profile.'),
  (NULL, 'miami-gardens-commercial-roofing', 'Miami-Dade', 'City of Miami Gardens (commercial)', '', NULL, 'https://www.miamidadepa.gov/', NULL, 500000, 'Commercial roofing profile. Online portal not verified.'),
  (NULL, 'broward-county-routing', 'Broward', 'Broward County (unincorporated / contract cities)', 'Broward ePermits', 'https://www.broward.org/epermits/ParticipatingCities', NULL, NULL, 500000, 'Authority routing record: Broward County regulates unincorporated areas and contract cities only. Resolve the municipality first.'),
  (NULL, 'broward-sunrise-residential-reroof', 'Broward', 'City of Sunrise', '', NULL, NULL, NULL, 500000, 'Online portal not verified; the city publishes a residential reroof checklist (see CRM checklist profile).'),
  (NULL, 'broward-pembroke-pines-residential-reroof', 'Broward', 'City of Pembroke Pines', '', NULL, NULL, NULL, 500000, 'Online portal not verified; the city publishes its re-roof permit checklist and forms (see CRM checklist profile).'),
  (NULL, 'broward-coral-springs-residential-reroof', 'Broward', 'City of Coral Springs', '', NULL, NULL, NULL, 500000, 'Online portal not verified; applications use the Broward County Uniform Building Permit Application plus the city roofing packet.'),
  (NULL, 'broward-hollywood-roofing', 'Broward', 'City of Hollywood', '', NULL, NULL, NULL, 500000, 'Online portal not verified; the city publishes a roofing permit checklist / application packet (see CRM checklist profile).'),
  (NULL, 'broward-pompano-beach-roofing', 'Broward', 'City of Pompano Beach', 'City of Pompano Beach — apply for a new permit', 'https://www.pompanobeachfl.gov/government/building-inspections/apply-for-a-new-permit', NULL, NULL, 500000, ''),
  (NULL, 'broward-margate-roofing', 'Broward', 'City of Margate', '', NULL, NULL, NULL, 500000, 'Online portal not verified.'),
  (NULL, 'broward-davie-roofing', 'Broward', 'Town of Davie', '', NULL, NULL, NULL, 500000, 'Online portal not verified; the town publishes a roofing checklist and package (see CRM checklist profile).'),
  (NULL, 'broward-weston-roofing', 'Broward', 'City of Weston', '', NULL, NULL, NULL, 500000, 'Online portal not verified.'),
  (NULL, 'broward-miramar-residential-roofing', 'Broward', 'City of Miramar', '', NULL, NULL, NULL, 500000, 'Online portal not verified; the city publishes a residential roofing package (FBC 2023).'),
  (NULL, 'broward-fort-lauderdale-roofing', 'Broward', 'City of Fort Lauderdale', 'LauderBuild — City of Fort Lauderdale', 'https://www.fortlauderdale.gov/Government/Departments/Development-Services/LauderBuild', NULL, NULL, 500000, 'LauderBuild is the city''s permitting portal.'),
  (NULL, 'broward-hallandale-roofing', 'Broward', 'City of Hallandale Beach', 'City of Hallandale Beach — Online Services', 'https://www.cohb.org/1316/Online-Services', NULL, NULL, 500000, ''),
  (NULL, 'monroe-county-unincorporated-roofing', 'Monroe', 'Unincorporated Monroe County', 'Monroe County Online Permitting', 'https://www.monroecounty-fl.gov/onlinepermitting', NULL, NULL, 500000, 'Online permit application; no paper application required for online filing. Not an HVHZ county.')
ON CONFLICT DO NOTHING;

-- Additional municipalities researched 2026-12-04 against official
-- city/county pages only. A portal URL is seeded only where it was
-- resolved from, or printed on, an official page/document; systems known
-- by name but whose entry URL could not be verified carry the name with
-- a NULL URL and an explanatory note — never a guessed address.
INSERT INTO public.permit_jurisdictions (company_id, code, county, municipality, portal_name, portal_url, property_appraiser_url, inspection_url, noc_threshold_cents, notes)
VALUES
  (NULL, 'miami-homestead-roofing', 'Miami-Dade', 'City of Homestead', 'Tyler EPL (EPL-B.U.I.L.D)', NULL, 'https://www.miamidadepa.gov/', NULL, 500000, 'The city documents its Tyler EPL platform (EPL-B.U.I.L.D) on homesteadfl.gov, but the portal host URL was not exposed on the official pages checked 2026-12-04; add the verified URL when confirmed. Inspections move into EPL in the city''s Phase 2.'),
  (NULL, 'miami-cutler-bay-roofing', 'Miami-Dade', 'Town of Cutler Bay', '', NULL, 'https://www.miamidadepa.gov/', NULL, 500000, 'Permitting is provided by the Town''s contractor, CAP Government, Inc. (per the Town Building Division page). No online application portal; the Town''s legacy web services cover permit history and inspection requests only.'),
  (NULL, 'miami-palmetto-bay-roofing', 'Miami-Dade', 'Village of Palmetto Bay', 'CivicPlus Citizen Portal', NULL, 'https://www.miamidadepa.gov/', NULL, 500000, 'Contractors register through the Village''s CivicPlus Citizen Portal (per the Village contractor guide); the portal entry URL was not resolvable from the official Building Permits page checked 2026-12-04.'),
  (NULL, 'miami-pinecrest-roofing', 'Miami-Dade', 'Village of Pinecrest', 'eTRAKiT', 'https://pine-trk.aspgov.com/eTRAKiT/', 'https://www.miamidadepa.gov/', NULL, 500000, 'Portal URL printed on the Village''s official Apply for a Permit page.'),
  (NULL, 'miami-coral-gables-roofing', 'Miami-Dade', 'City of Coral Gables', 'Tyler Citizen Self Service (CSS)', 'https://coralgablesfl-energovpub.tylerhost.net/Apps/SelfService#/home', 'https://www.miamidadepa.gov/', 'https://cggisw.coralgables.com/cginspectionstracker/', 500000, 'Portal and inspection tracker links resolved from the City''s official Development Services FAQ.'),
  (NULL, 'miami-hialeah-roofing', 'Miami-Dade', 'City of Hialeah', 'Tyler Citizen Self Service (CSS)', 'https://hialeahfl-energovpub.tylerhost.net/apps/selfservice#/home', 'https://www.miamidadepa.gov/', NULL, 500000, 'Portal link resolved from an official City of Hialeah page referencing the Tyler CSS portal.'),
  (NULL, 'miami-doral-roofing', 'Miami-Dade', 'City of Doral', 'Tyler Citizen Self Service (CSS)', NULL, 'https://www.miamidadepa.gov/', NULL, 500000, 'City documents name the Tyler CSS portal, but two host spellings appear across City-derived documents; confirm the exact host from the City Building page before relying on a URL.'),
  (NULL, 'miami-beach-roofing', 'Miami-Dade', 'City of Miami Beach', 'Tyler Civic Access', 'https://energovcss.miamibeachfl.gov/energovprod/selfservice#/home', 'https://www.miamidadepa.gov/', NULL, 500000, 'Portal link resolved from the City''s official Building Permits page (also aliased as mbselfservice.com in city documents).'),
  (NULL, 'miami-sweetwater-roofing', 'Miami-Dade', 'City of Sweetwater', '', NULL, 'https://www.miamidadepa.gov/', NULL, 500000, 'No online application portal found; applications are submitted by email to the Building & Zoning Department per the city''s electronic-submittal instructions.'),
  (NULL, 'miami-florida-city-roofing', 'Miami-Dade', 'City of Florida City', '', NULL, 'https://www.miamidadepa.gov/', NULL, 500000, 'Secondary sources report mandatory eTRAKiT filing from Jan 1, 2026, but no official city page confirming the portal was found 2026-12-04; treat the portal as unverified.'),
  (NULL, 'miami-aventura-roofing', 'Miami-Dade', 'City of Aventura', 'e-Permits / eTRAKiT', NULL, 'https://www.miamidadepa.gov/', NULL, 500000, 'The City''s official Customer Service page names e-Permits (applications) and eTRAKiT (status, payments, inspection scheduling), but its links did not resolve to URLs in the check on 2026-12-04.'),
  (NULL, 'miami-lakes-roofing', 'Miami-Dade', 'Town of Miami Lakes', 'eTRAKiT Web Portal', 'https://trakit.miamilakes-fl.gov/etrakit/', 'https://www.miamidadepa.gov/', NULL, 500000, 'Portal links resolved from the Town''s official Building page; inspection requests run through the same portal.'),
  (NULL, 'monroe-key-west-roofing', 'Monroe', 'City of Key West', 'eTRAKiT', 'https://etrakit.cityofkeywest-fl.gov/eTRAKiT/', 'https://mcpafl.org/', NULL, 500000, 'Portal URL printed in the City''s official contractor instructions. Not an HVHZ county.'),
  (NULL, 'monroe-marathon-roofing', 'Monroe', 'City of Marathon', 'Viewpoint (OpenGov)', 'https://marathonfl.viewpointcloud.com', 'https://mcpafl.org/', NULL, 500000, 'Portal URL printed on the City''s official Building page. Not an HVHZ county.'),
  (NULL, 'monroe-islamorada-roofing', 'Monroe', 'Village of Islamorada', 'CityView Portal', 'https://cvportal.us/CityViewPortal', 'https://mcpafl.org/', NULL, 500000, 'Portal link resolved from the Village''s official Building Services page; applications and inspection requests are electronic-only. Not an HVHZ county.'),
  (NULL, 'monroe-key-colony-beach-roofing', 'Monroe', 'City of Key Colony Beach', '', NULL, 'https://mcpafl.org/', NULL, 500000, 'The City runs its own building department (official permit application forms), but no official page naming its online portal was found 2026-12-04; portal unverified. Not an HVHZ county.'),
  (NULL, 'monroe-layton-roofing', 'Monroe', 'City of Layton', '', NULL, 'https://mcpafl.org/', NULL, 500000, 'No official building-department page or portal was found 2026-12-04; secondary sources suggest building-code work is contracted out — unverified. Not an HVHZ county.')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Application detail fields (previously encoded in free-text notes or
--    not stored at all) + jurisdiction link.
-- ---------------------------------------------------------------------------
ALTER TABLE public.roof_permit_applications
  ADD COLUMN IF NOT EXISTS jurisdiction_id uuid REFERENCES public.permit_jurisdictions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS roof_system text
    CHECK (roof_system IS NULL OR roof_system IN ('metal','tile','shingle','tpo','flat','other')),
  ADD COLUMN IF NOT EXISTS underlayment text CHECK (underlayment IS NULL OR char_length(underlayment) <= 300),
  ADD COLUMN IF NOT EXISTS attachment_method text CHECK (attachment_method IS NULL OR char_length(attachment_method) <= 300),
  ADD COLUMN IF NOT EXISTS folio_number text CHECK (folio_number IS NULL OR char_length(folio_number) <= 80),
  ADD COLUMN IF NOT EXISTS legal_description text CHECK (legal_description IS NULL OR char_length(legal_description) <= 4000),
  ADD COLUMN IF NOT EXISTS parcel_source text CHECK (parcel_source IS NULL OR char_length(parcel_source) <= 200),
  ADD COLUMN IF NOT EXISTS parcel_reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS process_number text CHECK (process_number IS NULL OR char_length(process_number) <= 120),
  ADD COLUMN IF NOT EXISTS contract_value_cents bigint CHECK (contract_value_cents IS NULL OR contract_value_cents >= 0),
  ADD COLUMN IF NOT EXISTS owner_name text CHECK (owner_name IS NULL OR char_length(owner_name) <= 160),
  ADD COLUMN IF NOT EXISTS owner_email text CHECK (owner_email IS NULL OR char_length(owner_email) <= 254),
  ADD COLUMN IF NOT EXISTS owner_phone text CHECK (owner_phone IS NULL OR char_length(owner_phone) <= 40),
  ADD COLUMN IF NOT EXISTS owner_mailing_address text CHECK (owner_mailing_address IS NULL OR char_length(owner_mailing_address) <= 400),
  ADD COLUMN IF NOT EXISTS corrections_note text CHECK (corrections_note IS NULL OR char_length(corrections_note) <= 4000);

CREATE INDEX IF NOT EXISTS roof_permit_applications_jurisdiction_idx
  ON public.roof_permit_applications (jurisdiction_id);

-- ---------------------------------------------------------------------------
-- 3. Ten-stage status pipeline. The stored values for Packet Ready and
--    Approved remain ready_to_submit / issued; the new stages slot into
--    the existing lifecycle. The evidence CHECKs widen with the pipeline.
-- ---------------------------------------------------------------------------
ALTER TABLE public.roof_permit_applications
  DROP CONSTRAINT IF EXISTS roof_permit_applications_application_status_check;
ALTER TABLE public.roof_permit_applications
  ADD CONSTRAINT roof_permit_applications_application_status_check
  CHECK (application_status IN (
    'draft','ready_to_submit','submitted','under_review','corrections_needed',
    'issued','dry_in_inspection','in_progress_inspection','final_inspection',
    'closed','rejected','expired','cancelled'
  ));

ALTER TABLE public.roof_permit_applications
  DROP CONSTRAINT IF EXISTS roof_permit_application_issue_requires_number;
ALTER TABLE public.roof_permit_applications
  ADD CONSTRAINT roof_permit_application_issue_requires_number
  CHECK (application_status NOT IN ('issued','dry_in_inspection','in_progress_inspection','final_inspection','closed')
    OR nullif(trim(permit_number), '') IS NOT NULL);

ALTER TABLE public.roof_permit_applications
  DROP CONSTRAINT IF EXISTS roof_permit_application_submission_timestamp;
ALTER TABLE public.roof_permit_applications
  ADD CONSTRAINT roof_permit_application_submission_timestamp
  CHECK (application_status NOT IN ('submitted','under_review','corrections_needed','issued','dry_in_inspection','in_progress_inspection','final_inspection','closed','expired')
    OR submitted_at IS NOT NULL);

ALTER TABLE public.roof_permit_applications
  DROP CONSTRAINT IF EXISTS roof_permit_application_issue_timestamp;
ALTER TABLE public.roof_permit_applications
  ADD CONSTRAINT roof_permit_application_issue_timestamp
  CHECK (application_status NOT IN ('issued','dry_in_inspection','in_progress_inspection','final_inspection','closed','expired')
    OR issued_at IS NOT NULL);

-- ---------------------------------------------------------------------------
-- 4. Company permit identity settings: the company block of every permit
--    document (legal name, address, phone, email) next to the qualifier.
-- ---------------------------------------------------------------------------
ALTER TABLE public.crm_company_permit_settings
  ADD COLUMN IF NOT EXISTS company_legal_name text,
  ADD COLUMN IF NOT EXISTS company_address_line text,
  ADD COLUMN IF NOT EXISTS company_city text,
  ADD COLUMN IF NOT EXISTS company_state text,
  ADD COLUMN IF NOT EXISTS company_zip text,
  ADD COLUMN IF NOT EXISTS company_phone text,
  ADD COLUMN IF NOT EXISTS company_email text;

-- ---------------------------------------------------------------------------
-- 5. Inspection idempotency backstop: at most one live (non-cancelled)
--    record per inspection type on an application. The milestone
--    automation also checks first; this index makes duplicates impossible
--    under races or repeated status changes.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS roof_permit_inspections_application_type_live_idx
  ON public.roof_permit_inspections (application_id, inspection_type)
  WHERE scheduling_status <> 'cancelled';

-- ---------------------------------------------------------------------------
-- 6. Append-only permit audit history.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.permit_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.crm_companies(id) ON DELETE RESTRICT,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  entity_type text NOT NULL CHECK (char_length(trim(entity_type)) BETWEEN 1 AND 100),
  entity_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN (
    'INSERT','UPDATE','DELETE','packet_generated','portal_handoff','document_uploaded'
  )),
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS permit_audit_log_company_created_idx
  ON public.permit_audit_log (company_id, created_at DESC);
CREATE INDEX IF NOT EXISTS permit_audit_log_entity_idx
  ON public.permit_audit_log (company_id, entity_type, entity_id, created_at DESC);

ALTER TABLE public.permit_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permit_audit_log FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.permit_audit_log FROM PUBLIC, anon, authenticated;
-- service_role keeps INSERT only: the audit triggers (SECURITY DEFINER)
-- and the two deliberate application event writes (packet generation,
-- portal handoff, document upload) run through it. No role gets UPDATE
-- or DELETE, and the guard trigger below rejects them structurally.
GRANT SELECT ON public.permit_audit_log TO authenticated;
GRANT INSERT ON public.permit_audit_log TO service_role;

DROP POLICY IF EXISTS "Company admins read permit audit history" ON public.permit_audit_log;
CREATE POLICY "Company admins read permit audit history"
  ON public.permit_audit_log FOR SELECT TO authenticated
  USING (public.is_crm_company_admin(company_id));

CREATE OR REPLACE FUNCTION public.reject_permit_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'permit_audit_log is append-only';
END;
$$;
REVOKE ALL ON FUNCTION public.reject_permit_audit_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS permit_audit_log_append_only ON public.permit_audit_log;
CREATE TRIGGER permit_audit_log_append_only
  BEFORE UPDATE OR DELETE ON public.permit_audit_log
  FOR EACH ROW EXECUTE FUNCTION public.reject_permit_audit_mutation();

CREATE OR REPLACE FUNCTION public.capture_permit_audit_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  old_data jsonb := NULL;
  new_data jsonb := NULL;
  row_company uuid;
  row_id uuid;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    old_data := to_jsonb(OLD);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    new_data := to_jsonb(NEW);
  END IF;
  row_company := COALESCE((new_data ->> 'company_id')::uuid, (old_data ->> 'company_id')::uuid);
  -- crm_company_permit_settings is keyed by company_id and has no id
  -- column; its company id doubles as the entity id.
  row_id := COALESCE((new_data ->> 'id')::uuid, (old_data ->> 'id')::uuid, row_company);
  IF row_company IS NULL OR row_id IS NULL THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  INSERT INTO public.permit_audit_log (company_id, actor_id, entity_type, entity_id, action, before_data, after_data)
  VALUES (row_company, auth.uid(), TG_TABLE_NAME, row_id, TG_OP, old_data, new_data);
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE ALL ON FUNCTION public.capture_permit_audit_log() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS roof_permit_applications_audit ON public.roof_permit_applications;
CREATE TRIGGER roof_permit_applications_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.roof_permit_applications
  FOR EACH ROW EXECUTE FUNCTION public.capture_permit_audit_log();
DROP TRIGGER IF EXISTS roof_permit_inspections_audit ON public.roof_permit_inspections;
CREATE TRIGGER roof_permit_inspections_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.roof_permit_inspections
  FOR EACH ROW EXECUTE FUNCTION public.capture_permit_audit_log();
DROP TRIGGER IF EXISTS roof_permit_noc_tracking_audit ON public.roof_permit_noc_tracking;
CREATE TRIGGER roof_permit_noc_tracking_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.roof_permit_noc_tracking
  FOR EACH ROW EXECUTE FUNCTION public.capture_permit_audit_log();
DROP TRIGGER IF EXISTS roof_product_approvals_audit ON public.roof_product_approvals;
CREATE TRIGGER roof_product_approvals_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.roof_product_approvals
  FOR EACH ROW EXECUTE FUNCTION public.capture_permit_audit_log();
DROP TRIGGER IF EXISTS crm_company_permit_settings_audit ON public.crm_company_permit_settings;
CREATE TRIGGER crm_company_permit_settings_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.crm_company_permit_settings
  FOR EACH ROW EXECUTE FUNCTION public.capture_permit_audit_log();

COMMENT ON TABLE public.permit_audit_log IS
  'Append-only audit history for permit records. INSERT/UPDATE/DELETE rows are written by the capture trigger (UPDATE rows carry the full before image); packet_generated / portal_handoff / document_uploaded rows are written deliberately by server functions for client-side actions. Users cannot modify or delete entries.';
