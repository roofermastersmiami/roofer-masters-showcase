import { describe, expect, it } from "vitest";
import {
  achRailAvailable,
  applicationFeeCents,
  availableRails,
  defaultCompanyPaymentSettings,
  deriveStripeConnectState,
  directChargeParams,
  formatFeePercent,
  GOCARDLESS_CONNECT,
  parseCompanyPaymentSettings,
  parseGoCardlessAccessToken,
  railBlocker,
  STRIPE_CONNECT_STATES,
  STRIPE_REQUIREMENT_FALLBACK_LABEL,
  stripeRequirementLabel,
  stripeRequirementLabels,
  type CompanyPaymentSettings,
  type StripeConnectRecord,
} from "@/lib/payments/provider";

const COMPANY = "11111111-1111-4111-8111-111111111111";

function settings(overrides: Partial<CompanyPaymentSettings> = {}): CompanyPaymentSettings {
  return { ...defaultCompanyPaymentSettings(COMPANY), ...overrides };
}

describe("payment provider layer rules", () => {
  it("defaults reproduce today's live behavior: Stripe card on, no bank rail, no tap", () => {
    const parsed = parseCompanyPaymentSettings(null, COMPANY);
    expect(parsed).toEqual({
      companyId: COMPANY,
      cardProvider: "stripe",
      cardEnabled: true,
      achProvider: null,
      achEnabled: false,
      tapToPayEnabled: false,
    });
    expect(availableRails(parsed, { cardConnected: true, achConnected: false })).toEqual(["card"]);
  });

  it("parses a stored settings row and falls back on a malformed one", () => {
    const row = {
      company_id: COMPANY,
      card_provider: "stripe",
      card_enabled: false,
      ach_provider: "gocardless",
      ach_enabled: true,
      tap_to_pay_enabled: true,
    };
    expect(parseCompanyPaymentSettings(row, COMPANY)).toEqual({
      companyId: COMPANY,
      cardProvider: "stripe",
      cardEnabled: false,
      achProvider: "gocardless",
      achEnabled: true,
      tapToPayEnabled: true,
    });
    expect(parseCompanyPaymentSettings({ nope: true }, COMPANY)).toEqual(
      defaultCompanyPaymentSettings(COMPANY),
    );
  });

  it("never offers the bank rail on a settings flag alone — a connection is required", () => {
    const flagged = settings({ achProvider: "gocardless", achEnabled: true });
    expect(achRailAvailable(flagged, { cardConnected: true, achConnected: false })).toBe(false);
    expect(availableRails(flagged, { cardConnected: true, achConnected: false })).not.toContain(
      "ach",
    );
    expect(railBlocker("ach", flagged, { cardConnected: true, achConnected: false })).toMatch(
      /isn't connected yet/,
    );
    expect(achRailAvailable(flagged, { cardConnected: true, achConnected: true })).toBe(true);
    expect(railBlocker("ach", flagged, { cardConnected: true, achConnected: true })).toBeNull();
  });

  it("requires a chosen provider before the bank rail can be on at all", () => {
    const unchosen = settings({ achProvider: null, achEnabled: true });
    expect(achRailAvailable(unchosen, { cardConnected: true, achConnected: true })).toBe(false);
    expect(railBlocker("ach", unchosen, { cardConnected: true, achConnected: true })).toMatch(
      /No bank-payment provider/,
    );
  });

  it("tap to pay needs its switch, a supporting card provider and a connected card rail", () => {
    const on = settings({ tapToPayEnabled: true });
    expect(availableRails(on, { cardConnected: true, achConnected: false })).toContain(
      "tap_to_pay",
    );
    expect(availableRails(on, { cardConnected: false, achConnected: false })).not.toContain(
      "tap_to_pay",
    );
    expect(railBlocker("tap_to_pay", on, { cardConnected: false, achConnected: false })).toMatch(
      /aren't running yet/,
    );
    const off = settings({ tapToPayEnabled: false });
    expect(railBlocker("tap_to_pay", off, { cardConnected: true, achConnected: false })).toMatch(
      /switched off/,
    );
  });

  it("card rail disappears when switched off or disconnected", () => {
    expect(
      availableRails(settings({ cardEnabled: false }), {
        cardConnected: true,
        achConnected: false,
      }),
    ).toEqual([]);
    expect(availableRails(settings(), { cardConnected: false, achConnected: false })).toEqual([]);
  });

  it("card blocker tells the truth: the card rail is the platform gateway, nothing to connect", () => {
    expect(railBlocker("card", settings(), { cardConnected: false, achConnected: false })).toMatch(
      /platform's Stripe gateway/,
    );
    expect(
      railBlocker("card", settings(), { cardConnected: true, achConnected: false }),
    ).toBeNull();
  });
});

