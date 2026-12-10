import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0122_gocardless_partner.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("gocardless partner migration 0122", () => {
  it("registers migration 0122 after 0121 and bumps the replay counts to 122", () => {
    const entry = journal.entries.find(
      (item: { tag: string }) => item.tag === "0122_gocardless_partner",
    );
    const previous = journal.entries.find(
      (item: { tag: string }) => item.tag === "0121_stripe_connect_accounts_v2",
    );
    expect(entry).toBeDefined();
    expect(previous).toBeDefined();
    expect(entry.idx).toBe(previous.idx + 1);
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(122);
    expect(replayWorkflow).toContain("journal.entries.length !== 122");
    expect(replayWorkflow).toContain("Expected 122 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 122");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 122",
    );
    expect(replayWorkflow).toContain("Verify GoCardless partner tables (0122)");
  });

  it("creates the connected-account record keyed by company and environment", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_company_gocardless_accounts/);
    expect(migration).toMatch(/REFERENCES public\.crm_companies\(id\) ON DELETE CASCADE/);
    expect(migration).toMatch(/environment IN \('sandbox', 'live'\)/);
    expect(migration).toMatch(/PRIMARY KEY \(company_id, environment\)/);
    expect(migration).toMatch(/gocardless_organisation_id text UNIQUE/);
    expect(migration).toMatch(/connect_method IN \('oauth', 'token'\)/);
    expect(migration).toMatch(/verification_status text/);
    expect(migration).toMatch(/disconnected_at timestamptz/);
  });

  it("stores no credential on the accounts table — tokens live in the credential store", () => {
    const accountsBlock = migration.slice(
      migration.indexOf("crm_company_gocardless_accounts"),
      migration.indexOf("crm_platform_gc_billing"),
    );
    expect(accountsBlock).not.toMatch(
      /(api_key|access_token|secret|password)\s+(text|varchar|uuid)/i,
    );
  });

  it("creates the platform billing link table keyed by company and environment", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_platform_gc_billing/);
    expect(migration).toMatch(/gocardless_customer_id text/);
    expect(migration).toMatch(/gocardless_mandate_id text/);
    expect(migration).toMatch(/gocardless_subscription_id text/);
    expect(migration).toMatch(/mandate_status text/);
  });

  it("creates the webhook dedupe ledger, service-role only", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_gocardless_webhook_events/);
    expect(migration).toMatch(/event_id text PRIMARY KEY/);
    expect(migration).toMatch(
      /ALTER TABLE public\.crm_gocardless_webhook_events ENABLE ROW LEVEL SECURITY/,
    );
    expect(migration).toMatch(/GRANT ALL ON public\.crm_gocardless_webhook_events TO service_role/);
    expect(migration).not.toMatch(
      /GRANT SELECT ON public\.crm_gocardless_webhook_events TO authenticated/,
    );
  });

  it("scopes member reads to the row's own company, service-role writes only", () => {
    expect(migration).toMatch(
      /ALTER TABLE public\.crm_company_gocardless_accounts ENABLE ROW LEVEL SECURITY/,
    );
    expect(migration).toMatch(
      /ALTER TABLE public\.crm_platform_gc_billing ENABLE ROW LEVEL SECURITY/,
    );
    expect(migration).toMatch(/is_crm_company_member\(company_id\)/);
    expect(migration).toMatch(
      /GRANT SELECT ON public\.crm_company_gocardless_accounts TO authenticated/,
    );
    expect(migration).toMatch(/GRANT SELECT ON public\.crm_platform_gc_billing TO authenticated/);
    expect(migration).toMatch(
      /GRANT ALL ON public\.crm_company_gocardless_accounts TO service_role/,
    );
    expect(migration).toMatch(/GRANT ALL ON public\.crm_platform_gc_billing TO service_role/);
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });
});
