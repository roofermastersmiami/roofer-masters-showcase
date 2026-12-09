import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0117_financing_settings.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
) as { entries: { idx: number; tag: string; when: number }[] };
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("financing settings migration 0117", () => {
  it("registers migration 0117 after 0116 and bumps the replay counts to 121", () => {
    const entry = journal.entries.find((item) => item.idx === 116);
    const previous = journal.entries.find((item) => item.idx === 115);
    expect(entry).toMatchObject({ idx: 116, tag: "0117_financing_settings" });
    expect(previous).toMatchObject({ idx: 115, tag: "0116_product_suggestions" });
    expect(entry!.when).toBeGreaterThan(previous!.when);
    expect(journal.entries).toHaveLength(121);
    expect(replayWorkflow).toContain("journal.entries.length !== 121");
    expect(replayWorkflow).toContain("Expected 121 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 121");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 121",
    );
    expect(replayWorkflow).toContain("Verify company financing settings (0117)");
  });

  it("creates one settings row per company with the two display fields", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_company_financing_settings/);
    expect(migration).toMatch(
      /company_id uuid PRIMARY KEY\s+REFERENCES public\.crm_companies\(id\)/,
    );
    expect(migration).toMatch(/lender_name text/);
    expect(migration).toMatch(/char_length\(btrim\(lender_name\)\) BETWEEN 1 AND 120/);
    expect(migration).toMatch(/terms_text text/);
    expect(migration).toMatch(/char_length\(btrim\(terms_text\)\) BETWEEN 1 AND 500/);
    // No backfill: a missing row is the unconfigured state.
    expect(migration).not.toMatch(/INSERT INTO public\.crm_company_financing_settings/);
  });

  it("keeps the table company-scoped: member reads, server writes, no anon", () => {
    expect(migration).toMatch(
      /ALTER TABLE public\.crm_company_financing_settings ENABLE ROW LEVEL SECURITY/,
    );
    expect(migration).toMatch(
      /ALTER TABLE public\.crm_company_financing_settings FORCE ROW LEVEL SECURITY/,
    );
    expect(migration).toMatch(
      /REVOKE ALL ON public\.crm_company_financing_settings FROM PUBLIC, anon/,
    );
    expect(migration).toMatch(
      /GRANT SELECT ON public\.crm_company_financing_settings TO authenticated/,
    );
    expect(migration).toMatch(
      /GRANT ALL ON public\.crm_company_financing_settings TO service_role/,
    );
    expect(migration).toMatch(
      /CREATE POLICY "Company members read their financing settings"\s+ON public\.crm_company_financing_settings FOR SELECT TO authenticated\s+USING \(public\.is_crm_company_member\(company_id\)\)/,
    );
    // Writes never come from the browser role.
    expect(migration).not.toMatch(/GRANT (INSERT|UPDATE|DELETE)[^;]*TO authenticated/);
    expect(migration).toContain("tenant-audit: reviewed");
    expect(migration).not.toMatch(/cron\.schedule/);
  });
});
