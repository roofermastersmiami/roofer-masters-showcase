import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0103_invoice_draw_schedules.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("invoice draw schedules migration 0103", () => {
  it("registers migration 0103 after 0102 and bumps the replay counts to 121", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 103);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 102);
    expect(entry).toMatchObject({ idx: 103, tag: "0103_invoice_draw_schedules" });
    expect(previous).toMatchObject({ idx: 102, tag: "0102_payment_provider_layer" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(121);
    expect(replayWorkflow).toContain("journal.entries.length !== 121");
    expect(replayWorkflow).toContain("Expected 121 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 121");
  });

  it("creates the installments table company-scoped with member reads only", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_invoice_installments/);
    expect(migration).toMatch(/company_id uuid NOT NULL/);
    expect(migration).toMatch(/UNIQUE \(invoice_id, position\)/);
    expect(migration).toMatch(/CHECK \(paid_cents <= amount_cents\)/);
    expect(migration).toMatch(/is_crm_company_member\(company_id\)/);
    expect(migration).toMatch(/GRANT SELECT ON public\.crm_invoice_installments TO authenticated/);
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });

  it("links checkouts to the draw they collect", () => {
    expect(migration).toMatch(
      /ALTER TABLE public\.invoice_checkouts\s+ADD COLUMN IF NOT EXISTS installment_id/,
    );
  });

  it("guards the schedule write: accounting member, unpaid invoice, percents sum to 100", () => {
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.set_invoice_installments/);
    expect(migration).toMatch(/The schedule cannot change after a payment is recorded/);
    expect(migration).toMatch(/Installment percents must add up to 100/);
    expect(migration).toMatch(/m\.role IN \('owner','admin','accounting'\)/);
  });

  it("extends reserve/settle/record without dropping their guards", () => {
    expect(migration).toMatch(/p_kind NOT IN \('deposit','balance','installment'\)/);
    expect(migration).toMatch(/Trusted payment service required/);
    expect(migration).toMatch(/Checkout invoice company mismatch/);
    expect(migration).toMatch(/An online payment is pending/);
    expect(migration).not.toMatch(/cron\.schedule/i);
  });
});
