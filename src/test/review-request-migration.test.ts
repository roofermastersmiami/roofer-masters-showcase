import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0094_review_requests.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("review requests migration 0094", () => {
  it("registers migration 0094 after 0093 and bumps the replay counts to 115", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 94);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 93);
    expect(entry).toMatchObject({ idx: 94, tag: "0094_review_requests" });
    expect(previous).toMatchObject({ idx: 93, tag: "0093_finisher_lazy_tick_gate" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(115);
    expect(replayWorkflow).toContain("journal.entries.length !== 115");
    expect(replayWorkflow).toContain("Expected 115 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 115");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 115",
    );
  });

  it("adds the sent stamp to roof_jobs and the review link to the company branding row", () => {
    expect(migration).toMatch(/ALTER TABLE public\.roof_jobs/);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS review_requested_at timestamptz/);
    expect(migration).toMatch(/ALTER TABLE public\.crm_company_branding/);
    expect(migration).toMatch(
      /ADD COLUMN IF NOT EXISTS google_review_url text NOT NULL DEFAULT ''/,
    );
  });

  it("seeds no review URL — a guessed Google link would send homeowners to the wrong place", () => {
    expect(migration).not.toMatch(/g\.page/i);
    expect(migration).not.toMatch(/google\.com/i);
    expect(migration).not.toMatch(/UPDATE public\.crm_company_branding/i);
    expect(migration).not.toMatch(/INSERT INTO/i);
  });

  it("adds no uniqueness that could block a second job for the same homeowner", () => {
    expect(migration).not.toMatch(/unique\s*\(/i);
    expect(migration).not.toMatch(/unique\s+index/i);
  });
});
