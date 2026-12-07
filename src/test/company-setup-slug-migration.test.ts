import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0107_company_setup_slug.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("company setup slug fix migration 0107", () => {
  it("registers migration 0107 after 0106 and bumps the replay counts to 109", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 107);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 106);
    expect(entry).toMatchObject({ idx: 107, tag: "0107_company_setup_slug" });
    expect(previous).toMatchObject({ idx: 106, tag: "0106_terminal_payments" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(109);
    expect(replayWorkflow).toContain("journal.entries.length !== 109");
    expect(replayWorkflow).toContain("Expected 109 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 109");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 109",
    );
  });

  it("records the live slug column, backfills only missing slugs, and enforces NOT NULL", () => {
    expect(migration).toMatch(
      /ALTER TABLE public\.crm_companies ADD COLUMN IF NOT EXISTS slug text/,
    );
    expect(migration).toMatch(
      /SET slug = public\.generate_crm_company_slug\(name, id\)\s*\n\s*WHERE slug IS NULL OR btrim\(slug\) = ''/,
    );
    expect(migration).toMatch(
      /ALTER TABLE public\.crm_companies ALTER COLUMN slug SET NOT NULL/,
    );
  });

  it("derives slugs from the name plus a suffix taken from the company's own id", () => {
    expect(migration).toMatch(
      /CREATE OR REPLACE FUNCTION public\.generate_crm_company_slug\(/,
    );
    expect(migration).toMatch(/regexp_replace\(lower\(coalesce\(p_name, ''\)\), '\[\^a-z0-9\]\+'/);
    expect(migration).toMatch(/substr\(replace\(p_seed::text, '-', ''\), 1, 8\)/);
    expect(migration).toMatch(/'company'/);
    // The helper is a pure function: no SECURITY DEFINER, no data access.
    expect(migration).toMatch(/generate_crm_company_slug[\s\S]*?LANGUAGE sql IMMUTABLE/);
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.generate_crm_company_slug\(text, uuid\)\s*\n?\s*FROM PUBLIC, anon/,
    );
  });

  it("makes the signup RPC supply the slug while keeping every other 0100 write", () => {
    expect(migration).toMatch(
      /CREATE OR REPLACE FUNCTION public\.create_crm_company_with_setup\(/,
    );
    expect(migration).toMatch(
      /INSERT INTO public\.crm_companies\(id, name, slug, created_by\)/,
    );
    expect(migration).toMatch(
      /public\.generate_crm_company_slug\(normalized_name, company_uuid\)/,
    );
    expect(migration).toMatch(
      /INSERT INTO public\.crm_company_memberships\(company_id, user_id, role\)\s*\n?\s*VALUES \(company_uuid, auth\.uid\(\), 'owner'\)/,
    );
    expect(migration).toMatch(
      /INSERT INTO public\.crm_company_profiles\(company_id, phone, service_area\)/,
    );
    expect(migration).toMatch(
      /VALUES \(company_uuid, 'pro', 'trialing', now\(\) \+ interval '30 days'\)/,
    );
    expect(migration).toMatch(
      /INSERT INTO public\.crm_company_onboarding_steps\(company_id, step_key\)/,
    );
    expect(migration).toMatch(
      /INSERT INTO public\.user_roles\(user_id, role\)\s*\n?\s*VALUES \(auth\.uid\(\), 'admin'\)/,
    );
    // One workspace per account on the self-serve path, unchanged from 0100.
    expect(migration).toContain("This account already has a company workspace");
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });

  it("adds a fill-only-when-blank BEFORE INSERT trigger, hardened like 0069/0088", () => {
    expect(migration).toMatch(
      /CREATE OR REPLACE FUNCTION public\.crm_companies_fill_slug\(\)/,
    );
    expect(migration).toMatch(
      /IF NEW\.slug IS NULL OR btrim\(NEW\.slug\) = '' THEN/,
    );
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.crm_companies_fill_slug\(\)\s*\n?\s*FROM PUBLIC, anon, authenticated, service_role/,
    );
    expect(migration).toMatch(
      /CREATE TRIGGER crm_companies_fill_slug\s*\n?\s*BEFORE INSERT ON public\.crm_companies/,
    );
  });

  it("proves the RPC end-to-end in the replay workflow with two same-name signups", () => {
    expect(replayWorkflow).toContain("Verify self-serve company setup RPC end-to-end");
    expect(replayWorkflow).toContain(
      "public.create_crm_company_with_setup(\n            'Slug Replay Roofing Co'",
    );
    expect(replayWorkflow).toContain("Same-name signups must get distinct slugs");
  });
});
