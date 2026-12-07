import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0108_proposal_signing.sql"),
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
  resolve(process.cwd(), "src/lib/proposals.functions.ts"),
  "utf8",
);

describe("proposal signing migration 0108", () => {
  it("registers migration 0108 after 0107 and bumps the replay counts to 111", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 108);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 107);
    expect(entry).toMatchObject({ idx: 108, tag: "0108_proposal_signing" });
    expect(previous).toMatchObject({ idx: 107, tag: "0107_company_setup_slug" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(111);
    expect(replayWorkflow).toContain("journal.entries.length !== 111");
    expect(replayWorkflow).toContain("applied_count <> 111");
  });

  it("adds the proposal status column and the share audit/option/view columns additively", () => {
    expect(migration).toMatch(/ALTER TABLE public\.proposals\s+ADD COLUMN IF NOT EXISTS status/);
    for (const column of [
      "options",
      "document_hash",
      "signed_option_id",
      "signed_option_total_cents",
      "signature_method",
      "consent_at",
      "signer_ip",
      "signer_user_agent",
      "signed_file_path",
      "signature_voided_at",
      "first_viewed_at",
      "last_viewed_at",
      "view_count",
    ]) {
      expect(migration).toContain(`ADD COLUMN IF NOT EXISTS ${column}`);
    }
  });

  it("creates company-scoped view tracking with member-only reads and no anon access", () => {
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS public.proposal_share_views");
    expect(migration).toMatch(/proposal_share_views ENABLE ROW LEVEL SECURITY/);
    expect(migration).toMatch(/proposal_share_views FORCE ROW LEVEL SECURITY/);
    expect(migration).toContain("REVOKE ALL ON public.proposal_share_views FROM PUBLIC, anon");
    expect(migration).toContain("public.is_crm_company_member(company_id)");
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });

  it("enforces void-on-edit in a trigger, hardened like the other trigger functions", () => {
    expect(migration).toContain("CREATE OR REPLACE FUNCTION public.proposal_shares_void_on_edit()");
    expect(migration).toMatch(/OLD\.file_path IS DISTINCT FROM NEW\.file_path/);
    expect(migration).toMatch(/signed_at = NULL/);
    expect(migration).toMatch(/signature_voided_at = now\(\)/);
    expect(migration).toMatch(/NEW\.status := 'sent'/);
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.proposal_shares_void_on_edit\(\)\s+FROM PUBLIC, anon, authenticated, service_role/,
    );
    expect(migration).toContain("CREATE TRIGGER proposal_shares_void_on_edit");
  });

  it("proves voiding and cross-proposal isolation in the replay workflow", () => {
    expect(replayWorkflow).toContain(
      "Verify proposal signing schema and void-on-edit trigger (0108)",
    );
    expect(replayWorkflow).toContain("Editing proposal B voided proposal A signature");
    expect(replayWorkflow).toContain("Editing signed proposal A did not void its signature");
  });
});

describe("token isolation in the signing server functions", () => {
  it("resolves every public read/write from the presented token's own share row", () => {
    // The public endpoints never accept a proposal id from the caller:
    // the share is found by token, and the proposal is then loaded by
    // that share's proposal_id + company_id.
    expect(functionsSource).toContain('.eq("token", data.token)');
    expect(functionsSource).toMatch(
      /\.eq\("id", share\.proposal_id\)\s+\.eq\("company_id", share\.company_id\)/,
    );
    expect(functionsSource).not.toMatch(/getSharedProposal[\s\S]{0,400}proposalId/);
  });

  it("guards the signature write so a signed or revoked share cannot be re-signed", () => {
    expect(functionsSource).toContain('.is("signed_at", null)');
    expect(functionsSource).toContain('.is("revoked_at", null)');
    expect(functionsSource).toContain('.gt("expires_at", signedAt)');
  });

  it("moves the lead through the existing pipeline, never a parallel status", () => {
    expect(functionsSource).toContain('pipeline_stage: "contract_signed"');
    expect(functionsSource).not.toContain("docusign");
  });
});
