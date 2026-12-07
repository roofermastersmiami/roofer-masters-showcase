import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/stripe.server", () => ({
  createStripeClient: () => ({
    paymentIntents: {
      retrieve: async (id: string) =>
        id === "pi_test_tap"
          ? { id, status: "succeeded", amount_received: 450_00, currency: "usd" }
          : { id, status: "requires_payment_method", amount_received: 0, currency: "usd" },
    },
  }),
  getStripeErrorMessage: (error: unknown) =>
    error instanceof Error ? error.message : "Stripe error",
}));

describe("Stripe provider in-person payment read (phase 5)", () => {
  it("returns Stripe's own status and received amount for allocation", async () => {
    const { stripeInvoicePaymentProvider } = await import(
      "@/lib/payments/stripe-provider.server"
    );
    await expect(
      stripeInvoicePaymentProvider.retrieveInPersonPayment("pi_test_tap", "sandbox"),
    ).resolves.toEqual({ status: "succeeded", amountReceivedCents: 450_00, currency: "usd" });
    await expect(
      stripeInvoicePaymentProvider.retrieveInPersonPayment("pi_test_other", "sandbox"),
    ).resolves.toEqual({
      status: "requires_payment_method",
      amountReceivedCents: 0,
      currency: "usd",
    });
  });

  it("keeps tap-to-pay on the card provider in the catalog, never the bank rail", async () => {
    const { PAYMENT_PROVIDER_CATALOG } = await import("@/lib/payments/provider");
    expect(PAYMENT_PROVIDER_CATALOG.stripe.supportsTapToPay).toBe(true);
    expect(PAYMENT_PROVIDER_CATALOG.gocardless.supportsTapToPay).toBe(false);
  });
});
