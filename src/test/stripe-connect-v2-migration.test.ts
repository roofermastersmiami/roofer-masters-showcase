import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0121_stripe_connect_accounts_v2.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("stripe connect accounts v2 migration 0121", () => {
  it("registers migration 0121 after 0120 and bumps the replay counts to 121", () => {
    const entry = journal.entries.find(
      (item: { tag: string }) => item.tag === "0121_stripe_connect_accounts_v2",
    );
    const previous = journal.entries.find(
      (item: { tag: string }) => item.tag === "0120_site_content_write_lockdown",
    );
    expect(entry).toBeDefined();
    expect(previous).toBeDefined();
    expect(entry.idx).toBe(previous.idx + 1);
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(121);
    expect(replayWorkflow).toContain("journal.entries.length !== 121");
    expect(replayWorkflow).toContain("Expected 121 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 121");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 121",
    );
    expect(replayWorkflow).toContain("Verify Stripe Connect Accounts v2 account types (0121)");
  });

  it("widens the account_type vocabulary without touching data or policies", () => {
    expect(migration).toMatch(
      /DROP CONSTRAINT IF EXISTS crm_company_stripe_accounts_account_type_check/,
    );
    expect(migration).toMatch(/CHECK \(account_type IN \('express', 'v2'\)\)/);
    expect(migration).toMatch(/ALTER COLUMN account_type SET DEFAULT 'v2'/);
    // Additive only: no table rewrite, no policy or grant changes.
    expect(migration).not.toMatch(/DROP TABLE|CREATE POLICY|DROP POLICY|GRANT|REVOKE/);
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });
});
