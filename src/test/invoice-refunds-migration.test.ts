import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0105_invoice_refunds.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("invoice refunds migration 0105", () => {
  it("registers migration 0105 after 0104 and bumps the replay counts to 107", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 105);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 104);
    expect(entry).toMatchObject({ idx: 105, tag: "0105_invoice_refunds" });
    expect(previous).toMatchObject({ idx: 104, tag: "0104_invoice_email_automation" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(107);
    expect(replayWorkflow).toContain("journal.entries.length !== 107");
    expect(replayWorkflow).toContain("Expected 107 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 107");
  });

  it("creates the refunds table with the provider-id idempotency index", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.invoice_refunds/);
    expect(migration).toMatch(/provider IN \('stripe', 'gocardless'\)/);
    expect(migration).toMatch(/status IN \('pending', 'succeeded', 'failed'\)/);
    expect(migration).toMatch(/invoice_refunds_provider_refund_uidx/);
    expect(migration).toMatch(/WHERE provider_refund_id IS NOT NULL/);
    expect(migration).toMatch(/is_crm_company_member\(company_id\)/);
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });

  it("keeps the refund RPCs service_role-only with the over-refund guard", () => {
    for (const fn of ["apply_invoice_refund", "finalize_invoice_refund", "fail_invoice_refund"]) {
      expect(migration).toContain(`public.${fn}`);
      expect(migration).toMatch(new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}`));
      expect(migration).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}`));
    }
    expect(migration).toMatch(/Refund exceeds the payment amount/);
    // Draw coverage is released from the last filled draw backwards.
    expect(migration).toMatch(/ORDER BY position DESC/);
  });
});
