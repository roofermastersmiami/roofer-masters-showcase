-- Read-only live verification for the Roofer Masters production Permitting schema.
-- Run from a privileged inspection session with permission to SET ROLE authenticated:
--   psql "$READ_ONLY_DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/production-permitting-live-verification.sql
-- The role/JWT probes are transaction-local and are rolled back. No persistent writes occur.

\set ON_ERROR_STOP on
BEGIN READ ONLY;

\echo '=== Connection and migration history ==='
SELECT current_database() AS database_name,
       current_user AS inspection_role,
       current_setting('server_version') AS postgres_version,
       current_timestamp AS observed_at;
SELECT count(*) AS production_drizzle_migration_rows,
       max(created_at) AS latest_recorded_migration
FROM drizzle.__drizzle_migrations;

\echo '=== Company foundation shape ==='
SELECT table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema='public'
  AND table_name IN ('crm_companies','crm_company_memberships','crm_company_branding')
ORDER BY table_name, ordinal_position;
SELECT EXISTS (
  SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
  WHERE n.nspname='public' AND t.typname='crm_company_role'
) AS crm_company_role_enum_exists;

\echo '=== Company and record ownership ==='
SELECT (SELECT count(*) FROM public.crm_companies) AS companies,
       (SELECT count(*) FROM public.crm_company_memberships) AS memberships,
       (SELECT count(*) FROM public.crm_company_memberships WHERE role='owner') AS owner_memberships;
SELECT expected.table_name,
       EXISTS (
         SELECT 1 FROM information_schema.columns c
         WHERE c.table_schema='public'
           AND c.table_name=expected.table_name
           AND c.column_name='company_id'
           AND c.is_nullable='NO'
       ) AS nonnull_company_id
FROM (VALUES
 ('leads'),('crm_customers'),('crm_properties'),('roof_jobs'),('roof_report_orders'),
 ('client_portal_links'),('crm_activity'),('crm_expenses'),('crm_invoices'),('crm_tasks'),
 ('invoice_checkouts'),('invoice_payments'),('invoice_project_links'),('job_change_orders'),
 ('lead_messages'),('proposal_shares'),('proposals'),('roof_estimates'),
 ('crm_company_permit_settings'),('roof_permit_applications'),('roof_permit_inspections'),
 ('roof_permit_noc_tracking'),('roof_product_approvals'),('crm_notifications')
) AS expected(table_name)
ORDER BY expected.table_name;

\echo '=== Permitting relations, RLS, and constraints ==='
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS force_rls
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public'
  AND c.relname IN ('crm_company_permit_settings','roof_permit_applications',
    'roof_permit_inspections','roof_permit_noc_tracking','roof_product_approvals','crm_notifications')
ORDER BY c.relname;
SELECT conrelid::regclass AS table_name, conname,
       pg_get_constraintdef(oid) AS definition, convalidated
FROM pg_constraint
WHERE conrelid IN (
 'public.roof_permit_applications'::regclass,
 'public.roof_permit_inspections'::regclass,
 'public.roof_permit_noc_tracking'::regclass,
 'public.roof_product_approvals'::regclass,
 'public.crm_notifications'::regclass
)
ORDER BY conrelid::regclass::text, conname;

\echo '=== Company relationship integrity ==='
SELECT
 (SELECT count(*) FROM public.leads l JOIN public.crm_customers c ON c.id=l.customer_id
   WHERE l.company_id IS DISTINCT FROM c.company_id) AS lead_customer_company_mismatches,
 (SELECT count(*) FROM public.crm_properties p JOIN public.crm_customers c ON c.id=p.customer_id
   WHERE p.company_id IS DISTINCT FROM c.company_id) AS property_customer_company_mismatches,
 (SELECT count(*) FROM public.roof_permit_applications a JOIN public.roof_jobs j ON j.id=a.roof_job_id
   WHERE a.company_id IS DISTINCT FROM j.company_id) AS permit_job_company_mismatches,
 (SELECT count(*) FROM public.roof_permit_inspections i JOIN public.roof_permit_applications a ON a.id=i.application_id
   WHERE i.company_id IS DISTINCT FROM a.company_id) AS inspection_application_company_mismatches,
 (SELECT count(*) FROM public.roof_permit_noc_tracking x JOIN public.roof_permit_applications a ON a.id=x.permit_application_id
   WHERE x.company_id IS DISTINCT FROM a.company_id) AS noc_application_company_mismatches,
 (SELECT count(*) FROM public.roof_product_approvals x JOIN public.roof_permit_applications a ON a.id=x.permit_application_id
   WHERE x.company_id IS DISTINCT FROM a.company_id) AS product_application_company_mismatches;

