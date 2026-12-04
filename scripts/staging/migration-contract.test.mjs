import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

const read = path => readFile(new URL(path, import.meta.url), "utf8");

it("staging Drizzle config cannot fall back to production credentials", async () => {
  const config = await read("../../drizzle.staging.config.ts");
  expect(config).toContain("SUPABASE_STAGING_DATABASE_URL");
  expect(config).toContain("never falls back to production");
  expect(config).not.toMatch(/PRODUCTION_DATABASE_URL/);
});

it("staging runner validates target, locks session, and uses isolated migration ledger", async () => {
  const runner = await read("./migrate.mjs");
  expect(runner).toContain("validateStagingTarget()");
  expect(runner).toContain("assertStagingApiKeys()");
  expect(runner).toContain("pg_advisory_lock");
  expect(runner).toContain("__drizzle_migrations_staging");
  expect(runner).toContain("runPrerequisitePhase()");
  expect(runner).toContain("bootstrapStagingCompany");
  expect(runner).not.toContain("migrate-production.mjs");
});

it("customer-delete RPC is authorized from target company and cannot alter memberships", async () => {
  const sql = await read("../../drizzle/migrations/0070_customer_delete_target_company_membership.sql");
  expect(sql).toContain("WHERE user_id = auth.uid()");
  expect(sql).toContain("AND company_id = customer_company_id");
  expect(sql).toContain("actor_role NOT IN ('owner', 'admin', 'office', 'sales')");
  expect(sql).toContain("AND company_id = customer_company_id");
  expect(sql).not.toMatch(/DELETE\s+FROM\s+public\.crm_company_memberships/i);
  expect(sql).not.toMatch(/UPDATE\s+public\.crm_company_memberships/i);
});

it("trigger-only functions are not exposed as API RPCs", async () => {
  const sql = await read("../../drizzle/migrations/0069_revoke_trigger_function_execute.sql");
  expect(sql).toContain("REVOKE ALL PRIVILEGES ON FUNCTION");
  expect(sql).toContain("FROM PUBLIC, anon, authenticated, service_role");
  expect(sql).toContain("has_function_privilege");
  expect(sql).toContain("RAISE EXCEPTION");
});

it("storage helper functions have fixed search paths and explicit anon revokes", async () => {
  for (const path of [
    "../../drizzle/migrations/0061_company_scoped_proposal_storage.sql",
    "../../drizzle/migrations/0062_company_scoped_expense_receipt_storage.sql",
    "../../drizzle/migrations/0067_enforce_core_company_role_matrix.sql",
  ]) {
    const sql = await read(path);
    expect(sql).toContain("SECURITY DEFINER");
    expect(sql).toContain("SET search_path = public, pg_temp");
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION[\s\S]*FROM PUBLIC, anon/);
  }
});

it("secondary operational tenant cutover drops legacy policies before rebuilding them", async () => {
  const sql = await read("../../drizzle/migrations/0065_replace_secondary_operational_rls.sql");
  expect(sql).toContain("DROP POLICY");
  expect(sql).toContain("FROM pg_policy");
  expect(sql).toContain("ALTER TABLE public.proposals ENABLE ROW LEVEL SECURITY");
  expect(sql).toContain("Company sales manage proposals");
  expect(sql).toContain("Company accounting manage expenses");
});

it("permit documents use a private bucket and company/application-bound object paths", async () => {
  const sql = await read("../../drizzle/migrations/0049_company_scoped_permit_document_storage.sql");
  expect(sql).toContain("'permit-documents'");
  expect(sql).toContain("public = false");
  expect(sql).toContain("a.id::text = (storage.foldername(name))[2]");
  expect(sql).toContain("a.company_id::text = (storage.foldername(name))[1]");
  expect(sql).toContain("public.is_crm_company_member(a.company_id)");
  expect(sql).toContain("public.can_manage_permit_document(name)");
});

it("crew job-photo access requires an explicit assignment and cannot delete photos", async () => {
  const sql = await read("../../drizzle/migrations/0067_enforce_core_company_role_matrix.sql");
  expect(sql).toContain("m.role='crew'");
  expect(sql).toContain("auth.uid() = ANY(coalesce(j.assigned_user_ids");
  expect(sql).toContain("FOR DELETE TO authenticated");
  expect(sql).toContain("m.role IN ('owner','admin')");
});

