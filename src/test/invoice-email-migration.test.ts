import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0104_invoice_email_automation.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("invoice email automation migration 0104", () => {
  it("registers migration 0104 after 0103 and bumps the replay counts to 113", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 104);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 103);
    expect(entry).toMatchObject({ idx: 104, tag: "0104_invoice_email_automation" });
    expect(previous).toMatchObject({ idx: 103, tag: "0103_invoice_draw_schedules" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(113);
    expect(replayWorkflow).toContain("journal.entries.length !== 113");
    expect(replayWorkflow).toContain("Expected 113 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 113");
  });

  it("creates the email event log with the dedupe constraint", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_invoice_email_events/);
    expect(migration).toMatch(/UNIQUE \(invoice_id, kind, reference\)/);
    expect(migration).toMatch(
      /'invoice_sent', 'reminder_due', 'reminder_7', 'reminder_14', 'receipt'/,
    );
    expect(migration).toMatch(/status IN \('sent', 'failed', 'skipped'\)/);
    expect(migration).toMatch(/is_crm_company_member\(company_id\)/);
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });

  it("gates the tick in Postgres (0093 pattern) and keeps the gate postgres-only", () => {
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.invoice_email_work_pending\(\)/);
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.invoice_email_work_pending\(\) FROM PUBLIC, anon, authenticated, service_role/,
    );
    expect(migration).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.invoice_email_work_pending\(\) TO postgres/,
    );
    // The cron job is created by hand after merge, never in a migration.
    expect(migration).not.toMatch(/SELECT cron\.schedule/);
  });
});
