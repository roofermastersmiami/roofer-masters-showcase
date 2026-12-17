import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0126_tenant_isolation_sweep.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);
const matrixSql = readFileSync(
  resolve(process.cwd(), "scripts/test-company-isolation-matrix.sql"),
  "utf8",
);
const baselineScript = readFileSync(
  resolve(process.cwd(), "scripts/establish-production-migration-baseline.mjs"),
  "utf8",
);
const types = readFileSync(resolve(process.cwd(), "src/integrations/supabase/types.ts"), "utf8");

// Every public table belongs to exactly one isolation class. A new
// table added to the schema fails this test until it is classified —
// and, if it is company-scoped, swept by the SQL matrix.
const COMPANY_SWEPT = [
  "leads",
  "crm_customers",
  "crm_properties",
  "lead_messages",
  "appointments",
  "receptionist_logs",
  "client_portal_links",
  "roof_report_orders",
  "crm_drawing_samples",
  "roof_drawings",
  "roof_jobs",
  "job_change_orders",
  "proposals",
  "proposal_shares",
  "proposal_share_views",
  "crm_invoices",
  "invoice_payments",
  "invoice_checkouts",
  "crm_invoice_installments",
  "invoice_refunds",
  "crm_invoice_email_events",
  "invoice_project_links",
  "homeowner_portal_links",
  "homeowner_portal_views",
  "crm_neighbor_campaigns",
  "crm_neighbor_email_events",
  "crm_storm_events",
  "crm_storm_followups",
  "crm_storm_email_events",
  "roof_permit_applications",
  "roof_permit_inspections",
  "roof_permit_noc_tracking",
  "roof_permit_affidavit_tracking",
  "roof_product_approvals",
  "roof_referee_checks",
  "crm_suggestion_votes",
  "pdf_signature_requests",
  "pdf_sign_templates",
  "crm_activity",
  "crm_company_branding",
  "crm_company_financing_settings",
  "crm_company_gocardless_accounts",
  "crm_company_onboarding_steps",
  "crm_company_payment_settings",
  "crm_company_permit_settings",
  "crm_company_profiles",
  "crm_company_stripe_accounts",
  "crm_company_subscriptions",
  "crm_data_exports",
  "crm_expenses",
  "crm_notifications",
  "crm_platform_gc_billing",
  "crm_tasks",
  "permit_audit_log",
  "permit_jurisdictions",
  "proposal_templates",
  "roof_assemblies",
  "roof_estimates",
  "crm_company_memberships",
  "crm_companies",
  "crm_user_preferences",
  "user_roles",
];

// No client grants at all: service-role only, asserted denied for both
// companies in the SQL matrix.
const SERVICE_ONLY = [
  "crm_company_payment_credentials",
  "crm_gocardless_webhook_events",
  "crm_export_settings",
  "roof_finisher_settings",
  "roof_referee_usage",
];

// Platform-wide by design (see data-export EXPORT_EXCLUSIONS and
// migration 0126's header): no company scope exists to sweep. Their
// behaviour is probed and reported in the SQL matrix instead.
const PLATFORM_SHARED = [
  "crm_subscription_plans",
  "site_content",
  "instant_roof_rates",
  "roof_cost_catalog",
  "roof_cost_catalog_price_history",
  "crm_suggestions",
];

describe("tenant isolation sweep migration 0126", () => {
  it("registers migration 0126 after 0125 and bumps the replay counts to 126", () => {
    const entry = journal.entries.find(
      (item: { tag: string }) => item.tag === "0126_tenant_isolation_sweep",
    );
    const previous = journal.entries.find(
      (item: { tag: string }) => item.tag === "0125_drop_owner_role_trigger",
    );
    expect(entry).toBeDefined();
    expect(previous).toBeDefined();
    expect(entry.idx).toBe(previous.idx + 1);
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(127);
    expect(replayWorkflow).toContain("journal.entries.length !== 127");
    expect(replayWorkflow).toContain("Expected 127 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 127");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 127",
    );
  });

  it("drops every legacy global-role policy on the leaked surfaces", () => {
    for (const name of [
      "CRM staff manage appointments",
      "CRM staff read receptionist logs",
      "CRM staff manage PDF signing templates",
      "CRM staff read PDF templates",
      "CRM staff upload PDF templates",
      "CRM staff update PDF templates",
      "CRM staff delete PDF templates",
      "Production manager roof report files",
    ]) {
      expect(migration).toContain(`DROP POLICY IF EXISTS "${name}"`);
    }
  });

  it("creates the company-scoped replacement policies", () => {
    for (const name of [
      "Company staff manage appointments",
      "Company staff read receptionist logs",
      "Company members read PDF sign templates",
      "Company members create PDF sign templates",
      "Company members update PDF sign templates",
      "Company members delete PDF sign templates",
    ]) {
      expect(migration).toContain(`CREATE POLICY "${name}"`);
    }
    // Appointments scope through their lead's company, templates
    // through the creator's company memberships.
    expect(migration).toContain("public.is_crm_company_admin(l.company_id)");
    expect(migration).toContain("theirs.user_id = pdf_sign_templates.created_by");
  });

  it("changes policies only — no data statements, no grant changes", () => {
    expect(migration).not.toMatch(/^\s*(INSERT INTO|UPDATE public|DELETE FROM)/m);
    expect(migration).not.toMatch(/^\s*(GRANT|REVOKE)\s/m);
  });

  it("extends the production baseline legacy-policy audit to the fixed tables", () => {
    for (const table of ["appointments", "receptionist_logs", "pdf_sign_templates"]) {
      expect(baselineScript).toContain(`'${table}'`);
    }
  });
});

