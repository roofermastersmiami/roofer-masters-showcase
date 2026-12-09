import { describe, expect, it, vi } from "vitest";

/**
 * Accounts v2 status mapping: the CRM stores ONE record shape
 * (migration 0113) no matter which Stripe API produced the account
 * object. These tests pin the v2 mapper (capability statuses +
 * requirement entries -> the stored flags) and the state machine
 * outcomes it feeds, including the two states Fredy hit live:
 * a brand-new account (owner still owes the hosted flow) and an
 * account Stripe is verifying. The v1 mapper stays covered by the
 * suites that exercise the webhook's snapshot objects.
 */

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => {
      throw new Error("database is not used by the mapper tests");
    },
    auth: { admin: { getUserById: async () => ({ data: { user: null } }) } },
  },
}));

import {
  deriveStripeConnectState,
  isStripeHostedUrl,
  isStripeRedirectUrl,
  urlHost,
  type StripeConnectRecord,
} from "@/lib/payments/provider";
import {
  stripeConnectRecordFromAccount,
  stripeConnectRecordFromV2Account,
  withStoredAccountType,
  type StripeV2AccountSnapshot,
} from "@/lib/payments/provider.server";

function v2Account(overrides: Partial<StripeV2AccountSnapshot>): StripeV2AccountSnapshot {
  return { id: "acct_v2_test", ...overrides };
}

function merchant(cardStatus: string | null, payoutsStatus: string | null) {
  return {
    configuration: {
      merchant: {
        capabilities: {
          card_payments: { status: cardStatus },
          stripe_balance: { payouts: { status: payoutsStatus } },
        },
      },
    },
  };
}

describe("stripeConnectRecordFromV2Account", () => {
  it("maps a fully active account to connected", () => {
    const record = stripeConnectRecordFromV2Account(
      v2Account({ ...merchant("active", "active"), requirements: { entries: [] } }),
    );
    expect(record).toEqual({
      stripeAccountId: "acct_v2_test",
      accountType: "v2",
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
      requirementsDue: [],
      disabledReason: null,
    });
    expect(deriveStripeConnectState(record, true)).toBe("connected");
  });

  it("maps a brand-new account (owner owes the flow) to onboarding", () => {
    const record = stripeConnectRecordFromV2Account(
      v2Account({
        ...merchant("restricted", "restricted"),
        requirements: {
          entries: [
            {
              description: "identity.company.name",
              awaiting_action_from: "user",
              minimum_deadline: { status: "currently_due" },
              errors: [],
            },
            {
              description: "identity.person.ssn_last_4",
              awaiting_action_from: "user",
              minimum_deadline: { status: "currently_due" },
              errors: [],
            },
          ],
        },
      }),
    );
    expect(record.chargesEnabled).toBe(false);
    expect(record.detailsSubmitted).toBe(false);
    expect(record.requirementsDue).toEqual(["identity.company.name", "identity.person.ssn_last_4"]);
    expect(deriveStripeConnectState(record, true)).toBe("onboarding");
  });

  it("ignores entries Stripe is acting on and eventually-due entries", () => {
    const record = stripeConnectRecordFromV2Account(
      v2Account({
        ...merchant("pending", "pending"),
        requirements: {
          entries: [
            {
              description: "identity.company.tax_id",
              awaiting_action_from: "stripe",
              minimum_deadline: { status: "currently_due" },
              errors: [],
            },
            {
              description: "identity.company.verification.document",
              awaiting_action_from: "user",
              minimum_deadline: { status: "eventually_due" },
              errors: [],
            },
          ],
        },
      }),
    );
    expect(record.requirementsDue).toEqual([]);
    expect(record.detailsSubmitted).toBe(true);
    expect(deriveStripeConnectState(record, true)).toBe("pending_verification");
  });

  it("treats a past-due requirement sent back with an error as submitted-but-restricted", () => {
    const record = stripeConnectRecordFromV2Account(
      v2Account({
        ...merchant("restricted", "active"),
        requirements: {
          entries: [
            {
              description: "identity.company.tax_id",
              awaiting_action_from: "user",
              minimum_deadline: { status: "past_due" },
              errors: [{ code: "invalid_tax_id" }],
            },
          ],
        },
      }),
    );
    expect(record.detailsSubmitted).toBe(true);
    expect(record.requirementsDue).toEqual(["identity.company.tax_id"]);
    expect(record.disabledReason).toBe("invalid_tax_id");
    expect(deriveStripeConnectState(record, true)).toBe("restricted");
  });

  it("marks a closed account disabled", () => {
    const record = stripeConnectRecordFromV2Account(
      v2Account({ closed: true, requirements: { entries: [] } }),
    );
    expect(record.chargesEnabled).toBe(false);
    expect(record.disabledReason).toBe("account_closed");
    expect(deriveStripeConnectState(record, true)).toBe("restricted");
  });

  it("survives an account object with no configuration included", () => {
    const record = stripeConnectRecordFromV2Account(v2Account({}));
    expect(record.chargesEnabled).toBe(false);
    expect(record.payoutsEnabled).toBe(false);
    expect(record.accountType).toBe("v2");
  });
});

