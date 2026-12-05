import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0091_server_side_finisher.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("server-side finisher migration 0091", () => {
  it("registers migration 0091 after 0090 and bumps the replay counts to 92", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 91);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 90);
    expect(entry).toMatchObject({ idx: 91, tag: "0091_server_side_finisher" });
    expect(previous).toMatchObject({ idx: 90, tag: "0090_manual_lead_creation" });
    // No `when` ordering assertion: 0091's journal stamp predates
    // 0090's stamped value, so the timestamps are not monotonic
    // here; the idx order is what the replay relies on.
    expect(journal.entries).toHaveLength(92);
    expect(replayWorkflow).toContain("journal.entries.length !== 92");
    expect(replayWorkflow).toContain("Expected 92 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 92");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 92",
    );
  });

  it("adds the address normalizer the find-or-create path matches on", () => {
    expect(migration).toMatch(
      /CREATE OR REPLACE FUNCTION public\.normalize_property_address\(p_address text\)/i,
    );
    // Both the long geocoded form and the short stored form must
    // normalize to the same key ("18100 sw 139th ct miami").
    expect(migration).toMatch(/139th/i);
    expect(migration).toMatch(/RETURNS text/i);
    expect(migration).toMatch(/IMMUTABLE/i);
    // The normalizer is executable only by postgres: the
    // SECURITY DEFINER RPCs call it, no client role can.
    expect(migration).toMatch(/REVOKE ALL ON FUNCTION public\.normalize_property_address/i);
  });

  it("adds the finisher settings table and the finish claim columns", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.roof_finisher_settings/);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS finish_claimed_at timestamptz/);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS finish_state jsonb NOT NULL DEFAULT/);
  });

  it("redefines the report and lead RPCs to match on the normalized address", () => {
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.create_roof_report_request\(/i);
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.create_crm_lead\(/i);
    expect(migration).toMatch(/normalize_property_address/i);
  });
});