describe("two-company isolation matrix", () => {
  it("is wired into the migration replay workflow", () => {
    expect(replayWorkflow).toContain("Verify two-company isolation matrix (0126)");
    expect(replayWorkflow).toContain("scripts/test-company-isolation-matrix.sql");
  });

  it("classifies every table in the generated types exactly once", () => {
    // The generated types are a partial generation (36 of the 73 public
    // tables), so they are a floor, not the inventory: every table they
    // name must be classified. The full inventory is enforced against
    // the live catalog inside the SQL matrix itself (Part 3).
    const typeTables = [...types.matchAll(/^      (\w+): \{\n        Row: \{/gm)].map(
      (match) => match[1],
    );
    expect(typeTables.length).toBeGreaterThan(0);
    const classified = [...COMPANY_SWEPT, ...SERVICE_ONLY, ...PLATFORM_SHARED];
    expect(new Set(classified).size).toBe(classified.length);
    for (const table of typeTables) {
      expect(classified, `types table ${table} must be classified`).toContain(table);
    }
  });

  it("keeps the TS classification in lockstep with the SQL matrix", () => {
    const cfgBlock = matrixSql.match(/INSERT INTO matrix_cfg \(tbl, pred\) VALUES([\s\S]*?);/);
    expect(cfgBlock).not.toBeNull();
    const cfgTables = [...(cfgBlock?.[1] ?? "").matchAll(/\('(\w+)',/g)].map((m) => m[1]);
    expect([...cfgTables].sort()).toEqual([...COMPANY_SWEPT].sort());

    const specialBlock = matrixSql.match(
      /INSERT INTO matrix_special \(tbl, class\) VALUES([\s\S]*?);/,
    );
    expect(specialBlock).not.toBeNull();
    const special = [...(specialBlock?.[1] ?? "").matchAll(/\('(\w+)', '(\w[\w-]*)'\)/g)].map(
      (m) => ({ tbl: m[1], cls: m[2] }),
    );
    expect(
      special
        .filter((s) => s.cls === "service-only")
        .map((s) => s.tbl)
        .sort(),
    ).toEqual([...SERVICE_ONLY].sort());
    expect(
      special
        .filter((s) => s.cls === "platform-shared")
        .map((s) => s.tbl)
        .sort(),
    ).toEqual([...PLATFORM_SHARED].sort());
  });

  it("sweeps every company-scoped table in the SQL matrix", () => {
    for (const table of COMPANY_SWEPT) {
      expect(matrixSql).toContain(`('${table}',`);
    }
    for (const table of SERVICE_ONLY) {
      expect(matrixSql).toContain(`'${table}'`);
    }
  });

  it("covers every storage bucket family", () => {
    for (const bucket of [
      "crm-company-branding",
      "crm-data-exports",
      "permit-documents",
      "signed-contracts",
      "pdf-signature-documents",
      "roof-job-photos",
      "roofing-proposals",
    ]) {
      expect(matrixSql).toContain(bucket);
    }
    // The impersonated attacker is company B's owner, who holds the
    // legacy global 'admin' role exactly as production signup leaves
    // every tenant owner.
    expect(matrixSql).toContain("matrix-owner-b@example.test");
    expect(matrixSql).toContain("'e0000000-0000-4000-8000-0000000000b2', 'admin'");
  });

  it("asserts the Stage BV catalog gate instead of reporting it as a finding", () => {
    // Stage BU recorded the shared catalog's tenant-writability as a
    // FINDING; Stage BV gated the writes (migration 0127), so the
    // matrix now hard-asserts refusal for the tenant and preserved
    // access for the platform owner.
    expect(matrixSql).not.toContain("platform-shared integrity exposure");
    for (const probe of [
      "tenant owner can still read the shared cost catalog",
      "tenant owner cannot edit the shared cost catalog",
      "tenant owner cannot add to the shared cost catalog",
      "tenant owner cannot delete from the shared cost catalog",
      "tenant owner cannot add catalog price history",
      "record_catalog_price refused a non-platform caller",
      "tenant owner cannot edit shared instant rates",
      "tenant owner cannot delete shared instant rates",
      "platform owner can still edit the shared catalog",
      "platform owner can still edit shared instant rates",
      "platform owner can still record catalog prices",
    ]) {
      expect(matrixSql).toContain(probe);
    }
    // The catalog tables stay classified platform-shared: the gate
    // changes who may write them, not what they are.
    expect(PLATFORM_SHARED).toContain("roof_cost_catalog");
    expect(PLATFORM_SHARED).toContain("roof_cost_catalog_price_history");
    expect(PLATFORM_SHARED).toContain("instant_roof_rates");
  });
});