it("expense receipt storage rejects malformed paths and cross-company parent rows", async () => {
  const sql = await read("../../drizzle/migrations/0062_company_scoped_expense_receipt_storage.sql");
  expect(sql).toContain("split_part(object_name,'/',1) <> 'expense'");
  expect(sql).toContain("split_part(object_name,'/',5) <> ''");
  expect(sql).toContain("e.company_id::text=split_part(object_name,'/',2)");
  expect(sql).toContain("e.id::text=split_part(object_name,'/',3)");
  expect(sql).toContain("m.role IN ('owner','admin','accounting')");
  expect(sql).toContain("REVOKE ALL ON FUNCTION public.can_access_company_expense_receipt(text,boolean) FROM PUBLIC, anon");
});

it("core read policies exclude crew and enforce the intended role matrix", async () => {
  const sql = await read("../../drizzle/migrations/0067_enforce_core_company_role_matrix.sql");
  expect(sql).toContain("m.role IN ('office','sales','production_manager','accounting')");
  expect(sql).toContain("m.role IN ('office','accounting')");
  expect(sql).toContain("m.role IN ('owner','admin','office','sales','production_manager')");
  expect(sql).toContain("m.role IN ('owner','admin','office','sales','production_manager')");
  expect(sql).toContain("DROP POLICY IF EXISTS \"Company members read customers\"");
  expect(sql).toContain("DROP POLICY IF EXISTS \"Company members read jobs\"");
});

it("legacy expense object keys are not re-authorized by proposal storage policies", async () => {
  const sql = await read("../../drizzle/migrations/0061_company_scoped_proposal_storage.sql");
  expect(sql).toContain("split_part(name, '/', 1) NOT LIKE 'expense-%'");
  expect(sql).toContain("public.can_access_company_proposal_file(name, false)");
  expect(sql).toContain("public.can_access_company_proposal_file(name, true)");
});

it("permit document storage stays private and binds every object path to its company and application", async () => {
  const sql = await read("../../drizzle/migrations/0049_company_scoped_permit_document_storage.sql");
  expect(sql).toContain("'permit-documents'");
  expect(sql).toContain("public = false");
  expect(sql).toContain("cardinality(storage.foldername(name)) = 2");
  expect(sql).toContain("a.id::text = (storage.foldername(name))[2]");
  expect(sql).toContain("a.company_id::text = (storage.foldername(name))[1]");
  expect(sql).toContain("public.is_crm_company_member(a.company_id)");
  expect(sql).toContain("public.can_manage_permit_document(name)");
  expect(sql).toContain("REVOKE ALL ON FUNCTION public.can_manage_permit_document(text) FROM PUBLIC, anon");
});

it("trigger ACL migration revokes API execution and asserts the resulting privileges", async () => {
  const sql = await read("../../drizzle/migrations/0069_revoke_trigger_function_execute.sql");
  expect(sql).toContain("p.prorettype = 'trigger'::regtype");
  expect(sql).toContain("FROM PUBLIC, anon, authenticated, service_role");
  expect(sql).toContain("has_function_privilege('anon', p.oid, 'EXECUTE')");
  expect(sql).toContain("has_function_privilege('authenticated', p.oid, 'EXECUTE')");
  expect(sql).toContain("has_function_privilege('service_role', p.oid, 'EXECUTE')");
});

it("customer deletion authorizes by target company and never mutates company memberships", async () => {
  const sql = await read("../../drizzle/migrations/0070_customer_delete_target_company_membership.sql");
  expect(sql).toContain("WHERE id = p_customer_id");
  expect(sql).toContain("WHERE user_id = auth.uid()");
  expect(sql).toContain("AND company_id = customer_company_id");
  expect(sql).toContain("FOR UPDATE");
  expect(sql).toContain("AND company_id = customer_company_id");
  expect(sql).not.toMatch(/(?:UPDATE|DELETE)\s+public\.crm_company_memberships/i);
  expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.delete_crm_customer(uuid) TO authenticated");
  expect(sql).toContain("FROM PUBLIC, anon, service_role");
});


