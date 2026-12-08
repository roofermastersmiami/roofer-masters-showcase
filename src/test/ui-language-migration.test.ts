import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0114_user_preferences.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("user preferences migration 0114", () => {
  it("registers migration 0114 after 0113 and bumps the replay counts to 117", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 113);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 112);
    expect(entry).toMatchObject({ idx: 113, tag: "0114_user_preferences" });
    expect(previous).toMatchObject({ idx: 112, tag: "0113_stripe_connect" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(117);
    expect(replayWorkflow).toContain("journal.entries.length !== 117");
    expect(replayWorkflow).toContain("Expected 117 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 117");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 117",
    );
    expect(replayWorkflow).toContain("Verify user preferences own-row table (0114)");
  });

  it("creates one preferences row per user with the language shape", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_user_preferences/);
    expect(migration).toMatch(/user_id uuid PRIMARY KEY\s+REFERENCES auth\.users\(id\)/);
    expect(migration).toMatch(/ui_language text NOT NULL DEFAULT 'en'/);
    expect(migration).toMatch(/ui_language IN \('en', 'es'\)/);
  });

  it("scopes the table to the caller's own row on every policy", () => {
    expect(migration).toMatch(/ALTER TABLE public\.crm_user_preferences ENABLE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/ALTER TABLE public\.crm_user_preferences FORCE ROW LEVEL SECURITY/);
    expect(migration).toMatch(
      /GRANT SELECT, INSERT, UPDATE ON public\.crm_user_preferences TO authenticated/,
    );
    expect(migration).toMatch(/GRANT ALL ON public\.crm_user_preferences TO service_role/);
    // Read, create and update are each pinned to auth.uid() — the
    // update policy on both sides (USING and WITH CHECK) so a row can
    // never be moved under someone else's id.
    expect(migration).toMatch(/FOR SELECT TO authenticated\s+USING \(user_id = auth\.uid\(\)\)/);
    expect(migration).toMatch(
      /FOR INSERT TO authenticated\s+WITH CHECK \(user_id = auth\.uid\(\)\)/,
    );
    expect(migration).toMatch(
      /CREATE POLICY "Users update their own preferences"\s+ON public\.crm_user_preferences FOR UPDATE TO authenticated\s+USING \(user_id = auth\.uid\(\)\)\s+WITH CHECK \(user_id = auth\.uid\(\)\)/,
    );
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });

  it("adds no cron tick and no company scoping — the preference follows the person", () => {
    expect(migration).not.toMatch(/cron\.schedule/i);
    expect(migration).not.toMatch(/company_id/);
  });
});
