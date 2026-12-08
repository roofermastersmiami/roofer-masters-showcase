import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0100_signup_onboarding_billing.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("signup/onboarding/billing migration 0100", () => {
  it("registers migration 0100 after 0099 and bumps the replay counts to 114", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 100);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 99);
    expect(entry).toMatchObject({ idx: 100, tag: "0100_signup_onboarding_billing" });
    expect(previous).toMatchObject({ idx: 99, tag: "0099_google_referee" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(114);
    expect(replayWorkflow).toContain("journal.entries.length !== 113");
    expect(replayWorkflow).toContain("Expected 114 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 113");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 113",
    );
  });

  it("creates the plan catalog, subscription, profile and onboarding tables", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_subscription_plans/);
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_company_subscriptions/);
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_company_profiles/);
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_company_onboarding_steps/);
    expect(migration).toMatch(/'trialing', 'active', 'past_due', 'canceled'/);
    // Seeded proposed catalog (docs/subscription-pricing.md).
    expect(migration).toContain("('starter', 'Starter', 7900");
    expect(migration).toContain("('pro', 'Pro', 14900");
    expect(migration).toContain("('scale', 'Scale', 24900");
  });

  it("scopes every company row to membership: tenants read only their own company", () => {
    expect(migration).toMatch(
      /ON public\.crm_company_subscriptions FOR SELECT TO authenticated\s*\n\s*USING \(public\.is_crm_company_member\(company_id\)\)/,
    );
    expect(migration).toMatch(
      /ON public\.crm_company_profiles FOR SELECT TO authenticated\s*\n\s*USING \(public\.is_crm_company_member\(company_id\)\)/,
    );
    expect(migration).toMatch(
      /ON public\.crm_company_onboarding_steps FOR SELECT TO authenticated\s*\n\s*USING \(public\.is_crm_company_member\(company_id\)\)/,
    );
    expect(migration).toMatch(
      /ALTER TABLE public\.crm_company_subscriptions .* FORCE ROW LEVEL SECURITY/s,
    );
    expect(migration).toMatch(
      /ALTER TABLE public\.crm_company_profiles .* FORCE ROW LEVEL SECURITY/s,
    );
    expect(migration).toMatch(
      /ALTER TABLE public\.crm_company_onboarding_steps .* FORCE ROW LEVEL SECURITY/s,
    );
  });

  it("gives clients no write path to subscription state — billing can never be self-granted", () => {
    expect(migration).toContain(
      "GRANT SELECT ON public.crm_company_subscriptions TO authenticated",
    );
    expect(migration).not.toMatch(
      /GRANT (INSERT|UPDATE|DELETE)[^;]*crm_company_subscriptions[^;]*authenticated/,
    );
    expect(migration).not.toMatch(
      /CREATE POLICY[^;]*ON public\.crm_company_subscriptions FOR (INSERT|UPDATE|DELETE)/s,
    );
    expect(migration).toContain("GRANT ALL ON public.crm_company_subscriptions TO service_role");
  });

  it("the signup RPC creates an isolated tenant: company, owner membership, profile, trial subscription, owner role", () => {
    expect(migration).toMatch(/CREATE OR REPLACE FUNCTION public\.create_crm_company_with_setup\(/);
    expect(migration).toMatch(/INSERT INTO public\.crm_companies\(name, created_by\)/);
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
      /INSERT INTO public\.user_roles\(user_id, role\)\s*\n?\s*VALUES \(auth\.uid\(\), 'admin'\)/,
    );
    // One workspace per account on the self-serve path.
    expect(migration).toContain("This account already has a company workspace");
    // Existing companies get the same not-charging default.
    expect(migration).toMatch(
      /INSERT INTO public\.crm_company_subscriptions \(company_id, plan_id, status, trial_ends_at\)\s*\nSELECT id, 'pro', 'trialing', NULL/,
    );
  });

  it("contains no payment machinery at all", () => {
    // Prose in the header honestly says there is no checkout; these
    // assertions pin the machinery itself: no provider, no card fields.
    expect(migration.toLowerCase()).not.toContain("stripe");
    expect(migration.toLowerCase()).not.toContain("payment_method");
    expect(migration.toLowerCase()).not.toContain("card_number");
    expect(migration.toLowerCase()).not.toContain("billing_key");
    expect(migration.toLowerCase()).not.toContain("customer_id text");
  });
});