it("permit applications and inspections are tenant-bound through composite parent keys", async () => {
  const sql = await read("../../drizzle/migrations/0048_company_permit_applications_and_inspections.sql");
  expect(sql).toContain("FOREIGN KEY (roof_job_id, company_id)");
  expect(sql).toContain("REFERENCES public.roof_jobs(id, company_id)");
  expect(sql).toContain("FOREIGN KEY (application_id, company_id)");
  expect(sql).toContain("REFERENCES public.roof_permit_applications(id, company_id)");
  expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
  expect(sql).toContain("FORCE ROW LEVEL SECURITY");
  expect(sql).toContain("public.is_crm_company_member(company_id)");
  expect(sql).toContain("public.is_crm_company_admin(company_id)");
});

it("product approvals cannot attach to another company's permit application", async () => {
  const sql = await read("../../drizzle/migrations/0050_company_roof_product_approvals.sql");
  expect(sql).toContain("FOREIGN KEY (permit_application_id, company_id)");
  expect(sql).toContain("REFERENCES public.roof_permit_applications(id, company_id)");
  expect(sql).toContain("FORCE ROW LEVEL SECURITY");
  expect(sql).toContain("approval_status <> 'verified' OR (verified_at IS NOT NULL AND verified_by IS NOT NULL)");
  expect(sql).toContain("approval_status <> 'expired' OR expires_on IS NOT NULL");
  expect(sql).toContain("public.is_crm_company_admin(company_id)");
});

it("NOC records require same-company permits and evidence for assessed or recorded states", async () => {
  const sql = await read("../../drizzle/migrations/0051_company_permit_noc_tracking.sql");
  expect(sql).toContain("FOREIGN KEY (permit_application_id, company_id)");
  expect(sql).toContain("REFERENCES public.roof_permit_applications(id, company_id)");
  expect(sql).toContain("FORCE ROW LEVEL SECURITY");
  expect(sql).toContain("nullif(trim(assessment_basis), '') IS NOT NULL AND threshold_source_url IS NOT NULL");
  expect(sql).toContain("contract_value_cents IS NOT NULL AND threshold_amount_cents IS NOT NULL");
  expect(sql).toContain("recording_county");
  expect(sql).toContain("instrument_number");
  expect(sql).toContain("recorded_on IS NOT NULL");
  expect(sql).toContain("public.is_crm_company_admin(company_id)");
});

it("core tenant cutover blocks orphan rows and removes legacy global-role policies", async () => {
  const sql = await read("../../drizzle/migrations/0054_replace_legacy_tenant_rls_and_storage.sql");
  expect(sql).toContain("Tenant policy cutover blocked: operational rows without company_id exist");
  expect(sql).toContain("to_regprocedure('public.is_crm_company_member(uuid)')");
  expect(sql).toContain('DROP POLICY IF EXISTS "Owner can view leads" ON public.leads');
  expect(sql).toContain('DROP POLICY IF EXISTS "Owner customers" ON public.crm_customers');
  expect(sql).toContain('DROP POLICY IF EXISTS "Owner jobs" ON public.roof_jobs');
  expect(sql).toContain('CREATE POLICY "Company members read leads"');
  expect(sql).toContain("name NOT LIKE 'expense-%'");
});

it("company job-photo storage helper validates object paths and scopes assigned crew", async () => {
  const sql = await read("../../drizzle/migrations/0067_enforce_core_company_role_matrix.sql");
  expect(sql).toContain("public.can_access_company_job_photo(");
  expect(sql).toContain("SET search_path = public, pg_temp");
  expect(sql).toContain("split_part(object_name, '/', 3) <> ''");
  expect(sql).toContain("m.user_id=auth.uid()");
  expect(sql).toContain("m.role='crew'");
  expect(sql).toContain("auth.uid() = ANY(coalesce(j.assigned_user_ids, ARRAY[]::uuid[]))");
  expect(sql).toContain("REVOKE ALL ON FUNCTION public.can_access_company_job_photo(text,boolean) FROM PUBLIC, anon");
  expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.can_access_company_job_photo(text,boolean) TO authenticated");
});

it("proposal storage helper denies malformed object paths and limits writes by role", async () => {
  const sql = await read("../../drizzle/migrations/0067_enforce_core_company_role_matrix.sql");
  expect(sql).toContain("public.can_access_company_proposal_file(");
  expect(sql).toContain("split_part(object_name, '/', 1) !~ '^[0-9a-fA-F-]{36}$'");
  expect(sql).toContain("m.user_id = auth.uid()");
  expect(sql).toContain("NOT write_access OR m.role IN ('owner','admin','office','sales')");
  expect(sql).toContain("REVOKE ALL ON FUNCTION public.can_access_company_proposal_file(text,boolean) FROM PUBLIC, anon");
  expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.can_access_company_proposal_file(text,boolean) TO authenticated");
});

