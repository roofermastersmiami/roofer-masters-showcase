import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0118_drawing_samples.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
) as { entries: { idx: number; tag: string; when: number }[] };
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("drawing samples migration 0118", () => {
  it("registers migration 0118 after 0117 and bumps the replay counts to 120", () => {
    const entry = journal.entries.find((item) => item.idx === 117);
    const previous = journal.entries.find((item) => item.idx === 116);
    expect(entry).toMatchObject({ idx: 117, tag: "0118_drawing_samples" });
    expect(previous).toMatchObject({ idx: 116, tag: "0117_financing_settings" });
    expect(entry!.when).toBeGreaterThan(previous!.when);
    expect(journal.entries).toHaveLength(120);
    expect(replayWorkflow).toContain("journal.entries.length !== 120");
    expect(replayWorkflow).toContain("Expected 120 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 120");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 120",
    );
    expect(replayWorkflow).toContain("Verify drawing samples (0118)");
  });

  it("creates the samples table linked to company, property and report", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_drawing_samples/);
    expect(migration).toMatch(/company_id uuid NOT NULL\s+REFERENCES public\.crm_companies\(id\)/);
    expect(migration).toMatch(
      /property_id uuid NOT NULL\s+REFERENCES public\.crm_properties\(id\)/,
    );
    expect(migration).toMatch(/report_order_id uuid\s+REFERENCES public\.roof_report_orders\(id\)/);
    expect(migration).toMatch(/source_drawing_id uuid\s+REFERENCES public\.roof_drawings\(id\)/);
    expect(migration).toMatch(/char_length\(btrim\(name\)\) BETWEEN 1 AND 120/);
    expect(migration).toMatch(/jsonb_typeof\(strokes\) = 'array'/);
    // Samples are separate artifacts: the migration never touches
    // the measured-drawing tables beyond foreign keys.
    expect(migration).not.toMatch(/UPDATE public\.roof_drawings/);
    expect(migration).not.toMatch(/INSERT INTO public\.roof_drawings/);
    expect(migration).not.toMatch(/UPDATE public\.roof_report_orders/);
  });

  it("keeps the table company-scoped: member reads, server writes, no anon", () => {
    expect(migration).toMatch(/ALTER TABLE public\.crm_drawing_samples ENABLE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/ALTER TABLE public\.crm_drawing_samples FORCE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/REVOKE ALL ON public\.crm_drawing_samples FROM PUBLIC, anon/);
    expect(migration).toMatch(/GRANT SELECT ON public\.crm_drawing_samples TO authenticated/);
    expect(migration).toMatch(/GRANT ALL ON public\.crm_drawing_samples TO service_role/);
    expect(migration).toMatch(
      /CREATE POLICY "Company members read their drawing samples"\s+ON public\.crm_drawing_samples FOR SELECT TO authenticated\s+USING \(public\.is_crm_company_member\(company_id\)\)/,
    );
    expect(migration).not.toMatch(/GRANT (INSERT|UPDATE|DELETE)[^;]*TO authenticated/);
    expect(migration).toContain("tenant-audit: reviewed");
    expect(migration).not.toMatch(/cron\.schedule/);
  });
});
