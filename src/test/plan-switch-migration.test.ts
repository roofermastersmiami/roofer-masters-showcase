import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0123_plan_switch_pending_plan.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("plan switch pending plan migration 0123", () => {
  it("registers migration 0123 after 0122 and bumps the replay counts to 123", () => {
    const entry = journal.entries.find(
      (item: { tag: string }) => item.tag === "0123_plan_switch_pending_plan",
    );
    const previous = journal.entries.find(
      (item: { tag: string }) => item.tag === "0122_gocardless_partner",
    );
    expect(entry).toBeDefined();
    expect(previous).toBeDefined();
    expect(entry.idx).toBe(previous.idx + 1);
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(124);
    expect(replayWorkflow).toContain("journal.entries.length !== 124");
    expect(replayWorkflow).toContain("Expected 124 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 124");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 124",
    );
    expect(replayWorkflow).toContain("Verify plan switch pending plan (0123)");
  });

  it("adds pending_plan_id to the platform billing link, referencing the plan catalog", () => {
    expect(migration).toMatch(/ALTER TABLE public\.crm_platform_gc_billing/);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS pending_plan_id text/);
    expect(migration).toMatch(/REFERENCES public\.crm_subscription_plans\(id\) ON DELETE SET NULL/);
  });

  it("changes no grants or policies — the 0122 posture carries the column", () => {
    expect(migration).not.toMatch(/GRANT /);
    expect(migration).not.toMatch(/CREATE POLICY/);
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });
});