it("database migration workflow is manual, staging-confirmed, and environment protected", async () => {
  const workflow = await read("../../.github/workflows/staging-migrations.yml");
  expect(workflow).toContain("workflow_dispatch:");
  expect(workflow).toContain("confirm_staging_only:");
  expect(workflow).toContain("inputs.confirm_staging_only == 'STAGING'");
  expect(workflow).toContain("environment: roofer-masters-staging");
  expect(workflow).toContain("STAGING_ENVIRONMENT_PROTECTION_CONFIRMED");
  expect(workflow).toContain("SUPABASE_STAGING_DATABASE_URL");
  expect(workflow).toContain("SUPABASE_STAGING_SERVICE_ROLE_KEY");
  expect(workflow).toContain("SUPABASE_PRODUCTION_PROJECT_REF");
  expect(workflow).toContain("migrate:");
  expect(workflow).toContain("bun scripts/staging/verify.mjs");
  expect(workflow).toContain("needs: guard-tests");
  expect(workflow).not.toContain("SUPABASE_PRODUCTION_DATABASE_URL");
});

it("staging migration runner creates a project-bound marker before any migration replay", async () => {
  const runner = await read("./migrate.mjs");
  expect(runner).toContain("await sql`select pg_advisory_lock");
  expect(runner).toContain("create schema if not exists staging_guard");
  expect(runner).toContain("project_ref text not null");
  expect(runner).toContain("environment_name text not null check(environment_name='staging')");
  expect(runner).toContain("Staging marker mismatch; refusing to migrate this database.");
  expect(runner).toContain("await runPrerequisitePhase()");
  expect(runner).toContain("await bootstrapStagingCompany");
  expect(runner).toContain('runDrizzle("drizzle.staging.config.ts")');
});

