import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Billing-not-live guard: the signup/billing surfaces built for deploy
 * readiness must never grow a payment path by accident. Customer invoice
 * checkout lives in the invoice payment files (Stripe through the shared
 * gateway) and is a different thing entirely — these are the PLATFORM
 * subscription surfaces, and they collect nothing.
 */
const surfaces = {
  "src/lib/subscription.ts": readFileSync(
    resolve(process.cwd(), "src/lib/subscription.ts"),
    "utf8",
  ),
  "src/components/dashboard/Billing.tsx": readFileSync(
    resolve(process.cwd(), "src/components/dashboard/Billing.tsx"),
    "utf8",
  ),
  "src/components/dashboard/Onboarding.tsx": readFileSync(
    resolve(process.cwd(), "src/components/dashboard/Onboarding.tsx"),
    "utf8",
  ),
};

describe("platform billing surfaces charge nothing", () => {
  it("no surface imports Stripe, a checkout session, or a payment-method API", () => {
    for (const [path, source] of Object.entries(surfaces)) {
      const lower = source.toLowerCase();
      expect(lower, path).not.toContain("stripe");
      expect(lower, path).not.toContain("paymentmethod");
      expect(lower, path).not.toContain("payment_method");
      expect(lower, path).not.toContain("createcheckoutsession");
      expect(lower, path).not.toContain("checkout.session");
      expect(lower, path).not.toContain("sessions.create");
    }
  });

  it("the billing flag is off and the page carries the honest not-live notice", () => {
    expect(surfaces["src/lib/subscription.ts"]).toContain("export const BILLING_LIVE = false");
    expect(surfaces["src/lib/subscription.ts"]).toContain(
      "Billing isn't turned on yet — you're not being charged.",
    );
    expect(surfaces["src/components/dashboard/Billing.tsx"]).toContain("BILLING_NOT_LIVE_NOTICE");
    expect(surfaces["src/components/dashboard/Billing.tsx"]).toContain("no card on file");
  });

  it("the signup form creates the workspace through the atomic RPC only", () => {
    const onboarding = surfaces["src/components/dashboard/Onboarding.tsx"];
    expect(onboarding).toContain('db.rpc("create_crm_company_with_setup"');
    // The browser never writes memberships, subscriptions or roles directly.
    expect(onboarding).not.toMatch(/\.from\("crm_company_memberships"\)\s*\.insert/);
    expect(onboarding).not.toMatch(/\.from\("crm_company_subscriptions"\)\s*\.(insert|update)/);
    expect(onboarding).not.toMatch(/\.from\("user_roles"\)\s*\.(insert|update)/);
  });
});
