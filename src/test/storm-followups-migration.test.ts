import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0096_storm_followups.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("storm follow-ups migration 0096", () => {
  it("registers migration 0096 after 0095 and bumps the replay counts to 119", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 96);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 95);
    expect(entry).toMatchObject({ idx: 96, tag: "0096_storm_followups" });
    expect(previous).toMatchObject({ idx: 95, tag: "0095_nightly_data_export" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(119);
    expect(replayWorkflow).toContain("journal.entries.length !== 119");
    expect(replayWorkflow).toContain("Expected 119 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 119");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 119",
    );
  });

  it("creates the storm event and follow-up tables with the dedupe indexes", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_storm_events/);
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_storm_followups/);
    expect(migration).toMatch(/storm_event_id uuid NOT NULL REFERENCES public\.crm_storm_events/);
    expect(migration).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS crm_storm_followups_event_customer_uniq/,
    );
    expect(migration).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS crm_storm_followups_event_lead_uniq/,
    );
    expect(migration).toMatch(/CHECK \(customer_id IS NOT NULL OR lead_id IS NOT NULL\)/);
    expect(migration).toMatch(/status IN \('pending', 'sent', 'dismissed'\)/);
  });

  it("scopes both tables to the row's own company under RLS", () => {
    expect(migration).toMatch(/ALTER TABLE public\.crm_storm_events ENABLE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/ALTER TABLE public\.crm_storm_followups ENABLE ROW LEVEL SECURITY/);
    const memberPolicies = migration.match(/is_crm_company_member\(company_id\)/g) ?? [];
    // One USING + one WITH CHECK per table.
    expect(memberPolicies.length).toBeGreaterThanOrEqual(4);
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });

  it("wires no weather feed and no automatic sending — the owner defines the storm", () => {
    expect(migration).not.toMatch(/weather\.|openweathermap|noaa|api[_ ]?key/i);
    expect(migration).not.toMatch(/cron\.schedule/i);
  });
});
