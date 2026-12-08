import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0099_google_referee.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("google referee migration 0099", () => {
  it("registers migration 0099 after 0098 and bumps the replay counts to 119", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 99);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 98);
    expect(entry).toMatchObject({ idx: 99, tag: "0099_google_referee" });
    expect(previous).toMatchObject({ idx: 98, tag: "0098_spanish_documents" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(119);
    expect(replayWorkflow).toContain("journal.entries.length !== 119");
    expect(replayWorkflow).toContain("Expected 119 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 119");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 119",
    );
  });

  it("creates the verdict cache (one verdict per drawing revision) and the usage counter", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.roof_referee_checks/);
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.roof_referee_usage/);
    expect(migration).toMatch(/drawing_id uuid NOT NULL REFERENCES public\.roof_drawings/);
    expect(migration).toMatch(/UNIQUE \(drawing_id\)/);
    expect(migration).toMatch(/verdict IN \('backs', 'flag', 'stale', 'unavailable'\)/);
    expect(migration).toMatch(/company_id uuid NOT NULL REFERENCES public\.crm_companies/);
  });

  it("scopes verdict reads to the row's own company and keeps the counter service-only", () => {
    expect(migration).toMatch(/ALTER TABLE public\.roof_referee_checks ENABLE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/ALTER TABLE public\.roof_referee_usage ENABLE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/is_crm_company_member\(company_id\)/);
    expect(migration).toMatch(/GRANT SELECT ON TABLE public\.roof_referee_checks TO authenticated/);
    expect(migration).not.toMatch(
      /GRANT (INSERT|UPDATE|DELETE|ALL) ON TABLE public\.roof_referee_usage TO authenticated/,
    );
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });

  it("carries no API key, no cron wiring and no paid path — the free-tier guard is the design", () => {
    expect(migration).not.toMatch(/AIza[0-9A-Za-z_-]{10,}/);
    expect(migration).not.toMatch(/cron\.schedule/i);
    expect(migration).toMatch(/no paid upgrade path/i);
  });
});
