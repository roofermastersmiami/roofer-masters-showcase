import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0097_supplier_price_watch.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("supplier price watch migration 0097", () => {
  it("registers migration 0097 after 0096 and bumps the replay counts to 112", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 97);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 96);
    expect(entry).toMatchObject({ idx: 97, tag: "0097_supplier_price_watch" });
    expect(previous).toMatchObject({ idx: 96, tag: "0096_storm_followups" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(112);
    expect(replayWorkflow).toContain("journal.entries.length !== 112");
    expect(replayWorkflow).toContain("Expected 112 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 112");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 112",
    );
  });

  it("adds the verification stamp and the dated price history table", () => {
    expect(migration).toMatch(
      /ALTER TABLE public\.roof_cost_catalog\s+ADD COLUMN IF NOT EXISTS price_verified_at timestamptz/,
    );
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.roof_cost_catalog_price_history/);
    expect(migration).toMatch(
      /catalog_item_id uuid NOT NULL REFERENCES public\.roof_cost_catalog\(id\) ON DELETE CASCADE/,
    );
    expect(migration).toMatch(/unit_cents bigint NOT NULL CHECK \(unit_cents >= 0\)/);
    expect(migration).toMatch(/entered_by uuid/);
    expect(migration).toMatch(/recorded_at timestamptz NOT NULL DEFAULT now\(\)/);
    // Nothing is pre-marked verified and no item is seeded by name:
    // existing rows keep price_verified_at NULL until the owner checks them.
    expect(migration).not.toMatch(/UPDATE public\.roof_cost_catalog SET price_verified_at/);
    expect(migration).not.toMatch(/INSERT INTO public\.roof_cost_catalog \(/);
  });

  it("records prices through one admin-gated function that moves history and catalog together", () => {
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.record_catalog_price\(/);
    expect(migration).toMatch(/SECURITY DEFINER SET search_path = public/);
    expect(migration).toMatch(/IF NOT public\.has_role\(auth\.uid\(\), 'admin'\) THEN/);
    expect(migration).toMatch(/INSERT INTO public\.roof_cost_catalog_price_history/);
    expect(migration).toMatch(/UPDATE public\.roof_cost_catalog\s+SET unit_cents = p_unit_cents/);
    expect(migration).toMatch(
      /entered_by\)\s+VALUES \(p_item_id, p_unit_cents, left\(coalesce\(p_source, ''\), 200\), auth\.uid\(\)\)/,
    );
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.record_catalog_price\(uuid, bigint, text, boolean\) FROM PUBLIC, anon/,
    );
  });

  it("scopes the history table to the catalog's own owner gate under RLS", () => {
    expect(migration).toMatch(
      /ALTER TABLE public\.roof_cost_catalog_price_history ENABLE ROW LEVEL SECURITY/,
    );
    const adminChecks = migration.match(/public\.has_role\(auth\.uid\(\), 'admin'\)/g) ?? [];
    // Policy USING + WITH CHECK, plus the re-check inside record_catalog_price.
    expect(adminChecks.length).toBeGreaterThanOrEqual(3);
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });

  it("wires no supplier feed, no scraping and no scheduled job — prices are owner-recorded", () => {
    expect(migration).not.toMatch(/cron\.schedule/);
    expect(migration).not.toMatch(/https?:\/\//);
    expect(migration).not.toMatch(/api[_ ]?key/i);
  });
});
