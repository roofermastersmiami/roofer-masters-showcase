import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  resolve(process.cwd(), "drizzle/migrations/0102_payment_provider_layer.sql"),
  "utf8",
);
const journal = JSON.parse(
  readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8"),
);
const replayWorkflow = readFileSync(
  resolve(process.cwd(), ".github/workflows/permitting-migration-replay.yml"),
  "utf8",
);

describe("payment provider layer migration 0102", () => {
  it("registers migration 0102 after 0101 and bumps the replay counts to 113", () => {
    const entry = journal.entries.find((item: { idx: number }) => item.idx === 102);
    const previous = journal.entries.find((item: { idx: number }) => item.idx === 101);
    expect(entry).toMatchObject({ idx: 102, tag: "0102_payment_provider_layer" });
    expect(previous).toMatchObject({ idx: 101, tag: "0101_finisher_gate_refresh_inflight" });
    expect(entry.when).toBeGreaterThan(previous.when);
    expect(journal.entries).toHaveLength(113);
    expect(replayWorkflow).toContain("journal.entries.length !== 113");
    expect(replayWorkflow).toContain("Expected 113 journal entries");
    expect(replayWorkflow).toContain("applied_count <> 113");
    expect(replayWorkflow).toContain(
      "max(sequence_no) FROM public.migration_replay_history) <> 113",
    );
  });

  it("creates per-company payment settings with today's behavior as the default", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_company_payment_settings/);
    expect(migration).toMatch(/card_provider text NOT NULL DEFAULT 'stripe'/);
    expect(migration).toMatch(/card_enabled boolean NOT NULL DEFAULT true/);
    expect(migration).toMatch(/ach_provider text/);
    expect(migration).toMatch(/ach_enabled boolean NOT NULL DEFAULT false/);
    expect(migration).toMatch(/tap_to_pay_enabled boolean NOT NULL DEFAULT false/);
    expect(migration).toMatch(/INSERT INTO public\.crm_company_payment_settings \(company_id\)/);
    expect(migration).toMatch(/is_crm_company_member\(company_id\)/);
  });

  it("keeps the credential store server-side only — no browser grant or policy", () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.crm_company_payment_credentials/);
    expect(migration).toMatch(
      /REVOKE ALL ON public\.crm_company_payment_credentials FROM PUBLIC, anon, authenticated/,
    );
    expect(migration).not.toMatch(
      /GRANT (SELECT|INSERT|UPDATE|DELETE|ALL) ON public\.crm_company_payment_credentials TO authenticated/,
    );
    expect(migration).not.toMatch(/CREATE POLICY[^;]*ON public\.crm_company_payment_credentials/);
    expect(migration).toMatch(
      /GRANT ALL ON public\.crm_company_payment_credentials TO service_role/,
    );
    expect(migration).toMatch(/has_payment_credential/);
    expect(migration).toMatch(/tenant-audit: reviewed/);
  });

  it("touches no invoice, checkout or payment table — the live Stripe flow is unchanged", () => {
    expect(migration).not.toMatch(/ALTER TABLE public\.crm_invoices/);
    expect(migration).not.toMatch(/ALTER TABLE public\.invoice_checkouts/);
    expect(migration).not.toMatch(/ALTER TABLE public\.invoice_payments/);
    expect(migration).not.toMatch(/cron\.schedule/i);
  });
});
