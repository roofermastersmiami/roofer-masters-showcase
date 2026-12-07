-- Nightly data export (CRM improvement #2, migration 0095).
--
-- Fredy's reason, in his words: "When Lovable paused, your data
-- was safe but unreachable. Add an automatic nightly export of
-- the whole CRM (customers, leads, jobs, reports) to a file you
-- own, so no platform problem can ever lock you out of your own
-- business records. Also the first step toward ever moving the
-- CRM off Lovable if you outgrow it."
--
-- What this migration adds:
--
-- 1. crm_data_exports: one row per export run per company —
--    status, the change-gate watermark the bundle covers, the
--    bundle's storage path, byte size, SHA-256 and per-entity row
--    counts. RLS lets a company's owner/admin READ its own export
--    history; writes are service-role only (the export pipeline).
--
-- 2. crm_export_settings: the shared secret the nightly runner
--    authenticates with, exactly the roof_finisher_settings
--    pattern of 0091 — one row, generated here by
--    gen_random_uuid(), no human ever sets or sees it. RLS is
--    enabled with NO policies, so only service_role (the app
--    server) and postgres (the pg_cron job) can read it.
--
-- 3. The private storage bucket `crm-data-exports`: bundles live
--    at <company_id>/<export_id>.zip. A SELECT policy lets a
--    company's owner/admin read objects under its own prefix
--    (the id is compared as text, the 0054 pattern, so a foreign
--    path can never raise a cast error); uploads and deletes are
--    service-role only.
--
-- 4. crm_data_export_work_pending(): the "is there anything to
--    do?" gate, answered in Postgres before any HTTP call exists
--    — the 0093 finisher lesson. The Dec 6 credit burn came from
--    an unconditional per-minute POST; this job is nightly, and
--    even so the cron command below only POSTs when this function
--    returns true. The function mirrors the export watermark over
--    the directly company-scoped tables (the in-app gate in
--    src/lib/data-export.ts is authoritative per company and also
--    covers the indirectly scoped entities — drawings,
--    appointments, receptionist logs, sign templates — whose
--    parents' timestamps move with them). One deliberate omission:
--    crm_company_branding is not in the SQL gate — in the migration
--    history that table is keyed by owner_user_id, not company_id,
--    so a company_id probe would not even parse on a replayed
--    schema; branding-only edits are rare, ride along with the
--    record activity the gate does watch, and are always covered
--    by the in-app gate and the on-demand download.
--
-- The bundle itself is assembled by the app (src/lib/
-- data-export.server.ts): every company-scoped entity as JSON +
-- CSV, a manifest, a README, and files.json indexing the storage
-- objects the rows reference (blobs are deliberately not embedded;
-- the manifest names every exclusion). Retention keeps the newest
-- 7 ready bundles per company; pruning happens inside the run.
--
-- The pg_cron job is NOT created here (the migration replay runs
-- on a scratch Postgres without pg_cron/pg_net, the same reason
-- 0091/0093 kept scheduling out). After this migration is applied
-- to production, the live-only step is:
--
--   SELECT cron.schedule(
--     'crm-nightly-data-export',
--     '15 7 * * *',
--     $$
--       SELECT net.http_post(
--         url := 'https://roofer-masters-crm.lovable.app/api/data-export',
--         headers := jsonb_build_object('x-export-secret',
--           (SELECT secret::text FROM public.crm_export_settings
--            WHERE id = 'default')),
--         timeout_milliseconds := 120000
--       )
--       WHERE public.crm_data_export_work_pending();
--     $$
--   );
--
-- 07:15 UTC is 02:15/03:15 in Miami — the middle of the night,
-- once a day, and silent on any night nothing changed.
--
-- tenant-audit: reviewed — crm_data_exports rows are readable
-- only by admins of the row's own company (is_crm_company_admin)
-- and written only by service_role; crm_export_settings is
-- readable only by service_role/postgres (RLS, no policies); the
-- bucket policy scopes reads to the caller's own company prefix;
-- crm_data_export_work_pending() takes no input, reads only
-- timestamps and export watermarks, returns a boolean, and is
-- executable only by postgres.

CREATE TABLE IF NOT EXISTS public.crm_data_exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.crm_companies(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL CHECK (status IN ('ready', 'failed')),
  watermark timestamptz,
  storage_path text,
  byte_size bigint,
  sha256 text,
  row_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text
);

CREATE INDEX IF NOT EXISTS crm_data_exports_company_created_idx
  ON public.crm_data_exports (company_id, created_at DESC);

ALTER TABLE public.crm_data_exports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.crm_data_exports FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.crm_data_exports TO authenticated;

DROP POLICY IF EXISTS "Company admins read own export history" ON public.crm_data_exports;
CREATE POLICY "Company admins read own export history" ON public.crm_data_exports
  FOR SELECT TO authenticated
  USING (public.is_crm_company_admin(company_id));

COMMENT ON TABLE public.crm_data_exports IS
  'Nightly data export runs (CRM improvement #2): one row per company per run; ready rows point at the bundle in the crm-data-exports bucket. Written only by the service-role export pipeline; readable by the company''s owner/admin.';
COMMENT ON COLUMN public.crm_data_exports.watermark IS
  'The newest exported-entity timestamp this bundle covers. The change gate: a new bundle is built only when the company''s current watermark moves past the last ready export''s.';

CREATE TABLE IF NOT EXISTS public.crm_export_settings (
  id text PRIMARY KEY,
  secret uuid NOT NULL DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.crm_export_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.crm_export_settings FROM PUBLIC, anon, authenticated;
INSERT INTO public.crm_export_settings (id) VALUES ('default')
ON CONFLICT (id) DO NOTHING;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('crm-data-exports', 'crm-data-exports', false, 104857600, ARRAY['application/zip'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 104857600,
  allowed_mime_types = ARRAY['application/zip'];

DROP POLICY IF EXISTS "Company admins read own data export bundles" ON storage.objects;
CREATE POLICY "Company admins read own data export bundles" ON storage.objects
  FOR SELECT TO authenticated USING (
    bucket_id = 'crm-data-exports'
    AND EXISTS (
      SELECT 1 FROM public.crm_companies c
      WHERE c.id::text = split_part(name, '/', 1)
        AND public.is_crm_company_admin(c.id)
    )
  );

CREATE OR REPLACE FUNCTION public.crm_data_export_work_pending()
RETURNS boolean
LANGUAGE sql STABLE SET search_path = public
AS $$
  WITH activity AS (
    SELECT company_id, max(ts) AS latest
    FROM (
      SELECT id AS company_id, created_at AS ts FROM public.crm_companies
      UNION ALL SELECT company_id, created_at FROM public.crm_company_memberships
      UNION ALL SELECT company_id, updated_at FROM public.crm_company_permit_settings
      UNION ALL SELECT company_id, created_at FROM public.crm_customers
      UNION ALL SELECT company_id, created_at FROM public.crm_properties
      UNION ALL SELECT company_id, updated_at FROM public.leads
      UNION ALL SELECT company_id, created_at FROM public.lead_messages
      UNION ALL SELECT company_id, created_at FROM public.crm_activity
      UNION ALL SELECT company_id, created_at FROM public.crm_notifications
      UNION ALL SELECT company_id, created_at FROM public.crm_tasks
      UNION ALL SELECT company_id, created_at FROM public.roof_jobs
      UNION ALL SELECT company_id, created_at FROM public.job_change_orders
      UNION ALL SELECT company_id, created_at FROM public.roof_estimates
      UNION ALL SELECT company_id, updated_at FROM public.roof_report_orders
      UNION ALL SELECT company_id, updated_at FROM public.proposals
      UNION ALL SELECT company_id, created_at FROM public.proposal_shares
      UNION ALL SELECT company_id, created_at FROM public.client_portal_links
      UNION ALL SELECT company_id, created_at FROM public.crm_invoices
      UNION ALL SELECT company_id, created_at FROM public.invoice_payments
      UNION ALL SELECT company_id, created_at FROM public.invoice_checkouts
      UNION ALL SELECT company_id, created_at FROM public.invoice_project_links
      UNION ALL SELECT company_id, created_at FROM public.crm_expenses
      UNION ALL SELECT company_id, updated_at FROM public.roof_permit_applications
      UNION ALL SELECT company_id, updated_at FROM public.roof_permit_inspections
      UNION ALL SELECT company_id, updated_at FROM public.roof_permit_noc_tracking
      UNION ALL SELECT company_id, updated_at FROM public.roof_product_approvals
      UNION ALL SELECT company_id, updated_at FROM public.pdf_signature_requests
    ) s
    WHERE company_id IS NOT NULL
    GROUP BY company_id
  ),
  last_exports AS (
    SELECT DISTINCT ON (company_id) company_id, watermark
    FROM public.crm_data_exports
    WHERE status = 'ready'
    ORDER BY company_id, created_at DESC
  )
  SELECT EXISTS (
    SELECT 1
    FROM activity a
    LEFT JOIN last_exports l ON l.company_id = a.company_id
    WHERE l.watermark IS NULL OR a.latest > l.watermark
  );
$$;

COMMENT ON FUNCTION public.crm_data_export_work_pending() IS
  'Cheap in-Postgres mirror of the data-export change gate over the directly company-scoped tables. The crm-nightly-data-export pg_cron job only POSTs the app when this returns true, so a night with no changes never invokes the app. The in-app gate (src/lib/data-export.ts exportWatermark/isExportDue) is authoritative per company.';

REVOKE ALL ON FUNCTION public.crm_data_export_work_pending() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.crm_data_export_work_pending() TO postgres;
