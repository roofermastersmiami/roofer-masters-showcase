import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postgres from "postgres";

const databaseUrl = process.env.LOVABLE_DB_MIGRATION_URL;
if (!databaseUrl) {
  throw new Error("Set LOVABLE_DB_MIGRATION_URL to the intended production database.");
}
if (process.env.CONFIRM_PRODUCTION_BASELINE !== "YES") {
  throw new Error(
    "Refusing production baseline. Set CONFIRM_PRODUCTION_BASELINE=YES after reviewing the live audit.",
  );
}

const journalPath = resolve("drizzle/migrations/meta/_journal.json");
const journal = JSON.parse(readFileSync(journalPath, "utf8"));
const baselineEntry = journal.entries.find((entry) => entry.tag === "0068_permit_notifications");
if (!baselineEntry || baselineEntry.idx !== 68 || journal.entries.length < 69) {
  throw new Error("The reviewed 0068 production baseline is missing from the migration journal.");
}
const migrationPath = resolve("drizzle/migrations", `${baselineEntry.tag}.sql`);
const migrationHash = createHash("sha256").update(readFileSync(migrationPath)).digest("hex");
const migrationTimestamp = Number(baselineEntry.when);

const companyOwnedTables = [
  "leads",
  "crm_customers",
  "crm_properties",
  "roof_jobs",
  "roof_report_orders",
  "client_portal_links",
  "crm_activity",
  "crm_expenses",
  "crm_invoices",
  "crm_tasks",
  "invoice_checkouts",
  "invoice_payments",
  "invoice_project_links",
  "job_change_orders",
  "lead_messages",
  "proposal_shares",
  "proposals",
  "roof_estimates",
  "crm_company_permit_settings",
  "roof_permit_applications",
  "roof_permit_inspections",
  "roof_permit_noc_tracking",
  "roof_product_approvals",
  "crm_notifications",
];
const coreRlsTables = [
  "leads",
  "crm_customers",
  "crm_properties",
  "roof_jobs",
  "roof_report_orders",
  "client_portal_links",
  "crm_activity",
  "crm_expenses",
  "crm_invoices",
  "crm_tasks",
  "invoice_checkouts",
  "invoice_payments",
  "invoice_project_links",
  "job_change_orders",
  "lead_messages",
  "proposal_shares",
  "proposals",
  "roof_estimates",
  "crm_companies",
  "crm_company_memberships",
  "crm_company_branding",
];
const permitRlsTables = [
  "crm_company_permit_settings",
  "roof_permit_applications",
  "roof_permit_inspections",
  "roof_permit_noc_tracking",
  "roof_product_approvals",
  "crm_notifications",
];

const db = postgres(databaseUrl, { max: 1, prepare: false });

