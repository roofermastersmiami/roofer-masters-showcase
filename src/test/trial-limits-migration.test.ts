import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0115_trial_limits.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);
const subscriptionLib = readFileSync(resolve(process.cwd(), "src/lib/subscription.ts"), "utf8");

describe("trial limits migration 0115", () => {
  it("registers migration 0115 after 0114 and bumps the replay counts to 118", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 114);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 113);
    expect(entry).toMatchObject({ idx: 114, tag: "0115_trial_limits" });
    expect(previous).toMatchObject({ idx: 113, tag: "0114_user_preferences" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(118);
    expect(replayWorkflow).toContain("journal.entries.length !== 118");
    expect(replayWorkflow).toContain("Expected 118 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 118");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 118",
    );
    expect(replayWorkflow).toContain(
      "Verify trial limits — 3-measurement cap and trial-end pause (0115)",
    );
  });

  it("gates only a dated trial window: no row, no plan status, no end date — never blocked", () => {
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.crm_trial_insert_block/);
    // Missing subscription row passes.
    expect(migration).toMatch(/IF NOT FOUND THEN\s+RETURN NULL;/);
    // Non-trialing status or an open-ended (NULL) trial end passes —
    // the grandfathering that keeps Roofer Masters itself uncapped.
    expect(migration).toMatch(/sub\.status <> 'trialing' OR sub\.trial_ends_at IS NULL/);
    expect(migration).toMatch(/sub\.trial_ends_at <= now\(\)/);
    expect(migration).toMatch(/RETURN 'trial_expired'/);
  });

  it("caps trial measurements at 3, counted from the trial's own orders, under a per-company lock", () => {
    expect(migration).toMatch(/pg_advisory_xact_lock/);
    expect(migration).toMatch(/FROM public\.roof_report_orders/);
    expect(migration).toMatch(/created_at >= sub\.created_at/);
    expect(migration).toMatch(/IF used >= 3 THEN/);
    expect(migration).toMatch(/RETURN 'trial_measurement_limit'/);
    // The app-side meter constant is pinned to the same number.
    expect(subscriptionLib).toMatch(/TRIAL_MEASUREMENT_LIMIT = 3/);
  });

  it("installs the measurement guard on roof_report_orders and the pause guard on the new-work tables", () => {
    expect(migration).toMatch(
      /CREATE TRIGGER crm_trial_guard_measurement\s+BEFORE INSERT ON public\.roof_report_orders/,
    );
    for (const table of [
      "leads",
      "crm_customers",
      "crm_properties",
      "roof_jobs",
      "proposals",
      "roof_estimates",
    ]) {
      expect(migration).toMatch(
        new RegExp(`CREATE TRIGGER crm_trial_guard_new_work\\s+BEFORE INSERT ON public\\.${table}`),
      );
    }
  });

  it("refusals carry the stable prefixes the server function translates", () => {
    expect(migration).toMatch(/RAISE EXCEPTION 'trial_expired:/);
    expect(migration).toMatch(/RAISE EXCEPTION 'trial_measurement_limit:/);
  });

  it("keeps the helper functions uncallable by client roles and adds no tables, cron or charging", () => {
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.crm_trial_insert_block\(uuid, boolean\)/,
    );
    expect(migration).toMatch(/tenant-audit: reviewed/);
    expect(migration).not.toMatch(/CREATE TABLE/);
    expect(migration).not.toMatch(/cron\.schedule/i);
    expect(migration).not.toMatch(/DELETE FROM|UPDATE public\.crm_company_subscriptions/);
  });
});