it("staging catalog verifier is read-only and checks applied migrations and permit security", async () => {
  const verifier = await read("./verify.mjs");
  expect(verifier).toContain("validateStagingTarget()");
  expect(verifier).toContain("staging_guard.environment_marker");
  expect(verifier).toContain("drizzle.__drizzle_migrations_staging");
  expect(verifier).toContain("buildExpectedMigrationLedger");
  expect(verifier).toContain("migrationLedgerMatches");
  const ledger = await read("./ledger.mjs");
  expect(ledger).toContain('createHash("sha256")');
  expect(ledger).toContain("actual.length === expected.length");
  expect(verifier).toContain("expectedPolicies.map(([name, command])");
  expect(verifier).toContain("readOnly: true");
  expect(verifier).toContain("relrowsecurity");
  expect(verifier).toContain("relforcerowsecurity");
  expect(verifier).toContain("storage.buckets");
  expect(verifier).toContain("permit-documents");
  expect(verifier).toContain("expectedPolicies");
  expect(verifier).toContain("policy.roles.length !== 1 || policy.roles[0] !== \"authenticated\"");
  expect(verifier).toContain("policy.with_check");
  expect(verifier).toContain("public.can_manage_permit_document(text)");
  expect(verifier).toContain("security_definer");
  expect(verifier).toContain("has_function_privilege");
  expect(verifier).toContain("public.delete_crm_customer(uuid)");
  expect(verifier).toContain("readOnly: true");
  expect(verifier).not.toMatch(/\\b(?:INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\\s+(?:INTO|TABLE|SCHEMA|POLICY|FUNCTION|BUCKET)/i);
});


it("authenticated tenant isolation harness uses two user sessions and performs read-only cross-tenant checks", async () => {
  const harness = await read("./tenant-isolation.mjs");
  expect(harness).toContain("signInWithPassword");
  expect(harness).toContain("distinctAuthenticatedUsers");
  expect(harness).toContain("distinctCompanyIds");
  expect(harness).toContain("must belong to different companies");
  expect(harness).toContain("must use {company_id}/{permit_application_id}/{filename}");
  expect(harness).toContain("SUPABASE_STAGING_ANON_KEY");
  expect(harness).toContain("roof_permit_applications");
  expect(harness).toContain("roof_permit_inspections");
  expect(harness).toContain("roof_product_approvals");
  expect(harness).toContain("roof_permit_noc_tracking");
  expect(harness).toContain(".storage.from(\"permit-documents\").download(path)");
  expect(harness).toContain("mutationTests: \"not performed; this harness is read-only\"");
  expect(harness).not.toContain(".insert(");
  expect(harness).not.toContain(".update(");
  expect(harness).not.toContain(".delete(");
});


it("read-only tenant isolation validates only the staging anon key", async () => {
  const harness = await read("./tenant-isolation.mjs");
  const guard = await read("./guard.mjs");
  expect(harness).toContain("assertStagingAnonKey()");
  expect(harness).not.toContain("assertStagingApiKeys()");
  expect(guard).toContain('assertJwtRole(env,"SUPABASE_STAGING_ANON_KEY","anon")');
  expect(guard).toContain('assertJwtRole(env,"SUPABASE_STAGING_SERVICE_ROLE_KEY","service_role")');
});


it("tenant runtime fixtures verify company ownership as well as cross-tenant visibility", async () => {
  const harness = await read("./tenant-isolation.mjs");
  expect(harness).toContain('select("id,company_id")');
  expect(harness).toContain("fixture is not owned by its declared company ID");
  expect(harness).toContain("fixtureCompanyOwnershipVerified");
});


it("read-only staging catalog verifier checks all permit table RLS policy commands", async () => {
  const verifier = await read("./verify.mjs");
  expect(verifier).toContain("from pg_policies");
  expect(verifier).toContain("expectedPermitPolicies");
  expect(verifier).toContain("Company members read permit applications");
  expect(verifier).toContain("Company admins create permit inspections");
  expect(verifier).toContain("Company admins update roof product approvals");
  expect(verifier).toContain("Company admins delete NOC tracking");
  expect(verifier).toContain("permitTablePoliciesVerified");
});


it("permit table verifier rejects unexpected permissive policies and non-authenticated roles", async () => {
  const verifier = await read("./verify.mjs");
  expect(verifier).toContain("permitPolicies.length !== expectedPermitPolicies.length");
  expect(verifier).toContain("policy.roles.length !== 1 || policy.roles[0] !== \"authenticated\"");
  expect(verifier).toContain("Extra permissive policies can bypass tenant restrictions");
  expect(verifier).toContain("expectedPermitPolicies.length");
});


it("permit Storage verifier rejects extra policies and checks the full helper grant set", async () => {
  const verifier = await read("./verify.mjs");
  expect(verifier).toContain("coalesce(qual, '') ilike '%permit-documents%'");
  expect(verifier).toContain("coalesce(with_check, '') ilike '%permit-documents%'");
  expect(verifier).toContain("storagePolicies.length !== expectedPolicies.length");
  expect(verifier).toContain("policy.roles.length !== 1 || policy.roles[0] !== \"authenticated\"");
  expect(verifier).toContain("service_role_can_execute");
});


it("permit Storage verifier rejects policies without bucket scoping", async () => {
  const verifier = await read("./verify.mjs");
  expect(verifier).toContain("unscopedStoragePolicies");
  expect(verifier).toContain("qual !~* '\\\\mbucket_id\\\\M'");
  expect(verifier).toContain("with_check !~* '\\\\mbucket_id\\\\M'");
  expect(verifier).toContain("Unbucketed Storage policies can bypass bucket-specific tenant restrictions");
});


it("does not report runtime tenant isolation as passed when fixture secrets are absent", async () => {
  const workflow = await read("../../.github/workflows/staging-migrations.yml");
  const docs = await read("../../docs/staging-environment.md");
  expect(workflow).toContain("Two-company runtime isolation checks skipped: staging fixture secrets are not fully configured.");
  expect(workflow).toContain("else");
  expect(workflow).toContain("bun scripts/staging/tenant-isolation.mjs");
  expect(docs).toContain("A successful run is required before declaring runtime tenant isolation verified.");
  expect(docs).toContain("This harness does not replace role-matrix, Storage write-denial, RPC, or trigger runtime tests.");
});

it("permit Storage catalog verifier rejects unbucketed permissive policy expressions", async () => {
  const verifier = await read("./verify.mjs");
  expect(verifier).toContain("unscopedStoragePolicies");
  expect(verifier).toContain("qual !~* '\\\\mbucket_id\\\\M'");
  expect(verifier).toContain("with_check !~* '\\\\mbucket_id\\\\M'");
  expect(verifier).toContain("Unbucketed Storage policies can bypass bucket-specific tenant restrictions");
});
