import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0089_calendar_manual_entries.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const workflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("manual calendar entries migration 0089", () => {
  it("registers after 0088 in the journal", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 89);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 88);
    expect(entry).toMatchObject({ idx: 89, tag: "0089_calendar_manual_entries" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(117);
  });

  it("keeps the replay workflow counts in step", () => {
    expect(workflow).toContain("journal.entries.length !== 117");
    expect(workflow).toContain("applied_count <> 117");
  });

  it("adds the entry columns to crm_tasks", () => {
    expect(migration).toMatch(/ALTER TABLE public\.crm_tasks/);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS ends_at timestamptz/);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS all_day boolean NOT NULL DEFAULT false/);
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS notes text NOT NULL DEFAULT ''/);
    expect(migration).toMatch(
      /ADD COLUMN IF NOT EXISTS calendar_event boolean NOT NULL DEFAULT false/,
    );
  });

  it("guards the entry window without limiting entries per day", () => {
    expect(migration).toMatch(/CHECK \(ends_at IS NULL OR ends_at > due_at\)/);
    // No uniqueness on the day or the start time: many entries may share both.
    expect(migration).not.toMatch(/unique\s*\(/i);
    expect(migration).not.toMatch(/unique\s+index/i);
    expect(migration).toMatch(/WHERE calendar_event/);
  });
});
