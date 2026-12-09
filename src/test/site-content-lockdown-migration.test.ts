import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0120_site_content_write_lockdown.sql"),
  "utf8",
);
// The migration's header comment narrates the history (including policy
// names that must NOT appear as statements). Negative assertions run
// against the executable statements only, comments stripped.
const statements = migration
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n");
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
) as { entries: { idx: number; tag: string; when: number }[] };
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);
const legacyMigration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0000_roofer_masters_crm.sql"),
  "utf8",
);

describe("site content write lockdown migration 0120", () => {
  it("registers migration 0120 after 0119 and bumps the replay counts to 121", () => {
    const entry = journal.entries.find((item) => item.idx === 119);
    const previous = journal.entries.find((item) => item.idx === 118);
    expect(entry).toMatchObject({ idx: 119, tag: "0120_site_content_write_lockdown" });
    expect(previous).toMatchObject({ idx: 118, tag: "0119_plan_packaging_updates" });
    expect(entry!.when).toBeGreaterThan(previous!.when);
    expect(journal.entries).toHaveLength(121);
    expect(replayWorkflow).toContain("journal.entries.length !== 121");
    expect(replayWorkflow).toContain("Expected 121 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 121");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 121",
    );
    expect(replayWorkflow).toContain(
      "Verify site content write lockdown and lead message isolation (0120)",
    );
  });

  it("replaces the legacy global-role site_content write policies with the platform-owner gate", () => {
    expect(statements).toMatch(
      /DROP POLICY IF EXISTS "Owner can add site content" ON public\.site_content/,
    );
    expect(statements).toMatch(
      /DROP POLICY IF EXISTS "Owner can edit site content" ON public\.site_content/,
    );
    expect(statements).toMatch(
      /CREATE POLICY "Platform owner can add site content" ON public\.site_content\s+FOR INSERT TO authenticated\s+WITH CHECK \(EXISTS \(\s+SELECT 1 FROM public\.crm_companies c\s+WHERE c\.slug = 'roofer-masters'\s+AND public\.is_crm_company_admin\(c\.id\)\s+\)\)/,
    );
    expect(statements).toMatch(
      /CREATE POLICY "Platform owner can edit site content" ON public\.site_content\s+FOR UPDATE TO authenticated\s+USING \(EXISTS \(\s+SELECT 1 FROM public\.crm_companies c\s+WHERE c\.slug = 'roofer-masters'\s+AND public\.is_crm_company_admin\(c\.id\)\s+\)\)\s+WITH CHECK \(EXISTS \(/,
    );
    // The hole being closed: the dropped policies were gated on the
    // global legacy role that every self-serve signup now receives.
    expect(legacyMigration).toMatch(
      /CREATE POLICY "Owner can add site content"[\s\S]*?has_role\(auth\.uid\(\), 'admin'\)/,
    );
    // Public reads and grants are untouched: no statement drops the
    // public read policy, changes a grant, or opens a DELETE path.
    expect(statements).not.toMatch(/"Anyone can read site content"/);
    // Re-application is safe: the new policies are dropped before they
    // are created, so the production migration runner can replay 0120
    // over a database that already has it.
    expect(statements).toMatch(
      /DROP POLICY IF EXISTS "Platform owner can add site content" ON public\.site_content/,
    );
    expect(statements).toMatch(
      /DROP POLICY IF EXISTS "Platform owner can edit site content" ON public\.site_content/,
    );
    expect(statements).not.toMatch(/GRANT\s+(INSERT|UPDATE|DELETE)/);
    expect(statements).not.toMatch(/CREATE POLICY[^;]*FOR DELETE/);
    expect(migration).toContain("tenant-audit: reviewed");
    expect(migration).not.toMatch(/cron\.schedule/);
  });

  it("sweeps the legacy lead_messages policies so the 0065 company-scoped pair is the only client access", () => {
    expect(statements).toMatch(
      /DROP POLICY IF EXISTS "Owner can view messages" ON public\.lead_messages/,
    );
    expect(statements).toMatch(
      /DROP POLICY IF EXISTS "Owner can send replies" ON public\.lead_messages/,
    );
    expect(statements).toMatch(
      /DROP POLICY IF EXISTS "Owner can delete messages" ON public\.lead_messages/,
    );
    expect(statements).toMatch(
      /DROP POLICY IF EXISTS "Team messages read" ON public\.lead_messages/,
    );
    expect(statements).toMatch(
      /DROP POLICY IF EXISTS "Team messages reply" ON public\.lead_messages/,
    );
    // The company-scoped replacements are never dropped or recreated:
    // they stay exactly as migration 0065 defined them.
    expect(statements).not.toMatch(/Company office sales read lead messages/);
    expect(statements).not.toMatch(/Company office sales reply to lead messages/);
    expect(statements).not.toMatch(/CREATE POLICY[^;]*ON public\.lead_messages/);
  });

  it("leaves the plan catalog (crm_subscription_plans) completely untouched", () => {
    expect(statements).not.toMatch(/crm_subscription_plans/);
  });
});
