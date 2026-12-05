import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The migration number is fixed at merge time (parallel workstreams take
// the intervening numbers); this test binds to whichever 00xx file carries
// the permit_documents_package tag.
const migrationsDir = resolve(process.cwd(), "drizzle/migrations");
const journal = JSON.parse(readFileSync(resolve(migrationsDir, "meta/_journal.json"), "utf8"));
const entry = journal.entries.find((item: { tag: string }) =>
  item.tag.endsWith("_permit_documents_package"),
);
const migration = entry ? readFileSync(resolve(migrationsDir, `${entry.tag}.sql`), "utf8") : "";

describe("permit documents package migration", () => {
  it("is registered in the journal", () => {
    expect(entry, "a *_permit_documents_package migration must exist").toBeTruthy();
    expect(existsSync(resolve(migrationsDir, `${entry.tag}.sql`))).toBe(true);
  });

  it("adds human-confirmed NOC signing dates without touching the recorded evidence guard", () => {
    expect(migration).toMatch(
      /ALTER TABLE public\.roof_permit_noc_tracking\s+ADD COLUMN IF NOT EXISTS signed_on date/,
    );
    expect(migration).toMatch(
      /ALTER TABLE public\.roof_permit_noc_tracking\s+ADD COLUMN IF NOT EXISTS notarized_on date/,
    );
    expect(migration).not.toMatch(/DROP CONSTRAINT[\s\S]*recorded_evidence_guard/);
  });

  it("creates affidavit tracking company-scoped with forced RLS", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.roof_permit_affidavit_tracking/);
    expect(migration).toMatch(/roof_permit_affidavit_tracking[\s\S]*FORCE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/public\.is_crm_company_member\(company_id\)/);
    expect(migration).toMatch(/public\.is_crm_company_admin\(company_id\)/);
    expect(migration).toMatch(/UNIQUE \(permit_application_id, company_id\)/);
    expect(migration).toMatch(
      /status IN \('not_prepared','prepared','signed','notarized','filed'\)/,
    );
  });

  it("wires the affidavit table into the append-only permit audit history", () => {
    expect(migration).toMatch(/roof_permit_affidavit_tracking_audit/);
    expect(migration).toMatch(/capture_permit_audit_log\(\)/);
  });
});
