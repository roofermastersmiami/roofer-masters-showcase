import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The migration number is fixed at merge time (parallel workstreams take
// the intervening numbers); this test binds to whichever 00xx file carries
// the permit_completion tag.
const migrationsDir = resolve(process.cwd(), "drizzle/migrations");
const journal = JSON.parse(readFileSync(resolve(migrationsDir, "meta/_journal.json"), "utf8"));
const entry = journal.entries.find((item: { tag: string }) =>
  item.tag.endsWith("_permit_completion"),
);
const migration = entry ? readFileSync(resolve(migrationsDir, `${entry.tag}.sql`), "utf8") : "";

describe("permit completion migration", () => {
  it("is registered in the journal", () => {
    expect(entry, "a *_permit_completion migration must exist").toBeTruthy();
    expect(existsSync(resolve(migrationsDir, `${entry.tag}.sql`))).toBe(true);
  });

  it("creates shared + company jurisdiction records with forced RLS", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.permit_jurisdictions/);
    expect(migration).toMatch(/permit_jurisdictions[\s\S]*FORCE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/company_id IS NULL OR public\.is_crm_company_member\(company_id\)/);
    expect(migration).toMatch(/permit_jurisdictions_shared_code_idx/);
    expect(migration).toMatch(/permit_jurisdictions_company_code_idx/);
  });

  it("seeds only official portal URLs and leaves the rest null", () => {
    expect(migration).toContain(
      "https://www.miamidade.gov/global/economy/building/how-to-apply-for-permit.page",
    );
    expect(migration).toContain("https://www.broward.org/epermits/ParticipatingCities");
    expect(migration).toContain("https://www.monroecounty-fl.gov/onlinepermitting");
    // Unverified portals are NULL with an explanatory note, never invented.
    expect(migration).toMatch(/'Online portal not verified/);
  });

  it("widens the status pipeline to the ten stages plus terminal states", () => {
    for (const status of [
      "draft",
      "ready_to_submit",
      "submitted",
      "under_review",
      "corrections_needed",
      "issued",
      "dry_in_inspection",
      "in_progress_inspection",
      "final_inspection",
      "closed",
      "rejected",
      "expired",
      "cancelled",
    ]) {
      expect(migration).toContain(`'${status}'`);
    }
  });

  it("adds the application detail fields and company permit identity", () => {
    for (const column of [
      "jurisdiction_id",
      "roof_system",
      "underlayment",
      "attachment_method",
      "folio_number",
      "legal_description",
      "process_number",
      "contract_value_cents",
      "owner_name",
      "owner_email",
      "owner_phone",
      "owner_mailing_address",
      "corrections_note",
    ]) {
      expect(migration).toContain(column);
    }
    for (const column of [
      "company_legal_name",
      "company_address_line",
      "company_city",
      "company_state",
      "company_zip",
      "company_phone",
      "company_email",
    ]) {
      expect(migration).toContain(column);
    }
  });

  it("makes the audit log append-only and trigger-written", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.permit_audit_log/);
    expect(migration).toMatch(/permit_audit_log[\s\S]*FORCE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/permit_audit_log is append-only/);
    expect(migration).toMatch(/BEFORE UPDATE OR DELETE ON public\.permit_audit_log/);
    expect(migration).toMatch(/GRANT INSERT ON public\.permit_audit_log TO service_role/);
    expect(migration).not.toMatch(/GRANT (UPDATE|DELETE) ON public\.permit_audit_log/);
    // UPDATE rows must carry the before image.
    expect(migration).toMatch(
      /IF TG_OP IN \('UPDATE', 'DELETE'\) THEN\s+old_data := to_jsonb\(OLD\);/,
    );
    for (const table of [
      "roof_permit_applications",
      "roof_permit_inspections",
      "roof_permit_noc_tracking",
      "roof_product_approvals",
      "crm_company_permit_settings",
    ]) {
      expect(migration).toContain(`ON public.${table}`);
    }
  });

  it("adds the live-inspection uniqueness backstop", () => {
    expect(migration).toMatch(/roof_permit_inspections_application_type_live_idx/);
    expect(migration).toMatch(/WHERE scheduling_status <> 'cancelled'/);
  });
});