try {
  await db.begin(async (tx) => {
    const [ledger] = await tx`
      SELECT count(*)::int AS count, max(created_at)::text AS latest
      FROM drizzle.__drizzle_migrations
    `;
    if (Number(ledger?.count) !== 30 || String(ledger?.latest) !== "1795232120000") {
      throw new Error(
        `Unexpected original Drizzle ledger (count=${ledger?.count}, latest=${ledger?.latest}). Re-audit before baselining.`,
      );
    }

    const [foundation] = await tx`
      SELECT
        (SELECT count(*) FROM public.crm_companies) = 1 AS one_company,
        (SELECT count(DISTINCT company_id) FROM public.crm_company_memberships) = 1 AS one_membership_company,
        EXISTS (SELECT 1 FROM public.crm_company_memberships WHERE role = 'owner') AS has_owner_membership,
        (SELECT data_type = 'text' FROM information_schema.columns
          WHERE table_schema='public' AND table_name='crm_company_memberships' AND column_name='role') AS text_role,
        EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='crm_companies' AND column_name='slug') AS company_slug,
        EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='crm_company_branding' AND column_name='company_id') AS company_keyed_branding,
        EXISTS (SELECT 1 FROM pg_constraint
          WHERE conrelid='public.crm_company_branding'::regclass AND contype='p'
            AND pg_get_constraintdef(oid)='PRIMARY KEY (company_id)') AS company_branding_primary_key,
        EXISTS (SELECT 1 FROM pg_constraint
          WHERE conrelid='public.crm_company_memberships'::regclass
            AND conname='crm_company_memberships_role_check') AS membership_role_check,
        NOT EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='crm_company_branding' AND column_name='owner_user_id') AS no_legacy_branding_owner_column,
        NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
          WHERE n.nspname='public' AND t.typname='crm_company_role') AS no_legacy_role_enum
    `;
    if (!foundation || Object.values(foundation).some((value) => value !== true)) {
      throw new Error(
        "Live company foundation no longer matches the reviewed company-keyed/text-role baseline.",
      );
    }

    const owned = await tx.unsafe(`
      SELECT count(DISTINCT table_name)::int AS count
      FROM information_schema.columns
      WHERE table_schema='public'
        AND table_name = ANY(ARRAY[${companyOwnedTables.map((name) => `'${name}'`).join(",")} ]::text[])
        AND column_name='company_id' AND is_nullable='NO'
    `);
    if (Number(owned[0]?.count) !== companyOwnedTables.length) {
      throw new Error(
        `Expected non-null company_id on ${companyOwnedTables.length} tables; found ${owned[0]?.count}.`,
      );
    }

    const coreRls = await tx.unsafe(`
      SELECT count(*)::int AS count
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public'
        AND c.relname = ANY(ARRAY[${coreRlsTables.map((name) => `'${name}'`).join(",")} ]::text[])
        AND c.relrowsecurity
    `);
    if (Number(coreRls[0]?.count) !== coreRlsTables.length) {
      throw new Error("One or more core company-owned tables do not have RLS enabled.");
    }

    const permitRls = await tx.unsafe(`
      SELECT count(*)::int AS count
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public'
        AND c.relname = ANY(ARRAY[${permitRlsTables.map((name) => `'${name}'`).join(",")} ]::text[])
        AND c.relrowsecurity AND c.relforcerowsecurity
    `);
    if (Number(permitRls[0]?.count) !== permitRlsTables.length) {
      throw new Error("One or more Permitting/notification tables are missing FORCE RLS.");
    }

    const [policyAudit] = await tx`
      SELECT count(*)::int AS legacy_count
      FROM pg_policies
      WHERE schemaname='public'
        AND tablename = ANY(ARRAY[
          'leads','crm_customers','crm_properties','roof_jobs','roof_report_orders',
          'client_portal_links','crm_activity','crm_expenses','crm_invoices','crm_tasks',
          'invoice_checkouts','invoice_payments','invoice_project_links','job_change_orders',
          'lead_messages','proposal_shares','proposals','roof_estimates',
          'appointments','receptionist_logs','pdf_sign_templates'
        ]::text[])
        AND (
          coalesce(qual,'') ILIKE '%user_roles%'
          OR coalesce(qual,'') ILIKE '%has_any_role%'
          OR coalesce(with_check,'') ILIKE '%user_roles%'
          OR coalesce(with_check,'') ILIKE '%has_any_role%'
        )
    `;
    if (Number(policyAudit?.legacy_count) !== 0) {
      throw new Error("Legacy global-role policies remain on company-owned operational tables.");
    }

    const [permitPolicyAudit] = await tx`
      SELECT
        count(*) = 23 AS exact_policy_count,
        count(*) FILTER (
          WHERE tablename IN ('crm_company_permit_settings','roof_permit_applications',
            'roof_permit_inspections','roof_permit_noc_tracking','roof_product_approvals')
            AND cmd='SELECT' AND coalesce(qual,'') ILIKE '%is_crm_company_member%'
            AND roles = ARRAY['authenticated']::name[]
        ) = 5 AS member_reads,
        count(*) FILTER (
          WHERE tablename='crm_notifications' AND cmd='SELECT'
            AND coalesce(qual,'') ILIKE '%is_crm_company_admin%'
            AND roles = ARRAY['authenticated']::name[]
        ) = 1 AS admin_notification_read,
        count(*) FILTER (
          WHERE cmd='INSERT' AND coalesce(with_check,'') ILIKE '%is_crm_company_admin%'
            AND roles = ARRAY['authenticated']::name[]
        ) = 6 AS admin_inserts,
        count(*) FILTER (
          WHERE cmd='UPDATE' AND coalesce(qual,'') ILIKE '%is_crm_company_admin%'
            AND coalesce(with_check,'') ILIKE '%is_crm_company_admin%'
            AND roles = ARRAY['authenticated']::name[]
        ) = 6 AS admin_updates,
        count(*) FILTER (
          WHERE cmd='DELETE' AND coalesce(qual,'') ILIKE '%is_crm_company_admin%'
            AND roles = ARRAY['authenticated']::name[]
        ) = 5 AS admin_deletes
      FROM pg_policies
      WHERE schemaname='public'
        AND tablename = ANY(ARRAY[
          'crm_company_permit_settings','roof_permit_applications','roof_permit_inspections',
          'roof_permit_noc_tracking','roof_product_approvals','crm_notifications'
        ]::text[])
    `;
    if (!permitPolicyAudit || Object.values(permitPolicyAudit).some((value) => value !== true)) {
      throw new Error(
        "Permitting RLS policies do not match the reviewed member-read/admin-write matrix.",
      );
    }

    const [storage] = await tx`
      SELECT
        EXISTS (SELECT 1 FROM storage.buckets
          WHERE id='permit-documents' AND public=false
            AND file_size_limit=26214400
            AND allowed_mime_types @> ARRAY['application/pdf','image/jpeg','image/png']::text[]
            AND cardinality(allowed_mime_types)=3) AS permit_bucket_ok,
        (SELECT count(*) FROM pg_policies
          WHERE schemaname='storage' AND tablename='objects'
            AND (coalesce(qual,'') ILIKE '%permit-documents%'
              OR coalesce(with_check,'') ILIKE '%permit-documents%')) = 4 AS permit_bucket_policy_count_ok,
        (SELECT count(*) FROM pg_policies
          WHERE schemaname='storage' AND tablename='objects'
            AND policyname IN (
              'Company members read permit documents',
              'Company admins upload permit documents',
              'Company admins update permit documents',
              'Company admins delete permit documents'
            )) = 4
          AND (SELECT count(*) FROM pg_policies
            WHERE schemaname='storage' AND tablename='objects'
              AND policyname='Company members read permit documents'
              AND coalesce(qual,'') ILIKE '%is_crm_company_member%') = 1
          AND (SELECT count(*) FROM pg_policies
            WHERE schemaname='storage' AND tablename='objects'
              AND policyname='Company admins upload permit documents'
              AND coalesce(with_check,'') ILIKE '%is_crm_company_admin%') = 1
          AND (SELECT count(*) FROM pg_policies
            WHERE schemaname='storage' AND tablename='objects'
              AND policyname='Company admins update permit documents'
              AND coalesce(qual,'') ILIKE '%can_manage_permit_document%'
              AND coalesce(with_check,'') ILIKE '%can_manage_permit_document%') = 1
          AND (SELECT count(*) FROM pg_policies
            WHERE schemaname='storage' AND tablename='objects'
              AND policyname='Company admins delete permit documents'
              AND coalesce(qual,'') ILIKE '%can_manage_permit_document%') = 1 AS permit_policies_ok,
        (SELECT relrowsecurity FROM pg_class WHERE oid='storage.objects'::regclass) AS storage_rls,
        NOT EXISTS (SELECT 1 FROM storage.buckets WHERE public=true) AS all_buckets_private,
        (SELECT p.prosecdef AND p.proconfig IS NOT NULL
          AND array_to_string(p.proconfig, ',') ILIKE '%search_path%'
          AND has_function_privilege('authenticated',p.oid,'EXECUTE')
          AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
          FROM pg_proc p WHERE p.oid='public.can_manage_permit_document(text)'::regprocedure) AS secure_document_helper
    `;
    if (
      !storage ||
      storage.permit_bucket_ok !== true ||
      storage.permit_bucket_policy_count_ok !== true ||
      storage.permit_policies_ok !== true ||
      storage.storage_rls !== true ||
      storage.all_buckets_private !== true ||
      storage.secure_document_helper !== true
    ) {
      throw new Error(
        "Private permit-documents bucket or Storage RLS policies do not match the reviewed baseline.",
      );
    }

    const [constraints] = await tx`
      SELECT
        EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.roof_report_orders'::regclass
          AND conname='roof_report_orders_id_company_id_key' AND contype='u') AS report_company_key,
        EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.roof_permit_applications'::regclass
          AND conname='roof_permit_applications_job_company_fkey') AS permit_job_fk,
        EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.roof_permit_inspections'::regclass
          AND conname='roof_permit_inspections_application_company_fkey') AS inspection_company_fk,
        EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.roof_permit_noc_tracking'::regclass
          AND conname='roof_permit_noc_application_company_fkey') AS noc_company_fk,
        EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.roof_product_approvals'::regclass
          AND conname='roof_product_approvals_application_company_fkey') AS approval_company_fk
    `;
    if (!constraints || Object.values(constraints).some((value) => value !== true)) {
      throw new Error("One or more required company-scoped composite constraints are missing.");
    }

    const [rpcs] = await tx`
      SELECT
        (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE n.nspname='public' AND p.proname='create_roof_report_request') = 3 AS three_report_overloads,
        (SELECT bool_and(NOT has_function_privilege('anon',p.oid,'EXECUTE')
          AND has_function_privilege('authenticated',p.oid,'EXECUTE'))
          FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE n.nspname='public' AND p.proname='create_roof_report_request') AS report_rpc_grants,
        has_function_privilege('authenticated','public.save_crm_customer(jsonb)'::regprocedure,'EXECUTE')
          AND NOT has_function_privilege('anon','public.save_crm_customer(jsonb)'::regprocedure,'EXECUTE') AS customer_save_grants,
        has_function_privilege('authenticated','public.delete_crm_customer(uuid)'::regprocedure,'EXECUTE')
          AND NOT has_function_privilege('anon','public.delete_crm_customer(uuid)'::regprocedure,'EXECUTE') AS customer_delete_grants,
        has_function_privilege('authenticated','public.save_report_drawing(jsonb,uuid,jsonb)'::regprocedure,'EXECUTE')
          AND NOT has_function_privilege('anon','public.save_report_drawing(jsonb,uuid,jsonb)'::regprocedure,'EXECUTE') AS drawing_save_grants,
        has_function_privilege('service_role','public.capture_instant_roof_lead(jsonb,jsonb,text,bigint)'::regprocedure,'EXECUTE')
          AND NOT has_function_privilege('anon','public.capture_instant_roof_lead(jsonb,jsonb,text,bigint)'::regprocedure,'EXECUTE')
          AND NOT has_function_privilege('authenticated','public.capture_instant_roof_lead(jsonb,jsonb,text,bigint)'::regprocedure,'EXECUTE') AS intake_service_only
    `;
    if (!rpcs || Object.values(rpcs).some((value) => value !== true)) {
      throw new Error(
        "Required company-scoped RPC signatures or grants do not match the reviewed baseline.",
      );
    }

    const [triggers] = await tx`
      SELECT
        (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal
          AND tgname='crm_sync_lead_customer' AND tgenabled='O') = 1 AS lead_sync_trigger,
        (SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal
          AND tgname='crm_lead_activity' AND tgenabled='O') = 1 AS lead_activity_trigger
    `;
    if (!triggers || Object.values(triggers).some((value) => value !== true)) {
      throw new Error("Required company-aware lead triggers are missing or disabled.");
    }

    const [integrity] = await tx`
      SELECT
        (SELECT count(*) FROM public.leads l JOIN public.crm_customers c ON c.id=l.customer_id
          WHERE l.company_id IS DISTINCT FROM c.company_id)
        + (SELECT count(*) FROM public.crm_properties p JOIN public.crm_customers c ON c.id=p.customer_id
          WHERE p.company_id IS DISTINCT FROM c.company_id)
        + (SELECT count(*) FROM public.roof_permit_applications a JOIN public.roof_jobs j ON j.id=a.roof_job_id
          WHERE a.company_id IS DISTINCT FROM j.company_id)
        + (SELECT count(*) FROM public.roof_permit_inspections i JOIN public.roof_permit_applications a ON a.id=i.application_id
          WHERE i.company_id IS DISTINCT FROM a.company_id)
        + (SELECT count(*) FROM public.roof_permit_noc_tracking x JOIN public.roof_permit_applications a ON a.id=x.permit_application_id
          WHERE x.company_id IS DISTINCT FROM a.company_id)
        + (SELECT count(*) FROM public.roof_product_approvals x JOIN public.roof_permit_applications a ON a.id=x.permit_application_id
          WHERE x.company_id IS DISTINCT FROM a.company_id) AS mismatches
    `;
    if (Number(integrity?.mismatches) !== 0) {
      throw new Error(
        `Company relationship integrity check found ${integrity?.mismatches} mismatches.`,
      );
    }

    await tx.unsafe(`
      CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations_production (
        id serial PRIMARY KEY,
        hash text NOT NULL,
        created_at bigint
      )
    `);
    await tx.unsafe(`
      REVOKE ALL ON TABLE drizzle.__drizzle_migrations_production FROM PUBLIC, anon, authenticated, service_role
    `);
    await tx.unsafe(`
      REVOKE ALL ON SEQUENCE drizzle.__drizzle_migrations_production_id_seq FROM PUBLIC, anon, authenticated, service_role
    `);

    const baselineRows = await tx`
      SELECT hash, created_at::text AS created_at
      FROM drizzle.__drizzle_migrations_production
      WHERE created_at = ${migrationTimestamp}
      ORDER BY id
    `;
    const [tableState] = await tx`
      SELECT count(*)::int AS row_count
      FROM drizzle.__drizzle_migrations_production
    `;
    if (baselineRows.length === 0 && Number(tableState?.row_count) === 0) {
      await tx`
        INSERT INTO drizzle.__drizzle_migrations_production (hash, created_at)
        VALUES (${migrationHash}, ${migrationTimestamp})
      `;
    } else if (baselineRows.length !== 1 || baselineRows[0].hash !== migrationHash) {
      throw new Error(
        "The production migration baseline table is missing or has an unexpected 0068 checkpoint; refusing to overwrite it.",
      );
    }
  });

  console.log("Production migration baseline established or already verified.");
  console.log("The original drizzle.__drizzle_migrations table was not modified.");
  console.log(`Baseline checkpoint: ${baselineEntry.tag} (${migrationTimestamp}).`);
} finally {
  await db.end({ timeout: 5 });
}
