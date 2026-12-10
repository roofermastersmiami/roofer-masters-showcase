import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0113_stripe_connect.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("stripe connect migration 0113", () => {
  it("registers migration 0113 after 0111 and bumps the replay counts to 121", () => {
    const entry = journal.entries.find(
      (item: { tag: string }) => item.tag === "0113_stripe_connect",
    );
    const previous = journal.entries.find(
      (item: { tag: string }) => item.tag === "0111_neighbor_marketing",
    );
    expect(entry).toBeDefined();
    expect(previous).toBeDefined();
    expect(entry.idx).toBe(previous.idx + 1);
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(122);
    expect(replayWorkflow).toContain("journal.entries.length !== 122");
    expect(replayWorkflow).toContain("Expected 122 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 122");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 122",
    );
    expect(replayWorkflow).toContain("Verify stripe connect accounts (0113)");
  });

  it("creates the connected-account record keyed by company and environment", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_company_stripe_accounts/);
    expect(migration).toMatch(/REFERENCES public\.crm_companies\(id\) ON DELETE CASCADE/);
    expect(migration).toMatch(/environment IN \('sandbox', 'live'\)/);
    expect(migration).toMatch(/PRIMARY KEY \(company_id, environment\)/);
    expect(migration).toMatch(/UNIQUE \(stripe_account_id\)/);
    expect(migration).toMatch(/account_type IN \('express'\)/);
  });

  it("stores status snapshots, never a secret", () => {
    expect(migration).toMatch(/charges_enabled boolean/);
    expect(migration).toMatch(/payouts_enabled boolean/);
    expect(migration).toMatch(/details_submitted boolean/);
    expect(migration).toMatch(/requirements_due text\[\]/);
    // The account id is an identifier, not a credential: no column
    // may hold a key, token or secret of any kind.
    expect(migration).not.toMatch(/(api_key|access_token|secret|password)\s+(text|varchar|uuid)/i);
  });

  it("scopes reads to the row's own company, service-role writes only", () => {
    expect(migration).toMatch(
      /ALTER TABLE public\.crm_company_stripe_accounts ENABLE ROW LEVEL SECURITY/,
    );
    expect(migration).toMatch(/is_crm_company_member\(company_id\)/);
    expect(migration).toMatch(
      /GRANT SELECT ON public\.crm_company_stripe_accounts TO authenticated/,
    );
    expect(migration).toMatch(/GRANT ALL ON public\.crm_company_stripe_accounts TO service_role/);
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });
});
