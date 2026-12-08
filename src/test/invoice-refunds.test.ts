import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  refundableRemainingCents,
  refundedCents,
  validateRefundAmount,
} from "@/lib/invoice-refunds";

const refundCalls: unknown[] = [];
const sessionCalls: unknown[] = [];
const intentCalls: unknown[] = [];
/** The refund scenario under test: where the session lives, what
 * the company's connected-account record says, and what the fake
 * PaymentIntent carries (a transfer destination for a legacy
 * destination charge; an application fee for a direct charge that
 * took one). */
const state = vi.hoisted(() => ({
  connectAccountId: null as string | null,
  sessionLivesOn: "platform" as "platform" | "connected",
  transferDestination: null as string | null,
  applicationFeeAmount: null as number | null,
}));
vi.mock("@/lib/payments/provider.server", () => ({
  loadStripeConnectRecord: async () =>
    state.connectAccountId
      ? {
          stripeAccountId: state.connectAccountId,
          accountType: "express",
          chargesEnabled: true,
          payoutsEnabled: true,
          detailsSubmitted: true,
          requirementsDue: [],
          disabledReason: null,
        }
      : null,
  platformFeeBps: () => 0,
}));
vi.mock("@/lib/stripe.server", () => ({
  createStripeClient: () => ({
    checkout: {
      sessions: {
        retrieve: async (id: string, _params: unknown, options?: { stripeAccount?: string }) => {
          sessionCalls.push({ id, options });
          const wantsConnected = Boolean(options?.stripeAccount);
          if (wantsConnected !== (state.sessionLivesOn === "connected")) {
            throw Object.assign(new Error("No such checkout.session"), {
              code: "resource_missing",
            });
          }
          return { id, payment_intent: "pi_test_123" };
        },
      },
    },
    paymentIntents: {
      retrieve: async (id: string, _params: unknown, options?: { stripeAccount?: string }) => {
        intentCalls.push({ id, options });
        return {
          id,
          transfer_data: state.transferDestination
            ? { destination: state.transferDestination }
            : null,
          application_fee_amount: state.applicationFeeAmount,
        };
      },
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
  const COMPANY = "33333333-3333-4333-8333-333333333333";
  const PAYMENT = "22222222-2222-4222-8222-222222222222";
  beforeEach(() => {
    refundCalls.length = 0;
    sessionCalls.length = 0;
    intentCalls.length = 0;
    state.connectAccountId = null;
    state.sessionLivesOn = "platform";
    state.transferDestination = null;
    state.applicationFeeAmount = null;
  });

  it("refunds against the session's PaymentIntent with a stable idempotency key", async () => {
    const { stripeInvoicePaymentProvider } = await import("@/lib/payments/stripe-provider.server");
    const result = await stripeInvoicePaymentProvider.refundInvoicePayment({
      providerSessionId: "cs_test_123",
      environment: "sandbox",
      paymentId: PAYMENT,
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
        metadata: { invoicePaymentId: PAYMENT },
      },
      options: {
        idempotencyKey: `invoice-refund-${PAYMENT}-25000`,
      },
    });
  });

  it("reverses the transfer when the original charge was a Connect destination charge", async () => {
    state.transferDestination = "acct_connected_123";
    const { stripeInvoicePaymentProvider } = await import("@/lib/payments/stripe-provider.server");
    const result = await stripeInvoicePaymentProvider.refundInvoicePayment({
      providerSessionId: "cs_test_123",
      environment: "sandbox",
      paymentId: PAYMENT,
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

  it("refunds a direct charge on the connected account, fee refunded with it", async () => {
    state.connectAccountId = "acct_connected_123";
    state.sessionLivesOn = "connected";
    state.applicationFeeAmount = 500;
    const { stripeInvoicePaymentProvider } = await import("@/lib/payments/stripe-provider.server");
    const result = await stripeInvoicePaymentProvider.refundInvoicePayment({
      providerSessionId: "cs_test_123",
      environment: "sandbox",
      companyId: COMPANY,
      paymentId: PAYMENT,
      amountCents: 250_00,
      reason: "Customer request",
      totalRefundedAfterCents: 250_00,
    });
    expect(result).toEqual({ providerRefundId: "re_test_123", status: "pending" });
    // The session was read on the connected account, not the platform.
    expect(sessionCalls).toEqual([
      { id: "cs_test_123", options: { stripeAccount: "acct_connected_123" } },
    ]);
    expect(refundCalls).toHaveLength(1);
    expect(refundCalls[0]).toEqual({
      params: {
        payment_intent: "pi_test_123",
        amount: 250_00,
        refund_application_fee: true,
        metadata: { invoicePaymentId: PAYMENT },
      },
      options: {
        idempotencyKey: `invoice-refund-${PAYMENT}-25000`,
        stripeAccount: "acct_connected_123",
      },
    });
  });

  it("refunds a direct charge with no fee taken without touching the fee", async () => {
    state.connectAccountId = "acct_connected_123";
    state.sessionLivesOn = "connected";
    state.applicationFeeAmount = 0;
    const { stripeInvoicePaymentProvider } = await import("@/lib/payments/stripe-provider.server");
    const result = await stripeInvoicePaymentProvider.refundInvoicePayment({
      providerSessionId: "cs_test_123",
      environment: "sandbox",
      companyId: COMPANY,
      paymentId: PAYMENT,
      amountCents: 250_00,
      reason: "Customer request",
      totalRefundedAfterCents: 250_00,
    });
    expect(result).toEqual({ providerRefundId: "re_test_123", status: "pending" });
    expect(refundCalls).toHaveLength(1);
    expect(refundCalls[0]).toMatchObject({
      params: { payment_intent: "pi_test_123", amount: 250_00 },
      options: { stripeAccount: "acct_connected_123" },
    });
    expect(refundCalls[0]).not.toMatchObject({
      params: { refund_application_fee: expect.anything() },
    });
  });

  it("falls back to the platform for a pre-switch charge of a now-connected company", async () => {
    // The company has a connected account today, but this session
    // was created on the platform as a destination charge before
    // the switch: the connected-account read misses, the platform
    // read lands, and the refund reverses the transfer as before.
    state.connectAccountId = "acct_connected_123";
    state.sessionLivesOn = "platform";
    state.transferDestination = "acct_connected_123";
    const { stripeInvoicePaymentProvider } = await import("@/lib/payments/stripe-provider.server");
    const result = await stripeInvoicePaymentProvider.refundInvoicePayment({
      providerSessionId: "cs_test_123",
      environment: "sandbox",
      companyId: COMPANY,
      paymentId: PAYMENT,
      amountCents: 250_00,
      reason: "Customer request",
      totalRefundedAfterCents: 250_00,
    });
    expect(result).toEqual({ providerRefundId: "re_test_123", status: "pending" });
    expect(sessionCalls).toHaveLength(2);
    expect(refundCalls).toHaveLength(1);
    expect(refundCalls[0]).toMatchObject({
      params: { payment_intent: "pi_test_123", reverse_transfer: true },
      options: { idempotencyKey: `invoice-refund-${PAYMENT}-25000` },
    });
    expect(refundCalls[0]).not.toMatchObject({
      options: { stripeAccount: expect.anything() },
    });
  });
});
