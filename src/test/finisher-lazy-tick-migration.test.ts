import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0093_finisher_lazy_tick_gate.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("finisher lazy tick gate migration 0093", () => {
  it("registers migration 0093 after 0092 and bumps the replay counts to 94", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 93);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 92);
    expect(entry).toMatchObject({ idx: 93, tag: "0093_finisher_lazy_tick_gate" });
    expect(previous).toMatchObject({ idx: 92, tag: "0092_normalize_address_zip_fix" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(94);
    expect(replayWorkflow).toContain("journal.entries.length !== 94");
    expect(replayWorkflow).toContain("Expected 94 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 94");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 94",
    );
  });

  it("adds the work-pending gate the cron job consults before invoking the app", () => {
    expect(migration).toMatch(
      /CREATE OR REPLACE FUNCTION public\.roof_finisher_work_pending\(\)/i,
    );
    expect(migration).toMatch(/RETURNS boolean/i);
    expect(migration).toMatch(/STABLE/i);
    // The gate mirrors both tick lanes: the finish lane's due
    // rules over the oldest requested orders, and the refresh
    // lane's planner over the least recently attempted reports.
    expect(migration).toMatch(/status = 'requested'/);
    expect(migration).toMatch(/LIMIT 10/);
    expect(migration).toMatch(/LIMIT 5/);
    expect(migration).toMatch(/refresh_attempted_at ASC NULLS FIRST/);
    expect(migration).toMatch(/awaiting_pipeline/);
    expect(migration).toMatch(/kept_owner_edited/);
    // Mirrored constants from finish-core / report-refresh.
    expect(migration).toMatch(/interval '10 minutes'/);
    expect(migration).toMatch(/interval '1 hour'/);
    expect(migration).toMatch(/interval '6 hours'/);
  });

  it("keeps the gate executable only by postgres, like the 0091 normalizer", () => {
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.roof_finisher_work_pending\(\) FROM PUBLIC, anon, authenticated, service_role/,
    );
    expect(migration).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.roof_finisher_work_pending\(\) TO postgres/,
    );
  });

  it("does not create the cron job itself (the replay database has no pg_cron)", () => {
    expect(migration).not.toMatch(/cron\.schedule/i);
    expect(migration).not.toMatch(/cron\.alter_job/i);
    expect(migration).toMatch(/net\.http_post/);
  });
});
