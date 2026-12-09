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

import { deriveStripeConnectState } from "@/lib/payments/provider";
import {
  stripeConnectRecordFromV2Account,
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
