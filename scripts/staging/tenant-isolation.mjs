import { createClient } from "@supabase/supabase-js";
import { validateStagingTarget, assertStagingApiKeys } from "./guard.mjs";

const { projectRef } = validateStagingTarget();
assertStagingApiKeys();

const required = [
  "SUPABASE_STAGING_URL",
  "SUPABASE_STAGING_ANON_KEY",
  "STAGING_TENANT_A_EMAIL",
  "STAGING_TENANT_A_PASSWORD",
  "STAGING_TENANT_B_EMAIL",
  "STAGING_TENANT_B_PASSWORD",
  "STAGING_TENANT_A_CUSTOMER_ID",
  "STAGING_TENANT_B_CUSTOMER_ID",
  "STAGING_TENANT_A_PERMIT_ID",
  "STAGING_TENANT_B_PERMIT_ID",
  "STAGING_TENANT_A_INSPECTION_ID",
  "STAGING_TENANT_B_INSPECTION_ID",
  "STAGING_TENANT_A_PRODUCT_APPROVAL_ID",
  "STAGING_TENANT_B_PRODUCT_APPROVAL_ID",
  "STAGING_TENANT_A_NOC_ID",
  "STAGING_TENANT_B_NOC_ID",
  "STAGING_TENANT_A_PERMIT_FILE",
  "STAGING_TENANT_B_PERMIT_FILE",
];

const missing = required.filter(name => !process.env[name]);
if (missing.length) {
  throw new Error(`Tenant-isolation fixtures are incomplete: ${missing.join(", ")}`);
}
if (!process.env.SUPABASE_STAGING_URL.includes(projectRef)) {
  throw new Error("Supabase URL does not match the validated staging project ref.");
}

const tables = [
  ["crm_customers", "customer"],
  ["roof_permit_applications", "permit"],
  ["roof_permit_inspections", "inspection"],
  ["roof_product_approvals", "product approval"],
  ["roof_permit_noc_tracking", "NOC"],
];

function fixtureId(tenant, kind) {
  return process.env[`STAGING_TENANT_${tenant}_${kind.toUpperCase().replaceAll(" ", "_")}_ID`];
}

function clientForTenant(tenant) {
  return createClient(process.env.SUPABASE_STAGING_URL, process.env.SUPABASE_STAGING_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function authenticate(tenant) {
  const client = clientForTenant(tenant);
  const { data, error } = await client.auth.signInWithPassword({
    email: process.env[`STAGING_TENANT_${tenant}_EMAIL`],
    password: process.env[`STAGING_TENANT_${tenant}_PASSWORD`],
  });
  if (error || !data.session) {
    throw new Error(`Tenant ${tenant} staging fixture authentication failed: ${error?.message ?? "no session"}`);
  }
  return client;
}

async function assertRecordVisibility(client, viewer, owner) {
  for (const [table, kind] of tables) {
    const id = fixtureId(owner, kind);
    const { data, error } = await client.from(table).select("id").eq("id", id).maybeSingle();
    if (error) throw new Error(`Tenant ${viewer} could not query ${table}: ${error.message}`);
    const shouldSee = viewer === owner;
    if (shouldSee !== Boolean(data?.id)) {
      throw new Error(`Tenant isolation failure: tenant ${viewer} ${shouldSee ? "cannot read its own" : "can read another company's"} ${kind} record.`);
    }
  }
}

async function assertPermitFileVisibility(client, viewer, owner) {
  const path = process.env[`STAGING_TENANT_${owner}_PERMIT_FILE`];
  const { data, error } = await client.storage.from("permit-documents").download(path);
  const shouldSee = viewer === owner;
  if (shouldSee && (error || !data)) {
    throw new Error(`Tenant ${viewer} cannot download its own permit fixture: ${error?.message ?? "no file returned"}`);
  }
  if (!shouldSee && !error) {
    throw new Error(`Storage isolation failure: tenant ${viewer} downloaded another company's permit document.`);
  }
}

const tenantA = await authenticate("A");
const tenantB = await authenticate("B");

for (const [viewer, client] of [["A", tenantA], ["B", tenantB]]) {
  const other = viewer === "A" ? "B" : "A";
  await assertRecordVisibility(client, viewer, viewer);
  await assertRecordVisibility(client, viewer, other);
  await assertPermitFileVisibility(client, viewer, viewer);
  await assertPermitFileVisibility(client, viewer, other);
}

console.log(JSON.stringify({
  projectRef,
  authenticatedTenants: 2,
  tenantScopedTablesChecked: tables.map(([table]) => table),
  privatePermitStorageCrossTenantReadDenied: true,
  ownTenantReadsVerified: true,
  crossTenantReadsDenied: true,
  mutationTests: "not performed; this harness is read-only",
}, null, 2));
