import postgres from "postgres";
import { readFile } from "node:fs/promises";
import { validateStagingTarget } from "./guard.mjs";
import { buildExpectedMigrationLedger, migrationLedgerMatches } from "./ledger.mjs";

const { projectRef, databaseUrl } = validateStagingTarget();
const sql = postgres(databaseUrl, { max: 1, prepare: false, connect_timeout: 10 });

const requiredPermitTables = [
  "roof_permit_applications",
  "roof_permit_inspections",
  "roof_product_approvals",
  "roof_permit_noc_tracking",
];

try {
  const marker = await sql`
    select project_ref, environment_name
    from staging_guard.environment_marker
    where singleton = true
  `;
  if (marker.length !== 1 || marker[0].project_ref !== projectRef || marker[0].environment_name !== "staging") {
    throw new Error("Staging marker is missing or does not match the configured project; refusing verification.");
  }

  const journal = JSON.parse(await readFile(new URL("../../drizzle/migrations/meta/_journal.json", import.meta.url), "utf8"));
  const expectedMigrations = await buildExpectedMigrationLedger(
    journal,
    entry => readFile(new URL(`../../drizzle/migrations/${entry.tag}.sql`, import.meta.url), "utf8"),
  );
  const ledger = await sql`
    select hash, created_at::bigint as created_at
    from drizzle.__drizzle_migrations_staging
    order by created_at
  `;
  if (!migrationLedgerMatches(ledger, expectedMigrations)) {
    throw new Error(
      `Staging migration ledger does not exactly match the repository journal: expected ${expectedMigrations.length} ordered migration hashes/timestamps; found ${ledger.length} rows.`,
    );
  }

  const tables = await sql`
    select c.relname as table_name, c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = any(${requiredPermitTables})
  `;
  for (const name of requiredPermitTables) {
    const table = tables.find(row => row.table_name === name);
    if (!table || !table.rls_enabled || !table.rls_forced) {
      throw new Error(`Permit security check failed: ${name} is missing or does not have ENABLE and FORCE ROW LEVEL SECURITY.`);
    }
  }

  const permitPolicies = await sql`
    select tablename, policyname, cmd, roles, qual, with_check
    from pg_policies
    where schemaname = 'public' and tablename = any(${requiredPermitTables})
  `;
  const expectedPermitPolicies = [
    ["roof_permit_applications", "Company members read permit applications", "SELECT"],
    ["roof_permit_applications", "Company admins create permit applications", "INSERT"],
    ["roof_permit_applications", "Company admins update permit applications", "UPDATE"],
    ["roof_permit_applications", "Company admins delete permit applications", "DELETE"],
    ["roof_permit_inspections", "Company members read permit inspections", "SELECT"],
    ["roof_permit_inspections", "Company admins create permit inspections", "INSERT"],
    ["roof_permit_inspections", "Company admins update permit inspections", "UPDATE"],
    ["roof_permit_inspections", "Company admins delete permit inspections", "DELETE"],
    ["roof_product_approvals", "Company members read roof product approvals", "SELECT"],
    ["roof_product_approvals", "Company admins create roof product approvals", "INSERT"],
    ["roof_product_approvals", "Company admins update roof product approvals", "UPDATE"],
    ["roof_product_approvals", "Company admins delete roof product approvals", "DELETE"],
    ["roof_permit_noc_tracking", "Company members read NOC tracking", "SELECT"],
    ["roof_permit_noc_tracking", "Company admins create NOC tracking", "INSERT"],
    ["roof_permit_noc_tracking", "Company admins update NOC tracking", "UPDATE"],
    ["roof_permit_noc_tracking", "Company admins delete NOC tracking", "DELETE"],
  ];
  if (permitPolicies.length !== expectedPermitPolicies.length) {
    throw new Error(
      `Permit table policy set is not exact: expected ${expectedPermitPolicies.length} policies across the four permit tables; found ${permitPolicies.length}. Extra permissive policies can bypass tenant restrictions.`,
    );
  }
  for (const [table, name, command] of expectedPermitPolicies) {
    const policy = permitPolicies.find(item => item.tablename === table && item.policyname === name && item.cmd === command);
    if (!policy || policy.roles.length !== 1 || policy.roles[0] !== "authenticated") {
      throw new Error(`Permit table RLS policy missing or mis-scoped: ${table} / ${name}.`);
    }
    if (command === "INSERT" && !policy.with_check) {
      throw new Error(`Permit INSERT policy lacks WITH CHECK: ${name}.`);
    }
    if (command === "UPDATE" && (!policy.qual || !policy.with_check)) {
      throw new Error(`Permit UPDATE policy lacks USING or WITH CHECK: ${name}.`);
    }
    if ((command === "SELECT" || command === "DELETE") && !policy.qual) {
      throw new Error(`Permit ${command} policy lacks USING: ${name}.`);
    }
  }

  const bucket = await sql`
    select id, public
    from storage.buckets
    where id = 'permit-documents'
  `;
  if (bucket.length !== 1 || bucket[0].public !== false) {
    throw new Error("permit-documents bucket is missing or public.");
  }

  const storagePolicies = await sql`
    select policyname, cmd, roles, qual, with_check
    from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and (
        coalesce(qual, '') ilike '%permit-documents%'
        or coalesce(with_check, '') ilike '%permit-documents%'
        or policyname in (
          'Company members read permit documents',
          'Company admins upload permit documents',
          'Company admins update permit documents',
          'Company admins delete permit documents'
        )
      )
  `;
  const expectedPolicies = [
    ["Company members read permit documents", "SELECT"],
    ["Company admins upload permit documents", "INSERT"],
    ["Company admins update permit documents", "UPDATE"],
    ["Company admins delete permit documents", "DELETE"],
  ];

  const unscopedStoragePolicies = await sql`
    select policyname, cmd, roles, qual, with_check
    from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and (
        (qual is not null and qual !~* '\\mbucket_id\\M')
        or (with_check is not null and with_check !~* '\\mbucket_id\\M')
      )
  `;
  if (unscopedStoragePolicies.length) {
    throw new Error(
      `Unbucketed Storage policies can bypass bucket-specific tenant restrictions: ${unscopedStoragePolicies.map(policy => policy.policyname).join(", ")}.`,
    );
  }
  if (storagePolicies.length !== expectedPolicies.length) {
    throw new Error(
      `Permit Storage policy set is not exact: expected ${expectedPolicies.length} policies referencing permit-documents; found ${storagePolicies.length}. Extra policies can broaden object access.`,
    );
  }
  for (const [name, command] of expectedPolicies) {
    const policy = storagePolicies.find(item => item.policyname === name && item.cmd === command);
    if (!policy || policy.roles.length !== 1 || policy.roles[0] !== "authenticated") {
      throw new Error(`Permit Storage policy check failed: ${name} must be a ${command} policy for authenticated users.`);
    }
    if (command === "UPDATE" && (!policy.qual || !policy.with_check)) {
      throw new Error("Permit Storage UPDATE policy must enforce both USING and WITH CHECK.");
    }
    if (command === "INSERT" && !policy.with_check) {
      throw new Error("Permit Storage INSERT policy must enforce WITH CHECK.");
    }
    if ((command === "SELECT" || command === "DELETE") && !policy.qual) {
      throw new Error(`Permit Storage ${command} policy must enforce USING.`);
    }
  }
  const permitManageHelper = await sql`
    select
      p.prosecdef as security_definer,
      p.proconfig as function_settings,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_can_execute,
      has_function_privilege('anon', p.oid, 'EXECUTE') as anon_can_execute,
      has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_can_execute
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.oid = 'public.can_manage_permit_document(text)'::regprocedure
  `;
  if (
    permitManageHelper.length !== 1
    || !permitManageHelper[0].security_definer
    || !permitManageHelper[0].authenticated_can_execute
    || permitManageHelper[0].anon_can_execute
    || !permitManageHelper[0].service_role_can_execute
    || !permitManageHelper[0].function_settings?.some(setting => setting.startsWith("search_path="))
  ) {
    throw new Error("Permit document management helper is missing or has unsafe SECURITY DEFINER/EXECUTE/search_path settings.");
  }

  const triggerAcl = await sql`
    select p.oid::regprocedure::text as signature
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prorettype = 'trigger'::regtype
      and (
        has_function_privilege('anon', p.oid, 'EXECUTE')
        or has_function_privilege('authenticated', p.oid, 'EXECUTE')
        or has_function_privilege('service_role', p.oid, 'EXECUTE')
      )
  `;
  if (triggerAcl.length) {
    throw new Error(`Trigger-only functions remain executable by API roles: ${triggerAcl.map(row => row.signature).join(", ")}`);
  }

  const rpc = await sql`
    select
      has_function_privilege('authenticated', 'public.delete_crm_customer(uuid)', 'EXECUTE') as authenticated_can_delete,
      has_function_privilege('anon', 'public.delete_crm_customer(uuid)', 'EXECUTE') as anon_can_delete,
      has_function_privilege('service_role', 'public.delete_crm_customer(uuid)', 'EXECUTE') as service_role_can_delete
  `;
  if (!rpc[0]?.authenticated_can_delete || rpc[0]?.anon_can_delete || rpc[0]?.service_role_can_delete) {
    throw new Error("delete_crm_customer(uuid) has an unexpected execute grant.");
  }

  console.log(JSON.stringify({
    projectRef,
    migrationCount: ledger.length,
    latestMigrationTimestamp: expectedMigrations.at(-1)?.createdAt ?? null,
    permitTablesWithForcedRls: requiredPermitTables,
    permitDocumentsPrivate: true,
    permitTablePoliciesVerified: expectedPermitPolicies.length,
    permitStoragePolicies: expectedPolicies.map(([name, command]) => ({ name, command })),
    triggerOnlyFunctionsExposed: false,
    customerDeleteRpcAuthenticatedOnly: true,
    readOnly: true,
  }, null, 2));
} finally {
  await sql.end({ timeout: 5 });
}