describe("GoCardless connect (own-account access token)", () => {
  it("points owners at GoCardless's working doors", () => {
    // The self-serve sign-up page dead-ends for US businesses
    // (verified Dec 8, 2026), so getting an account starts at
    // Contact Sales; the dashboards are for account holders.
    expect(GOCARDLESS_CONNECT.signUpUrl).toBe("https://gocardless.com/en-us/contact-sales");
    expect(GOCARDLESS_CONNECT.dashboardUrl).toBe("https://manage.gocardless.com");
    expect(GOCARDLESS_CONNECT.sandboxDashboardUrl).toBe("https://manage-sandbox.gocardless.com");
  });

  it("accepts a well-formed token for its environment, trimming paste noise", () => {
    expect(parseGoCardlessAccessToken("  live_abc123 \n", "live")).toEqual({
      ok: true,
      token: "live_abc123",
    });
    expect(parseGoCardlessAccessToken("sandbox_xyz789", "sandbox")).toEqual({
      ok: true,
      token: "sandbox_xyz789",
    });
  });

  it("catches the wrong-environment token before it is stored", () => {
    const sandboxInLive = parseGoCardlessAccessToken("sandbox_xyz789", "live");
    expect(sandboxInLive.ok).toBe(false);
    if (!sandboxInLive.ok) expect(sandboxInLive.error).toMatch(/sandbox \(test\) token/);
    const liveInSandbox = parseGoCardlessAccessToken("live_abc123", "sandbox");
    expect(liveInSandbox.ok).toBe(false);
    if (!liveInSandbox.ok) expect(liveInSandbox.error).toMatch(/live token/);
  });

  it("rejects empty, spaced and non-token pastes", () => {
    expect(parseGoCardlessAccessToken("   ", "live").ok).toBe(false);
    expect(parseGoCardlessAccessToken("live_abc 123", "live").ok).toBe(false);
    const noPrefix = parseGoCardlessAccessToken("abc123", "live");
    expect(noPrefix.ok).toBe(false);
    if (!noPrefix.ok) expect(noPrefix.error).toMatch(/starts with 'live_'/);
  });
});

describe("Stripe Connect", () => {
  const record = (overrides: Partial<StripeConnectRecord> = {}): StripeConnectRecord => ({
    stripeAccountId: "acct_123",
    accountType: "express",
    chargesEnabled: false,
    payoutsEnabled: false,
    detailsSubmitted: false,
    requirementsDue: [],
    disabledReason: null,
    ...overrides,
  });

  it("names the states the settings page can speak in, platform gateway first", () => {
    expect(STRIPE_CONNECT_STATES).toEqual([
      "platform_gateway",
      "not_connected",
      "onboarding",
      "pending_verification",
      "connected",
      "restricted",
    ]);
  });

  it("derives every state from Stripe's own report, never promoting one", () => {
    expect(deriveStripeConnectState(null, false)).toBe("platform_gateway");
    expect(deriveStripeConnectState(record({ chargesEnabled: true }), false)).toBe(
      "platform_gateway",
    );
    expect(deriveStripeConnectState(null, true)).toBe("not_connected");
    expect(deriveStripeConnectState(record(), true)).toBe("onboarding");
    expect(deriveStripeConnectState(record({ detailsSubmitted: true }), true)).toBe(
      "pending_verification",
    );
    expect(
      deriveStripeConnectState(
        record({ detailsSubmitted: true, requirementsDue: ["company.tax_id"] }),
        true,
      ),
    ).toBe("restricted");
    expect(
      deriveStripeConnectState(
        record({ detailsSubmitted: true, disabledReason: "requirements.past_due" }),
        true,
      ),
    ).toBe("restricted");
    expect(
      deriveStripeConnectState(
        record({ detailsSubmitted: true, chargesEnabled: true, payoutsEnabled: true }),
        true,
      ),
    ).toBe("connected");
  });

  it("computes the application fee in cents and treats bad rates as no fee", () => {
    expect(applicationFeeCents(3_000_000, 0)).toBe(0);
    expect(applicationFeeCents(3_000_000, 100)).toBe(30_000);
    expect(applicationFeeCents(10_001, 150)).toBe(150);
    expect(applicationFeeCents(3_000_000, -5)).toBe(0);
    expect(applicationFeeCents(3_000_000, Number.NaN)).toBe(0);
    expect(applicationFeeCents(3_000_000, 20_000)).toBe(0);
    expect(applicationFeeCents(0, 100)).toBe(0);
  });

  it("formats the fee for display", () => {
    expect(formatFeePercent(100)).toBe("1%");
    expect(formatFeePercent(150)).toBe("1.5%");
    expect(formatFeePercent(25)).toBe("0.25%");
    expect(formatFeePercent(275)).toBe("2.75%");
  });

  it("routes direct charges only to charges-enabled accounts, on their own account", () => {
    expect(directChargeParams(null, 100_000, 100)).toBeNull();
    expect(directChargeParams(record(), 100_000, 100)).toBeNull();
    expect(directChargeParams(record({ chargesEnabled: true }), 100_000, 0)).toEqual({
      stripeAccountId: "acct_123",
    });
    expect(directChargeParams(record({ chargesEnabled: true }), 100_000, 250)).toEqual({
      stripeAccountId: "acct_123",
      applicationFeeAmount: 2_500,
    });
    // A direct charge is identified by the account it is created
    // on — never by a transfer destination.
    const params = directChargeParams(record({ chargesEnabled: true }), 100_000, 250);
    expect(params).not.toHaveProperty("transferDestination");
    expect(params).not.toHaveProperty("transfer_data");
  });

  it("labels Stripe requirements in plain language, de-duplicated", () => {
    expect(stripeRequirementLabel("company.tax_id")).toBe("Your business tax ID (EIN)");
    expect(stripeRequirementLabel("individual.address.line1")).toBe("Your home address");
    expect(stripeRequirementLabel("company.address.city")).toBe("Your business address");
    expect(stripeRequirementLabel("external_account")).toMatch(/bank account/);
    expect(stripeRequirementLabel("something.unmapped")).toBe(STRIPE_REQUIREMENT_FALLBACK_LABEL);
    expect(
      stripeRequirementLabels(["individual.dob.day", "individual.dob.year", "company.tax_id"]),
    ).toEqual(["Your date of birth", "Your business tax ID (EIN)"]);
  });

  it("Connect changes nothing about rail availability by itself", () => {
    // Rail availability still keys off the platform gateway and the
    // GoCardless connection exactly as before; a connected account
    // changes where card money settles, not whether cards run.
    expect(availableRails(settings(), { cardConnected: true, achConnected: false })).toEqual([
      "card",
    ]);
    expect(availableRails(settings(), { cardConnected: false, achConnected: false })).toEqual([]);
  });
});
