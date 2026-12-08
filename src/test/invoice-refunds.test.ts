import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  refundableRemainingCents,
  refundedCents,
  validateRefundAmount,
} from "@/lib/invoice-refunds";

const refundCalls: unknown[] = [];
/** What the fake PaymentIntent carries: a destination when the
 * original charge was a Stripe Connect destination charge. */
const intentState = vi.hoisted(() => ({ transferDestination: null as string | null }));
vi.mock("@/lib/stripe.server", () => ({
  createStripeClient: () => ({
    checkout: {
      sessions: {
        retrieve: async (id: string) => ({
          id,
          payment_intent: "pi_test_123",
        }),
      },
    },
    paymentIntents: {
      retrieve: async (id: string) => ({
        id,
        transfer_data: intentState.transferDestination
          ? { destination: intentState.transferDestination }
          : null,
      }),
    },
    refunds: {
      create: async (params: unknown, options: unknown) => {
        refundCalls.push({ params, options });
        return { id: "re_test_123", status: "pending" };
      },
    },
  }),
  getStripeErrorMessage: (error: unknown) =>
    error instanceof Error ? error.message : "Stripe error",
}));

describe("refund arithmetic", () => {
  it("counts pending and succeeded refunds against the payment, never failed ones", () => {
    const refunds = [
      { amount_cents: 500_00, status: "succeeded" },
      { amount_cents: 200_00, status: "pending" },
      { amount_cents: 900_00, status: "failed" },
    ];
    expect(refundedCents(refunds)).toBe(700_00);
    expect(refundableRemainingCents(1000_00, refunds)).toBe(300_00);
    expect(refundableRemainingCents(100_00, refunds)).toBe(0);
  });

  it("validates amounts against the remaining balance", () => {
    expect(validateRefundAmount(100_00, 300_00)).toBeNull();
    expect(validateRefundAmount(0, 300_00)).toMatch(/greater than zero/);
    expect(validateRefundAmount(300_01, 300_00)).toMatch(/cannot exceed/);
    expect(validateRefundAmount(100_00, 0)).toMatch(/fully refunded/);
  });
});

describe("Stripe provider refund (phase 4)", () => {
  beforeEach(() => {
    refundCalls.length = 0;
    intentState.transferDestination = null;
  });

  it("refunds against the session's PaymentIntent with a stable idempotency key", async () => {
    const { stripeInvoicePaymentProvider } = await import("@/lib/payments/stripe-provider.server");
    const result = await stripeInvoicePaymentProvider.refundInvoicePayment({
      providerSessionId: "cs_test_123",
      environment: "sandbox",
      paymentId: "22222222-2222-4222-8222-222222222222",
      amountCents: 250_00,
      reason: "Customer request",
      totalRefundedAfterCents: 250_00,
    });
    expect(result).toEqual({ providerRefundId: "re_test_123", status: "pending" });
    expect(refundCalls).toHaveLength(1);
    expect(refundCalls[0]).toEqual({
      params: {
        payment_intent: "pi_test_123",
        amount: 250_00,
        metadata: { invoicePaymentId: "22222222-2222-4222-8222-222222222222" },
      },
      options: {
        idempotencyKey: "invoice-refund-22222222-2222-4222-8222-222222222222-25000",
      },
    });
  });

  it("reverses the transfer when the original charge was a Connect destination charge", async () => {
    intentState.transferDestination = "acct_connected_123";
    const { stripeInvoicePaymentProvider } = await import("@/lib/payments/stripe-provider.server");
    const result = await stripeInvoicePaymentProvider.refundInvoicePayment({
      providerSessionId: "cs_test_123",
      environment: "sandbox",
      paymentId: "22222222-2222-4222-8222-222222222222",
      amountCents: 250_00,
      reason: "Customer request",
      totalRefundedAfterCents: 250_00,
    });
    expect(result).toEqual({ providerRefundId: "re_test_123", status: "pending" });
    expect(refundCalls).toHaveLength(1);
    expect(refundCalls[0]).toMatchObject({
      params: { payment_intent: "pi_test_123", reverse_transfer: true },
    });
  });
});