describe("withStoredAccountType", () => {
  // The Dec 8, 2026 white-screen bug: account.updated for a v2
  // account arrives in the v1 shape, the v1 mapper labels it
  // "express", and saving that label rerouted the company to the
  // v1 link calls, which cannot serve its v2 account. The stored
  // record is the authority on the account's generation.
  const storedV2: StripeConnectRecord = {
    stripeAccountId: "acct_shared",
    accountType: "v2",
    chargesEnabled: false,
    payoutsEnabled: false,
    detailsSubmitted: false,
    requirementsDue: [],
    disabledReason: null,
  };

  it("keeps a v2 account v2 when a v1-shaped event is mapped over it", () => {
    const mapped = stripeConnectRecordFromAccount({
      id: "acct_shared",
      charges_enabled: false,
      payouts_enabled: false,
      details_submitted: false,
      requirements: { currently_due: ["business_type"], disabled_reason: null },
    });
    expect(mapped.accountType).toBe("express");
    const kept = withStoredAccountType(mapped, storedV2);
    expect(kept.accountType).toBe("v2");
    // Stripe's status fields are still adopted — only the
    // generation label is preserved.
    expect(kept.requirementsDue).toEqual(["business_type"]);
  });

  it("keeps a genuine express account express", () => {
    const mapped = stripeConnectRecordFromAccount({ id: "acct_shared" });
    const kept = withStoredAccountType(mapped, { ...storedV2, accountType: "express" });
    expect(kept.accountType).toBe("express");
  });

  it("never relabels a different account, and tolerates no stored record", () => {
    const mapped = stripeConnectRecordFromAccount({ id: "acct_other" });
    expect(withStoredAccountType(mapped, storedV2).accountType).toBe("express");
    expect(withStoredAccountType(mapped, null).accountType).toBe("express");
  });
});

describe("isStripeRedirectUrl", () => {
  it("accepts a real Stripe-hosted https URL", () => {
    expect(isStripeRedirectUrl("https://connect.stripe.com/setup/c/acct_test")).toBe(true);
    expect(isStripeRedirectUrl("https://dashboard.stripe.com/")).toBe(true);
  });

  it("rejects the values that used to strand the owner on a blank page", () => {
    expect(isStripeRedirectUrl(undefined)).toBe(false);
    expect(isStripeRedirectUrl(null)).toBe(false);
    expect(isStripeRedirectUrl("")).toBe(false);
    expect(isStripeRedirectUrl("   ")).toBe(false);
    expect(isStripeRedirectUrl("undefined")).toBe(false);
    expect(isStripeRedirectUrl("/stripe-connect/return")).toBe(false);
    expect(isStripeRedirectUrl("http://connect.stripe.com/setup")).toBe(false);
    expect(isStripeRedirectUrl(42)).toBe(false);
  });
});

describe("isStripeHostedUrl", () => {
  it("accepts the addresses Stripe serves Connect flows from", () => {
    expect(isStripeHostedUrl("https://connect.stripe.com/setup/c/acct_test/token")).toBe(true);
    expect(isStripeHostedUrl("https://dashboard.stripe.com/")).toBe(true);
    expect(isStripeHostedUrl("https://dashboard.stripe.com/acct_test")).toBe(true);
  });

  it("rejects the CRM's own domain — the link that met a CRM login wall in Safari", () => {
    // Fredy, Dec 8, 2026 (round 8): a handed-out link must never
    // resolve to the app itself; its pages demand a CRM session
    // the owner may not have in the browser he pastes it into.
    expect(
      isStripeHostedUrl("https://roofer-masters-crm.lovable.app/stripe-connect/refresh?env=live"),
    ).toBe(false);
    expect(
      isStripeHostedUrl("https://roofer-masters-crm.lovable.app/stripe-connect/return?env=sandbox"),
    ).toBe(false);
    expect(
      isStripeHostedUrl("https://connector-gateway.lovable.dev/stripe/v2/core/account_links"),
    ).toBe(false);
  });

  it("rejects lookalike hosts, subdomains and userinfo tricks", () => {
    expect(isStripeHostedUrl("https://connect.stripe.com.evil.example/setup")).toBe(false);
    expect(isStripeHostedUrl("https://evil-connect.stripe.com/setup")).toBe(false);
    expect(isStripeHostedUrl("https://connect.stripe.com@evil.example/setup")).toBe(false);
    expect(isStripeHostedUrl("https://stripe.com/setup")).toBe(false);
  });

  it("rejects everything isStripeRedirectUrl rejects", () => {
    expect(isStripeHostedUrl(undefined)).toBe(false);
    expect(isStripeHostedUrl(null)).toBe(false);
    expect(isStripeHostedUrl("")).toBe(false);
    expect(isStripeHostedUrl("http://connect.stripe.com/setup")).toBe(false);
    expect(isStripeHostedUrl("/stripe-connect/return")).toBe(false);
    expect(isStripeHostedUrl(42)).toBe(false);
  });
});

describe("urlHost", () => {
  it("names only the host — never the single-use token in the path", () => {
    expect(urlHost("https://connect.stripe.com/setup/c/acct_test/secret-token")).toBe(
      "connect.stripe.com",
    );
    expect(urlHost("https://roofer-masters-crm.lovable.app/stripe-connect/refresh?env=live")).toBe(
      "roofer-masters-crm.lovable.app",
    );
  });

  it("returns null for values that are not URLs", () => {
    expect(urlHost(undefined)).toBeNull();
    expect(urlHost("")).toBeNull();
    expect(urlHost("not a url")).toBeNull();
    expect(urlHost(42)).toBeNull();
  });
});
