import { createClient } from "@supabase/supabase-js";
import { validateStagingTarget, assertStagingAnonKey } from "./guard.mjs";

const { projectRef } = validateStagingTarget();
assertStagingAnonKey();

const required = [
  "STAGING_TENANT_A_COMPANY_ID",
  "STAGING_TENANT_B_COMPANY_ID",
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

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
for (const tenant of ["A", "B"]) {
  for (const kind of ["COMPANY_ID", "CUSTOMER_ID", "PERMIT_ID", "INSPECTION_ID", "PRODUCT_APPROVAL_ID", "NOC_ID"]) {
    const value = process.env[`STAGING_TENANT_${tenant}_${kind}`];
    if (!uuidPattern.test(value)) throw new Error(`STAGING_TENANT_${tenant}_${kind} must be a UUID.`);
  }
}
if (process.env.STAGING_TENANT_A_COMPANY_ID === process.env.STAGING_TENANT_B_COMPANY_ID) {
  throw new Error("Tenant A and tenant B fixtures must belong to different companies.");
}
for (const tenant of ["A", "B"]) {
  const [companyId, permitId, objectPath] = [
    process.env[`STAGING_TENANT_${tenant}_COMPANY_ID`],
    process.env[`STAGING_TENANT_${tenant}_PERMIT_ID`],
    process.env[`STAGING_TENANT_${tenant}_PERMIT_FILE`],
  ];
  if (!objectPath.startsWith(`${companyId}/${permitId}/`) || objectPath.split("/").length !== 3) {
    throw new Error(`Tenant ${tenant} permit file must use {company_id}/{permit_application_id}/{filename}.`);
  }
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
  return createClient(`https://${projectRef}.supabase.co`, process.env.SUPABASE_STAGING_ANON_KEY, {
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
  const { data: userData, error: userError } = await client.auth.getUser();
  if (userError || !userData.user?.id) {
    throw new Error(`Tenant ${tenant} could not resolve its authenticated user: ${userError?.message ?? "no user"}`);
  }
  return { client, userId: userData.user.id };
}

async function assertRecordVisibility(client, viewer, owner) {
  for (const [table, kind] of tables) {
    const id = fixtureId(owner, kind);
    const { data, error } = await client.from(table).select("id,company_id").eq("id", id).maybeSingle();
    if (error) throw new Error(`Tenant ${viewer} could not query ${table}: ${error.message}`);
    const shouldSee = viewer === owner;
    if (shouldSee !== Boolean(data?.id)) {
      throw new Error(`Tenant isolation failure: tenant ${viewer} ${shouldSee ? "cannot read its own" : "can read another company's"} ${kind} record.`);
    }
    if (shouldSee && data.company_id !== process.env[`STAGING_TENANT_${owner}_COMPANY_ID`]) {
      throw new Error(`Tenant ${owner} ${kind} fixture is not owned by its declared company ID.`);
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
if (tenantA.userId === tenantB.userId) {
  throw new Error("Tenant A and tenant B must authenticate as distinct users.");
}

for (const [viewer, session] of [["A", tenantA], ["B", tenantB]]) {
  const { client } = session;
  const other = viewer === "A" ? "B" : "A";
  await assertRecordVisibility(client, viewer, viewer);
  await assertRecordVisibility(client, viewer, other);
  await assertPermitFileVisibility(client, viewer, viewer);
  await assertPermitFileVisibility(client, viewer, other);
}

console.log(JSON.stringify({
  projectRef,
  authenticatedTenants: 2,
  distinctAuthenticatedUsers: true,
  distinctCompanyIds: true,
  fixtureCompanyOwnershipVerified: true,
  tenantScopedTablesChecked: tables.map(([table]) => table),
  privatePermitStorageCrossTenantReadDenied: true,
  ownTenantReadsVerified: true,
  crossTenantReadsDenied: true,
  mutationTests: "not performed; this harness is read-only",
}, null, 2));
