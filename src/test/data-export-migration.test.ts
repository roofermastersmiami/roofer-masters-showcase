import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0095_nightly_data_export.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("nightly data export migration 0095", () => {
  it("registers migration 0095 after 0094 and bumps the replay counts to 116", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 95);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 94);
    expect(entry).toMatchObject({ idx: 95, tag: "0095_nightly_data_export" });
    expect(previous).toMatchObject({ idx: 94, tag: "0094_review_requests" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(116);
    expect(replayWorkflow).toContain("journal.entries.length !== 116");
    expect(replayWorkflow).toContain("Expected 116 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 116");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 116",
    );
  });

  it("creates the export history table, company-scoped and admin-read only", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_data_exports/);
    expect(migration).toMatch(/company_id uuid NOT NULL REFERENCES public\.crm_companies\(id\)/);
    expect(migration).toMatch(/ALTER TABLE public\.crm_data_exports ENABLE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/public\.is_crm_company_admin\(company_id\)/);
    // No write policy for authenticated users: the pipeline writes
    // through service_role only.
    expect(migration).not.toMatch(/ON public\.crm_data_exports\s+FOR (INSERT|UPDATE|DELETE)/);
  });

  it("keeps the export secret in a service-only settings table, the 0091 pattern", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_export_settings/);
    expect(migration).toMatch(/secret uuid NOT NULL DEFAULT gen_random_uuid\(\)/);
    expect(migration).toMatch(/ALTER TABLE public\.crm_export_settings ENABLE ROW LEVEL SECURITY/);
    expect(migration).toMatch(
      /REVOKE ALL ON TABLE public\.crm_export_settings FROM PUBLIC, anon, authenticated/,
    );
    expect(migration).toMatch(
      /INSERT INTO public\.crm_export_settings \(id\) VALUES \('default'\)/,
    );
  });

  it("creates the private bundle bucket with an own-company read policy", () => {
    expect(migration).toMatch(/'crm-data-exports', 'crm-data-exports', false/);
    expect(migration).toMatch(/bucket_id = 'crm-data-exports'/);
    expect(migration).toMatch(/split_part\(name, '\/', 1\)/);
    expect(migration).toMatch(/public\.is_crm_company_admin\(c\.id\)/);
  });

  it("adds the work-pending gate and grants it to postgres only", () => {
    expect(migration).toMatch(
      /CREATE OR REPLACE FUNCTION public\.crm_data_export_work_pending\(\)/,
    );
    expect(migration).toMatch(/RETURNS boolean/);
    expect(migration).toMatch(/STABLE/);
    expect(migration).toMatch(/status = 'ready'/);
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.crm_data_export_work_pending\(\) FROM PUBLIC, anon, authenticated, service_role/,
    );
    expect(migration).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.crm_data_export_work_pending\(\) TO postgres/,
    );
    // The gate watches the company's records, including the money
    // tables and the report orders a restore is built from.
    for (const table of [
      "leads",
      "crm_customers",
      "roof_jobs",
      "roof_report_orders",
      "crm_invoices",
    ]) {
      expect(migration).toContain(`FROM public.${table}`);
    }
    // crm_company_branding stays out of the SQL gate: in the
    // migration history it is keyed by owner_user_id, not
    // company_id, so referencing it would fail the replay.
    const gateBody = migration.slice(
      migration.indexOf("CREATE OR REPLACE FUNCTION public.crm_data_export_work_pending"),
    );
    expect(gateBody).not.toContain("crm_company_branding");
  });

  it("documents the nightly cron wiring instead of creating the job in SQL", () => {
    expect(migration).toContain("crm-nightly-data-export");
    expect(migration).toContain("15 7 * * *");
    expect(migration).toContain("/api/data-export");
    const uncommented = migration
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");
    expect(uncommented).not.toMatch(/cron\.schedule/);
    expect(uncommented).not.toMatch(/net\.http_post/);
  });
});
