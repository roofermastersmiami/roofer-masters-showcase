import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0124_branding_company_id.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);
const crmShell = readFileSync(
  resolve(process.cwd(), "src/components/dashboard/CrmShell.tsx"),
  "utf8",
);
const brandingLoader = readFileSync(
  resolve(process.cwd(), "src/lib/company-branding.server.ts"),
  "utf8",
);

describe("branding company_id migration 0124", () => {
  it("registers migration 0124 after 0123 and bumps the replay counts to 124", () => {
    const entry = journal.entries.find(
      (item: { tag: string }) => item.tag === "0124_branding_company_id",
    );
    const previous = journal.entries.find(
      (item: { tag: string }) => item.tag === "0123_plan_switch_pending_plan",
    );
    expect(entry).toBeDefined();
    expect(previous).toBeDefined();
    expect(entry.idx).toBe(previous.idx + 1);
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(126);
    expect(replayWorkflow).toContain("journal.entries.length !== 126");
    expect(replayWorkflow).toContain("Expected 126 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 126");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 126",
    );
    expect(replayWorkflow).toContain("Verify branding company_id (0124)");
  });

  it("adds company_id (and updated_by) only when missing, keyed to crm_companies", () => {
    expect(migration).toMatch(
      /ADD COLUMN IF NOT EXISTS company_id uuid REFERENCES public\.crm_companies\(id\) ON DELETE CASCADE/,
    );
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS updated_by uuid/);
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });

  it("backfills company_id from the row owner's membership, filling NULLs only", () => {
    // The company the owner owns (exactly one), else their only membership.
    expect(migration).toMatch(/m\.user_id = b\.owner_user_id AND m\.role = 'owner'/);
    expect(migration).toMatch(/SET company_id = \(/);
    // Every backfill update is restricted to rows not yet linked.
    const updates = migration.match(/UPDATE public\.crm_company_branding b/g) ?? [];
    expect(updates.length).toBeGreaterThanOrEqual(2);
    expect(migration).toMatch(/WHERE b\.company_id IS NULL/);
  });

  it("keeps one linked row per company so the upsert's unique key always lands", () => {
    // The newest update keeps the link; the older row is unlinked, not deleted.
    expect(migration).toMatch(/newer\.updated_at > b\.updated_at/);
    expect(migration).toMatch(
      /ADD CONSTRAINT crm_company_branding_company_id_key UNIQUE \(company_id\)/,
    );
  });

  it("lets the company-keyed upsert satisfy the legacy primary key on insert", () => {
    expect(migration).toMatch(/ALTER COLUMN owner_user_id SET DEFAULT auth\.uid\(\)/);
  });

  it("scopes the table by membership: members read, owner/admin members write", () => {
    expect(migration).toMatch(
      /CREATE POLICY "Company members read company branding"[\s\S]*?USING \(public\.is_crm_company_member\(company_id\)\)/,
    );
    expect(migration).toMatch(
      /CREATE POLICY "Company admins create company branding"[\s\S]*?WITH CHECK \(public\.is_crm_company_admin\(company_id\)\)/,
    );
    expect(migration).toMatch(
      /CREATE POLICY "Company admins update company branding"[\s\S]*?USING \(public\.is_crm_company_admin\(company_id\)\)[\s\S]*?WITH CHECK \(public\.is_crm_company_admin\(company_id\)\)/,
    );
    // The account-owner policies are replaced: left in place they would
    // pass on the defaulted owner_user_id for any company_id.
    for (const legacy of [
      "Account owners read their company branding",
      "Account owners create their company branding",
      "Account owners update their company branding",
    ]) {
      expect(migration).toContain(`DROP POLICY IF EXISTS "${legacy}"`);
    }
  });

  it("adds company-folder logo storage policies beside the legacy owner ones", () => {
    for (const policy of [
      "Company members read company logos",
      "Company admins upload company logos",
      "Company admins update company logos",
      "Company admins delete company logos",
    ]) {
      expect(migration).toContain(`CREATE POLICY "${policy}"`);
    }
    expect(migration).toMatch(/m\.company_id::text = \(storage\.foldername\(name\)\)\[1\]/);
    // The legacy owner-folder policies from 0038 are not dropped.
    expect(migration).not.toContain("Account owners read company logos");
  });

  it("drops no table, column or row — it is safe on the live-shaped database too", () => {
    expect(migration).not.toMatch(/DROP TABLE/);
    expect(migration).not.toMatch(/DROP COLUMN/);
    expect(migration).not.toMatch(/DELETE FROM/);
    expect(migration).not.toMatch(/TRUNCATE/);
  });

  it("matches the read/write path the code already uses", () => {
    // The shell and the customer-facing loader key branding by company_id;
    // the migration exists so a from-migrations database answers them.
    expect(crmShell).toContain('.eq("company_id", companyId)');
    expect(crmShell).toContain('onConflict: "company_id"');
    expect(brandingLoader).toContain('.eq("company_id", companyId)');
  });
});
