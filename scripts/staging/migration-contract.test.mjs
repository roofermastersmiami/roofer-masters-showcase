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
