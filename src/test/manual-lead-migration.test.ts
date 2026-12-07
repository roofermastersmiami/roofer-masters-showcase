import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { customerSchema } from "@/lib/crm-foundation";
import { LEAD_SOURCE_LABELS, LEAD_SOURCES, manualLeadSchema } from "@/lib/lead-schema";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0090_manual_lead_creation.sql"),
  "utf8",
);
const fixture = readFileSync(
  resolve(process.cwd(), "scripts/test-company-scoped-manual-lead.sql"),
  "utf8",
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);
const roofTestsWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/roof-tests.yml"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);

describe("manual lead creation migration", () => {
  it("registers migration 0090 after 0089 and bumps the replay counts to 108", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 90);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 89);
    expect(entry).toMatchObject({ idx: 90, tag: "0090_manual_lead_creation" });
    expect(entry!.when).toBeGreaterThan(previous!.when);
    expect(replayWorkflow).toContain("journal.entries.length !== 108");
    expect(replayWorkflow).toContain("Expected 108 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 108");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 108",
    );
    expect(replayWorkflow).toContain("Apply remaining 54 migrations");
  });

  it("extends the lead source enum and the shared labels together", () => {
    for (const source of ["referral", "door_knock", "phone_call", "website", "other"] as const) {
      expect(migration).toContain(`ADD VALUE IF NOT EXISTS '${source}'`);
      expect(LEAD_SOURCES).toContain(source);
      expect(LEAD_SOURCE_LABELS[source]).toBeTruthy();
    }
    expect(LEAD_SOURCE_LABELS).toMatchObject({
      referral: "Referral",
      door_knock: "Door knock",
      phone_call: "Phone call",
      website: "Website",
      other: "Other",
    });
  });

  it("creates the lead through the trigger fan-out, never a parallel customer/property insert", () => {
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.create_crm_lead\(/i);
    expect(migration).toContain("'owner-crm'");
    expect(migration).toMatch(/pg_advisory_xact_lock/i);
    expect(migration).toMatch(
      /INSERT INTO public\.leads\(company_id, name, phone, email, address/i,
    );
    expect(migration).not.toMatch(/INSERT INTO public\.crm_customers/i);
    expect(migration).not.toMatch(/INSERT INTO public\.crm_properties/i);
    expect(migration).toMatch(/INSERT INTO public\.roof_report_orders\(/i);
  });

  it("fails closed on authentication, membership, and role", () => {
    expect(migration).toMatch(/auth\.uid\(\) IS NULL/i);
    expect(migration).toMatch(/membership_count <> 1/i);
    expect(migration).toMatch(/actor_role NOT IN \('owner','admin','office','sales'\)/i);
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.create_crm_lead\(text,text,text,text,text,text,text,boolean\) FROM PUBLIC, anon, service_role/i,
    );
    expect(migration).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.create_crm_lead\(text,text,text,text,text,text,text,boolean\) TO authenticated/i,
    );
  });

  it("carries the optional customer property address into the source lead", () => {
    expect(migration).toMatch(/p_customer->>'property_address'/);
    expect(migration).toMatch(
      /nullif\(trim\(coalesce\(p_customer->>'property_address',''\)\),''\)/i,
    );
    const parsed = customerSchema.parse({
      name: "Walk In",
      phone: "",
      email: "",
      billing_address: "",
      property_address: "  123 Main Street, Miami, FL 33101  ",
      customer_type: "residential",
      notes: "",
    });
    expect(parsed.property_address).toBe("123 Main Street, Miami, FL 33101");
  });

  it("validates the manual lead form contract", () => {
    const parsed = manualLeadSchema.parse({
      name: "Test Person",
      phone: "",
      email: "",
      address: "123 Main Street, Miami, FL 33101",
      source: "referral",
    });
    expect(parsed).toMatchObject({ service: "", notes: "", start_measurement: true });
    expect(() =>
      manualLeadSchema.parse({
        name: "Test Person",
        phone: "",
        email: "",
        address: "123 Main Street, Miami, FL 33101",
        source: "yelp",
      }),
    ).toThrow();
  });

  it("runs the PostgreSQL fixture in CI and covers the creation paths", () => {
    expect(fixture).toContain("\\ir ../drizzle/migrations/0090_manual_lead_creation.sql");
    expect(fixture).toMatch(
      /Measurement-off lead did not create exactly one lead\/customer\/property/,
    );
    expect(fixture).toMatch(
      /Duplicate address did not reuse the existing lead\/customer\/property/,
    );
    expect(fixture).toMatch(
      /Customer property_address did not create the lead address and property/,
    );
    expect(roofTestsWorkflow).toContain("crm_manual_lead_test");
    expect(roofTestsWorkflow).toContain("scripts/test-company-scoped-manual-lead.sql");
  });
});
