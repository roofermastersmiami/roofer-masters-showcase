import { describe, expect, it } from "vitest";
import {
  achRailAvailable,
  availableRails,
  defaultCompanyPaymentSettings,
  parseCompanyPaymentSettings,
  railBlocker,
  type CompanyPaymentSettings,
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
      /Card payments aren't connected/,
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
});
