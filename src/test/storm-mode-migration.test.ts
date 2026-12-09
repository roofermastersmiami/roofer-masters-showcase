import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0110_storm_mode.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("storm mode migration 0110", () => {
  it("registers migration 0110 after 0109 and bumps the replay counts to 121", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 110);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 109);
    expect(entry).toMatchObject({ idx: 110, tag: "0110_storm_mode" });
    expect(previous).toMatchObject({ idx: 109, tag: "0109_homeowner_portal" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(121);
    expect(replayWorkflow).toContain("journal.entries.length !== 121");
    expect(replayWorkflow).toContain("Expected 121 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 121");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 121",
    );
    expect(replayWorkflow).toContain("Verify storm mode email event log (0110)");
  });

  it("creates the storm email event log with the 0104 outcome vocabulary", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_storm_email_events/);
    expect(migration).toMatch(/storm_event_id uuid NOT NULL\s+REFERENCES public\.crm_storm_events/);
    expect(migration).toMatch(/followup_id uuid NOT NULL\s+REFERENCES public\.crm_storm_followups/);
    expect(migration).toMatch(/status IN \('sent', 'failed', 'skipped'\)/);
  });

  it("scopes the log to the row's own company, service-role writes only", () => {
    expect(migration).toMatch(
      /ALTER TABLE public\.crm_storm_email_events ENABLE ROW LEVEL SECURITY/,
    );
    expect(migration).toMatch(/is_crm_company_member\(company_id\)/);
    expect(migration).toMatch(/GRANT SELECT ON public\.crm_storm_email_events TO authenticated/);
    expect(migration).toMatch(/GRANT ALL ON public\.crm_storm_email_events TO service_role/);
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });

  it("adds no cron tick, no weather feed and no coordinate invention", () => {
    // The bulk check-in is owner-initiated, so there is no gate/tick.
    expect(migration).not.toMatch(/cron\.schedule/i);
    expect(migration).not.toMatch(/weather\.|openweathermap|noaa/i);
    expect(migration).not.toMatch(/latitude|longitude/i);
  });
});
