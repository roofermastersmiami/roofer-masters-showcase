import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0109_homeowner_portal.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);
const functionsSource = readFileSync(
  resolve(process.cwd(), "src/lib/homeowner-portal.functions.ts"),
  "utf8",
);
const routeSource = readFileSync(
  resolve(process.cwd(), "src/routes/job-portal.$token.tsx"),
  "utf8",
);

describe("homeowner portal migration 0109", () => {
  it("registers migration 0109 after 0108 and bumps the replay counts to 112", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 109);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 108);
    expect(entry).toMatchObject({ idx: 109, tag: "0109_homeowner_portal" });
    expect(previous).toMatchObject({ idx: 108, tag: "0108_proposal_signing" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(112);
    expect(replayWorkflow).toContain("journal.entries.length !== 112");
    expect(replayWorkflow).toContain("applied_count <> 112");
    expect(replayWorkflow).toContain("Verify homeowner portal schema and per-job isolation (0109)");
  });

  it("creates per-job links and view tracking with company-scoped RLS and no anon access", () => {
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS public.homeowner_portal_links");
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS public.homeowner_portal_views");
    expect(migration).toMatch(/homeowner_portal_links ENABLE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/homeowner_portal_links FORCE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/homeowner_portal_views ENABLE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/homeowner_portal_views FORCE ROW LEVEL SECURITY/);
    expect(migration).toContain("REVOKE ALL ON public.homeowner_portal_links FROM PUBLIC, anon");
    expect(migration).toContain("REVOKE ALL ON public.homeowner_portal_views FROM PUBLIC, anon");
    expect(migration).toContain("public.is_crm_company_member(company_id)");
    expect(migration).toMatch(/tenant-audit: reviewed/);
    // Token discipline mirrors proposal shares / invoice links: uuid
    // capability token, unique, 90-day expiry, revocable.
    expect(migration).toMatch(/token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid\(\)/);
    expect(migration).toContain("interval '90 days'");
    expect(migration).toContain("revoked_at timestamptz");
    expect(migration).toContain("view_count integer NOT NULL DEFAULT 0");
  });

  it("keeps BILLING_LIVE off and touches no pricing catalog", () => {
    expect(migration).not.toMatch(/BILLING_LIVE/);
    expect(migration).not.toMatch(/crm_price|price_catalog|rate_card/i);
  });
});

describe("homeowner portal server scope discipline", () => {
  it("carries the tenant-audit note and resolves scope from the token only", () => {
    expect(functionsSource).toMatch(/tenant-audit: reviewed/);
    expect(functionsSource).toContain('.eq("token", data.token)');
    // The public input is the shared schema with no id fields at all.
    expect(functionsSource).toContain("homeownerPortalInput.parse(input)");
    // The negative check is scoped to the PUBLIC handler: the staff
    // create/revoke endpoints legitimately accept a job/link id from an
    // authenticated member (membership is verified server-side), but the
    // public portal read must never take scope ids from its input.
    const publicHandler = functionsSource.slice(
      functionsSource.indexOf("export const getHomeownerPortal"),
    );
    expect(publicHandler).not.toMatch(/data\.(jobId|companyId|invoiceId|leadId)/);
  });

  it("filters every portal read by the token-resolved job and company", () => {
    expect(functionsSource).toContain('.eq("id", scope.jobId)');
    expect(functionsSource).toContain('.eq("company_id", scope.companyId)');
    expect(functionsSource).toContain('.eq("job_id", scope.jobId)');
  });

  it("hands payments to the existing invoice link instead of building a second rail", () => {
    expect(routeSource).toContain('to="/invoice/$token"');
    expect(functionsSource).not.toMatch(/stripe|checkout/i);
  });
});
