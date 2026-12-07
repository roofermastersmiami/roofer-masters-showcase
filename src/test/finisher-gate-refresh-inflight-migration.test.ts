import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0101_finisher_gate_refresh_inflight.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("finisher gate refresh in-flight migration 0101", () => {
  it("registers migration 0101 after 0100 and bumps the replay counts to 109", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 101);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 100);
    expect(entry).toMatchObject({ idx: 101, tag: "0101_finisher_gate_refresh_inflight" });
    expect(previous).toMatchObject({ idx: 100, tag: "0100_signup_onboarding_billing" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(109);
    expect(replayWorkflow).toContain("journal.entries.length !== 109");
    expect(replayWorkflow).toContain("Expected 109 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 109");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 109",
    );
  });

  it("replaces the gate function in place (no cron change, no new objects)", () => {
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.roof_finisher_work_pending\(\)/i);
    expect(migration).toMatch(/RETURNS boolean/i);
    expect(migration).not.toMatch(/cron\.schedule/i);
    expect(migration).not.toMatch(/cron\.alter_job/i);
    expect(migration).not.toMatch(/CREATE TABLE/i);
  });

  it("mirrors isOwnRefreshInFlight: the tick's lane marker, no outcome since the claim, fresh progress or the just-reset shape", () => {
    // The refresh candidate read now carries the tick-ownership
    // columns 0093 never selected.
    expect(migration).toMatch(/o\.finish_state, o\.provider_reference/);
    expect(migration).toMatch(/AS own_refresh_in_flight/);
    // Only the tick writes the refresh lane marker.
    expect(migration).toMatch(/finish_state->>'lane' = 'refresh'/);
    // No attempt outcome since the claim: attempted_at is
    // stamped at completion/failure, always after the claim, so
    // a stamped-after-claim row is governed by the backoff
    // branches again — no POST tail after a refresh lands.
    expect(migration).toMatch(/refresh_attempted_at <= ro\.refresh_claimed_at/);
    expect(migration).toMatch(/ro\.refresh_attempted_at IS NULL/);
    // Fresh progress inside FINISH_CLAIM_TTL_MS (10 minutes),
    // with the strict-timestamp coalescing the finish lane uses.
    expect(migration).toMatch(/finish_state->>'progress_at'/);
    expect(migration).toMatch(/interval '10 minutes'/);
    // The just-reset shape: no progress key and no job id yet.
    expect(migration).toMatch(/\(ro\.finish_state->>'progress_key'\) IS NULL/);
    expect(migration).toMatch(/coalesce\(ro\.provider_reference, ''\) = ''/);
  });

  it("lets the tick's own in-flight refresh satisfy the claim-gated re-measure branches", () => {
    // Deficient and awaiting-pipeline: in-flight OR the old
    // backoff/claim gates.
    expect(migration).toMatch(
      /WHEN p\.deficient THEN\s+p\.own_refresh_in_flight\s+OR \(NOT p\.backoff_active AND NOT p\.claim_active\)/,
    );
    expect(migration).toMatch(
      /WHEN p\.refresh_state = 'awaiting_pipeline' THEN\s+p\.own_refresh_in_flight\s+OR \(NOT p\.backoff_active AND NOT p\.claim_active\)/,
    );
    // Stale measurement: the failed-attempt backoff still binds;
    // the in-flight read only replaces the clear-claim demand.
    expect(migration).toMatch(
      /NOT \(p\.refresh_state = 'failed' AND p\.backoff_active\)\s+AND \(p\.refresh_generation < 2 OR NOT p\.claim_active\s+OR p\.own_refresh_in_flight\)/,
    );
    // The owner/kept-note branch is claim-free and stays so.
    expect(migration).toMatch(/p\.refresh_state <> 'kept_owner_edited'/);
  });

  it("keeps the gate executable only by postgres, like 0093", () => {
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.roof_finisher_work_pending\(\) FROM PUBLIC, anon, authenticated, service_role/,
    );
    expect(migration).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.roof_finisher_work_pending\(\) TO postgres/,
    );
  });
});