\echo '=== Tenant policies and legacy global-role check ==='
SELECT tablename, policyname, cmd, roles, qual, with_check
FROM pg_policies
WHERE schemaname='public'
  AND tablename IN ('leads','crm_customers','crm_properties','roof_jobs','roof_report_orders',
    'client_portal_links','crm_activity','crm_expenses','crm_invoices','crm_tasks',
    'invoice_checkouts','invoice_payments','invoice_project_links','job_change_orders',
    'lead_messages','proposal_shares','proposals','roof_estimates',
    'roof_permit_applications','roof_permit_inspections','roof_permit_noc_tracking','roof_product_approvals')
ORDER BY tablename, policyname;
SELECT count(*) AS legacy_global_role_policy_count
FROM pg_policies
WHERE schemaname='public'
  AND tablename IN ('leads','crm_customers','crm_properties','roof_jobs','roof_report_orders',
    'client_portal_links','crm_activity','crm_expenses','crm_invoices','crm_tasks',
    'invoice_checkouts','invoice_payments','invoice_project_links','job_change_orders',
    'lead_messages','proposal_shares','proposals','roof_estimates')
  AND (coalesce(qual,'') ILIKE '%user_roles%' OR coalesce(qual,'') ILIKE '%has_any_role%'
    OR coalesce(with_check,'') ILIKE '%user_roles%' OR coalesce(with_check,'') ILIKE '%has_any_role%');

\echo '=== RPC security inventory ==='
SELECT p.oid::regprocedure AS signature, p.prosecdef AS security_definer,
       p.proconfig AS function_settings,
       has_function_privilege('anon',p.oid,'EXECUTE') AS anon_execute,
       has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_execute,
       has_function_privilege('service_role',p.oid,'EXECUTE') AS service_role_execute,
       (position('crm_company_memberships' IN pg_get_functiondef(p.oid))>0
        OR position('is_crm_company_member' IN pg_get_functiondef(p.oid))>0
        OR position('is_crm_company_admin' IN pg_get_functiondef(p.oid))>0) AS references_company_membership
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public'
  AND p.proname IN ('create_roof_report_request','save_crm_customer','delete_crm_customer',
    'save_report_drawing','capture_instant_roof_lead','sync_lead_customer',
    'log_crm_lead_activity','set_invoice_status','record_invoice_payment',
    'reserve_invoice_checkout','settle_invoice_checkout')
ORDER BY p.proname, pg_get_function_identity_arguments(p.oid);

\echo '=== Relevant triggers ==='
SELECT c.relname AS table_name, t.tgname AS trigger_name,
       p.proname AS trigger_function, t.tgenabled AS enabled_state
FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid
WHERE NOT t.tgisinternal AND n.nspname='public'
  AND (c.relname LIKE '%permit%' OR c.relname IN ('leads','roof_drawings','crm_properties'))
ORDER BY c.relname,t.tgname;

\echo '=== Storage buckets and permit policies ==='
SELECT id, public, file_size_limit, allowed_mime_types
FROM storage.buckets ORDER BY id;
SELECT policyname, cmd, roles, qual, with_check
FROM pg_policies
WHERE schemaname='storage' AND tablename='objects'
  AND (coalesce(qual,'') ILIKE '%permit-documents%'
    OR coalesce(with_check,'') ILIKE '%permit-documents%')
ORDER BY policyname;
SELECT relrowsecurity AS storage_objects_rls,
       relforcerowsecurity AS storage_objects_force_rls
FROM pg_class WHERE oid='storage.objects'::regclass;

ROLLBACK;

\echo '=== Authenticated nonmember RLS probe ==='
BEGIN READ ONLY;
SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000000',true);
SET LOCAL ROLE authenticated;
SELECT (SELECT count(*) FROM public.leads) AS visible_leads,
       (SELECT count(*) FROM public.crm_customers) AS visible_customers,
       (SELECT count(*) FROM public.roof_permit_applications) AS visible_permit_applications,
       (SELECT count(*) FROM public.crm_company_permit_settings) AS visible_permit_settings,
       (SELECT count(*) FROM storage.objects WHERE bucket_id='permit-documents') AS visible_permit_objects;
ROLLBACK;

\echo '=== Existing owner RLS probe ==='
BEGIN READ ONLY;
SELECT set_config('request.jwt.claim.sub',
  (SELECT user_id::text FROM public.crm_company_memberships ORDER BY created_at LIMIT 1),true);
SET LOCAL ROLE authenticated;
SELECT EXISTS (SELECT 1 FROM public.crm_company_memberships
  WHERE user_id=auth.uid() AND role='owner') AS owner_membership_verified,
       (SELECT count(*) FROM public.crm_companies) AS visible_companies,
       (SELECT count(*) FROM public.leads) AS visible_leads,
       (SELECT count(*) FROM public.crm_customers) AS visible_customers,
       (SELECT count(*) FROM public.roof_jobs) AS visible_jobs,
       (SELECT count(*) FROM public.roof_report_orders) AS visible_reports,
       (SELECT count(*) FROM public.roof_permit_applications) AS visible_permit_applications;
ROLLBACK;

\echo '=== READ-ONLY LIVE VERIFICATION COMPLETE ==='
