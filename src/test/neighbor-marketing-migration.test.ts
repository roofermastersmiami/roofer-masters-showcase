import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0111_neighbor_marketing.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("neighbor marketing migration 0111", () => {
  it("registers migration 0111 after 0110 and bumps the replay counts to 114", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 111);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 110);
    expect(entry).toMatchObject({ idx: 111, tag: "0111_neighbor_marketing" });
    expect(previous).toMatchObject({ idx: 110, tag: "0110_storm_mode" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(114);
    expect(replayWorkflow).toContain("journal.entries.length !== 114");
    expect(replayWorkflow).toContain("Expected 114 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 114");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 114",
    );
    expect(replayWorkflow).toContain("Verify neighbor marketing campaigns and email events (0111)");
  });

  it("creates the campaign table with the approval-gate shape", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_neighbor_campaigns/);
    expect(migration).toMatch(/job_id uuid NOT NULL\s+REFERENCES public\.roof_jobs/);
    expect(migration).toMatch(/status IN \('draft', 'approved', 'completed'\)/);
    // An approved/completed campaign must carry its approval stamp.
    expect(migration).toMatch(/status = 'draft' OR approved_at IS NOT NULL/);
    expect(migration).toMatch(/UNIQUE \(job_id\)/);
  });

  it("creates the email event log with the 0110 outcome vocabulary", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_neighbor_email_events/);
    expect(migration).toMatch(
      /campaign_id uuid NOT NULL\s+REFERENCES public\.crm_neighbor_campaigns/,
    );
    expect(migration).toMatch(/status IN \('sent', 'failed', 'skipped'\)/);
  });

  it("scopes both tables to the row's own company, service-role writes only", () => {
    for (const table of ["crm_neighbor_campaigns", "crm_neighbor_email_events"]) {
      expect(migration).toMatch(
        new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`),
      );
      expect(migration).toMatch(
        new RegExp(`ALTER TABLE public\\.${table} FORCE ROW LEVEL SECURITY`),
      );
      expect(migration).toMatch(new RegExp(`GRANT SELECT ON public\\.${table} TO authenticated`));
      expect(migration).toMatch(new RegExp(`GRANT ALL ON public\\.${table} TO service_role`));
    }
    expect(migration).toMatch(/is_crm_company_member\(company_id\)/);
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });

  it("adds no cron tick and invents no neighbor data", () => {
    expect(migration).not.toMatch(/cron\.schedule/i);
    expect(migration).not.toMatch(/latitude|longitude/i);
  });
});
