import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0125_drop_owner_role_trigger.sql"),
  "utf8",
);
const bootstrap = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0000_roofer_masters_crm.sql"),
  "utf8",
);
const signupRpc = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0107_company_setup_slug.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("owner-role trigger removal migration 0125", () => {
  it("registers migration 0125 after 0124 and bumps the replay counts to 125", () => {
    const entry = journal.entries.find(
      (item: { tag: string }) => item.tag === "0125_drop_owner_role_trigger",
    );
    const previous = journal.entries.find(
      (item: { tag: string }) => item.tag === "0124_branding_company_id",
    );
    expect(entry).toBeDefined();
    expect(previous).toBeDefined();
    expect(entry.idx).toBe(previous.idx + 1);
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(127);
    expect(replayWorkflow).toContain("journal.entries.length !== 127");
    expect(replayWorkflow).toContain("Expected 127 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 127");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 127",
    );
    expect(replayWorkflow).toContain("Verify owner-role trigger removed (0125)");
  });

  it("drops the 0000 bootstrap trigger and its function, nothing else", () => {
    expect(migration).toMatch(/tenant-audit: reviewed/);
    expect(migration).toMatch(/DROP TRIGGER IF EXISTS on_auth_user_owner_role ON auth\.users;/);
    expect(migration).toMatch(/DROP FUNCTION IF EXISTS public\.grant_owner_role\(\);/);
    // The trigger is dropped before the function it executes.
    expect(migration.indexOf("DROP TRIGGER")).toBeLessThan(migration.indexOf("DROP FUNCTION"));
  });

  it("touches no role data: no insert, update, delete or truncate anywhere", () => {
    expect(migration).not.toMatch(/INSERT INTO/);
    expect(migration).not.toMatch(/UPDATE\s+public\./);
    expect(migration).not.toMatch(/DELETE FROM/);
    expect(migration).not.toMatch(/TRUNCATE/);
    expect(migration).not.toMatch(/DROP TABLE/);
    expect(migration).not.toMatch(/DROP COLUMN/);
    // Existing user_roles rows — the original owner's included — survive:
    // the migration never statements against the table at all.
    expect(migration).not.toMatch(/(?:INSERT INTO|UPDATE|DELETE FROM)\s+public\.user_roles/);
  });

  it("leaves the published 0000 migration untouched (the fix is forward-only)", () => {
    expect(bootstrap).toContain("CREATE TRIGGER on_auth_user_owner_role");
    expect(bootstrap).toContain("CREATE OR REPLACE FUNCTION public.grant_owner_role()");
  });

  it("is safe because the signup RPC grants both roles itself", () => {
    // The current create_crm_company_with_setup definition (0107) inserts
    // the owner membership and the legacy admin role for the caller, so no
    // signup depends on the email-keyed trigger any more.
    expect(signupRpc).toMatch(
      /INSERT INTO public\.crm_company_memberships\(company_id, user_id, role\)\s+VALUES \(company_uuid, auth\.uid\(\), 'owner'\);/,
    );
    expect(signupRpc).toMatch(
      /INSERT INTO public\.user_roles\(user_id, role\)\s+VALUES \(auth\.uid\(\), 'admin'\)/,
    );
  });

  it("replay verification asserts the trigger and function are gone", () => {
    expect(replayWorkflow).toContain("on_auth_user_owner_role trigger survived (0125)");
    expect(replayWorkflow).toContain("grant_owner_role() function survived (0125)");
    expect(replayWorkflow).toContain("create_crm_company_with_setup missing (0125)");
  });
});
