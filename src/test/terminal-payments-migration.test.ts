import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0106_terminal_payments.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("terminal (tap-to-pay) payments migration 0106", () => {
  it("registers migration 0106 after 0105 and bumps the replay counts to 111", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 106);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 105);
    expect(entry).toMatchObject({ idx: 106, tag: "0106_terminal_payments" });
    expect(previous).toMatchObject({ idx: 105, tag: "0105_invoice_refunds" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(111);
    expect(replayWorkflow).toContain("journal.entries.length !== 111");
    expect(replayWorkflow).toContain("Expected 111 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 111");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 111",
    );
  });

  it("keeps record_terminal_payment service_role-only and idempotent on the intent id", () => {
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.record_terminal_payment/);
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.record_terminal_payment\(uuid, text, bigint, text\)\s+FROM PUBLIC, anon, authenticated/,
    );
    expect(migration).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.record_terminal_payment\(uuid, text, bigint, text\)\s+TO service_role/,
    );
    expect(migration).toMatch(/provider_event_id = p_payment_intent_id/);
    expect(migration).toMatch(/Payment environment mismatch/);
    expect(migration).toMatch(/Payment exceeds outstanding balance/);
    // Tap payments allocate oldest-first across the draw schedule.
    expect(migration).toMatch(/ORDER BY position ASC/);
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });
});
