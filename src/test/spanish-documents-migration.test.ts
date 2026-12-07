import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0098_spanish_documents.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("Spanish documents migration 0098", () => {
  it("registers migration 0098 after 0097 and bumps the replay counts to 113", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 98);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 97);
    expect(entry).toMatchObject({ idx: 98, tag: "0098_spanish_documents" });
    expect(previous).toMatchObject({ idx: 97, tag: "0097_supplier_price_watch" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(113);
    expect(replayWorkflow).toContain("journal.entries.length !== 113");
    expect(replayWorkflow).toContain("Expected 113 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 113");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 113",
    );
  });

  it("adds a language column to proposals and crm_invoices, defaulting to English", () => {
    expect(migration).toMatch(/ALTER TABLE public\.proposals/);
    expect(migration).toMatch(/ALTER TABLE public\.crm_invoices/);
    const adds = migration.match(/ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'en'/g);
    expect(adds).toHaveLength(2);
  });

  it("changes no existing rows and seeds nothing", () => {
    expect(migration).not.toMatch(/INSERT INTO/i);
    expect(migration).not.toMatch(/UPDATE public\./i);
    expect(migration).not.toMatch(/unique\s*\(/i);
    expect(migration).not.toMatch(/unique\s+index/i);
    expect(migration).not.toMatch(/DROP /i);
  });
});
