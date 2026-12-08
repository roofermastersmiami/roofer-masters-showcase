import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0119_plan_packaging_updates.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
) as { entries: { idx: number; tag: string; when: number }[] };
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);
const subscriptionLib = readFileSync(resolve(process.cwd(), "src/lib/subscription.ts"), "utf8");

describe("plan packaging updates migration 0119", () => {
  it("registers migration 0119 after 0118 and bumps the replay counts to 120", () => {
    const entry = journal.entries.find((item) => item.idx === 118);
    const previous = journal.entries.find((item) => item.idx === 117);
    expect(entry).toMatchObject({ idx: 118, tag: "0119_plan_packaging_updates" });
    expect(previous).toMatchObject({ idx: 117, tag: "0118_drawing_samples" });
    expect(entry!.when).toBeGreaterThan(previous!.when);
    expect(journal.entries).toHaveLength(120);
    expect(replayWorkflow).toContain("journal.entries.length !== 120");
    expect(replayWorkflow).toContain("Expected 120 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 120");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 120",
    );
    expect(replayWorkflow).toContain("Verify plan packaging updates (0119)");
  });

  it("makes the trial measurement cap plan-aware: 1 on a Starter trial, 3 otherwise", () => {
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.crm_trial_insert_block/);
    // The gate now reads the trialed plan off the subscription row.
    expect(migration).toMatch(/SELECT status, trial_ends_at, created_at, plan_id/);
    expect(migration).toMatch(/CASE WHEN sub\.plan_id = 'starter' THEN 1 ELSE 3 END/);
    expect(migration).toMatch(/IF used >= measurement_cap THEN/);
    expect(migration).toMatch(/RETURN 'trial_measurement_limit'/);
    // The app-side helpers are pinned to the same numbers.
    expect(subscriptionLib).toMatch(/STARTER_TRIAL_MEASUREMENT_LIMIT = 1/);
    expect(subscriptionLib).toMatch(/TRIAL_MEASUREMENT_LIMIT = 3/);
    expect(subscriptionLib).toMatch(/trialMeasurementLimitForPlan/);
  });

  it("keeps 0115's never-gated rules: no row, no plan status, no end date — never blocked", () => {
    expect(migration).toMatch(/IF NOT FOUND THEN\s+RETURN NULL;/);
    expect(migration).toMatch(/sub\.status <> 'trialing' OR sub\.trial_ends_at IS NULL/);
    expect(migration).toMatch(/sub\.trial_ends_at <= now\(\)/);
    expect(migration).toMatch(/RETURN 'trial_expired'/);
    expect(migration).toMatch(/pg_advisory_xact_lock/);
    expect(migration).toMatch(/created_at >= sub\.created_at/);
  });

  it("keeps the refusal prefixes stable and the limit message number-free", () => {
    expect(migration).toMatch(
      /RAISE EXCEPTION 'trial_measurement_limit: this company has used all measurements included in its free trial'/,
    );
    expect(migration).toMatch(/RAISE EXCEPTION 'trial_expired:/);
    // The old hard-coded count is gone from the guard — the cap now
    // depends on the trialed plan, so the message must not name one.
    expect(migration).not.toMatch(/used all 3 measurements/);
  });

  it("carries the owner company on Scale by plan_id only — status and trial end untouched", () => {
    const ownerUpdate = migration.slice(
      migration.indexOf("UPDATE public.crm_company_subscriptions"),
    );
    expect(ownerUpdate).toMatch(/SET plan_id = 'scale'/);
    expect(ownerUpdate).toMatch(/company\.slug = 'roofer-masters'/);
    // Nothing else about the owner's record may move: flipping status
    // or stamping a trial end would gate the one company that must
    // never be gated.
    expect(ownerUpdate).not.toMatch(/trial_ends_at/);
    expect(ownerUpdate).not.toMatch(/status\s*=/);
    expect(ownerUpdate).not.toMatch(/current_period/);
  });

  it("keeps the helper functions uncallable by client roles and adds no tables, cron or charging", () => {
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.crm_trial_insert_block\(uuid, boolean\)/,
    );
    expect(migration).toMatch(/tenant-audit: reviewed/);
    expect(migration).not.toMatch(/CREATE TABLE/);
    expect(migration).not.toMatch(/cron\.schedule/i);
    expect(migration).not.toMatch(/DELETE FROM/);
  });
});
