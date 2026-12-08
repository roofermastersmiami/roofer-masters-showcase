import type { PaymentEnvironment, PaymentProviderDescriptor } from "./provider";

/**
 * The contract every invoice-payment provider implements behind the
 * payment layer. Stripe's adapter (stripe-provider.server.ts) is the
 * first implementation and carries today's live checkout behavior
 * unchanged; the GoCardless adapter (gocardless-provider.server.ts)
 * is the bank rail's slot — inert until a company connects its own
 * GoCardless account. Later phases extend this same contract rather
 * than adding parallel paths: refunds (phase 4) and tap-to-pay
 * collection (phase 5) become methods here, and a future provider
 * (a platform deal, an own-merchant gateway) implements the same
 * shape without the invoicing layer changing.
 */

export interface CreateInvoiceCheckoutInput {
  /** The invoice's unguessable capability token. */
  token: string;
  kind: "deposit" | "balance" | "installment";
  environment: PaymentEnvironment;
  /** Request origin, used by hosted/embedded checkout return URLs. */
  origin: string;
}

export type CreateInvoiceCheckoutResult =
  | { clientSecret: string }
  | { redirectUrl: string }
  | { error: string };

export interface RefundInvoicePaymentInput {
  /** The checkout session id our payment row carries as its
   * provider event id — the adapter resolves the underlying
   * payment (PaymentIntent) from it. */
  providerSessionId: string;
  environment: PaymentEnvironment;
  /** The company the payment's invoice belongs to, when the caller
   * has it: providers that settle per-company (Stripe Connect
   * direct charges) resolve the company's connected account from
   * it, because the session, charge and refund all live on that
   * account. Platform-level flows leave it unset. */
  companyId?: string;
  /** Our invoice_payments row id (provider metadata + idempotency). */
  paymentId: string;
  amountCents: number;
  reason: string;
  /** Total refunded for the payment once this refund lands
   * (GoCardless's total_amount_confirmation safeguard; Stripe
   * ignores it). */
  totalRefundedAfterCents: number;
}

export type RefundInvoicePaymentResult =
  | {
      providerRefundId: string;
      /** The provider's status at return time — card refunds
       * normally start "pending" and finalize via webhook. */
      status: "pending" | "succeeded" | "failed";
    }
  | { error: string };

export interface InPersonPaymentStatus {
  /** The provider's own PaymentIntent status ("succeeded" is the
   * only state the CRM records as collected). */
  status: string;
  amountReceivedCents: number | null;
  currency: string | null;
}

export interface InvoicePaymentProvider {
  readonly descriptor: PaymentProviderDescriptor;
  /**
   * Prepare a customer checkout for an issued invoice identified by
   * its capability token. Amounts are always derived server-side
   * (the reserve_invoice_checkout RPC), never taken from the caller.
   */
  createInvoiceCheckout(input: CreateInvoiceCheckoutInput): Promise<CreateInvoiceCheckoutResult>;
  /**
   * Settle a checkout the provider reports as paid, through the same
   * idempotent, row-locked settlement path webhooks use. Returns
   * true when the payment is recorded.
   */
  reconcileInvoiceCheckout(sessionId: string, environment: PaymentEnvironment): Promise<boolean>;
  /**
   * Refund (part of) a settled payment (phase 4). The caller records
   * the result in invoice_refunds via apply_invoice_refund and the
   * ledger moves only when the refund succeeds
   * (finalize_invoice_refund — called immediately when the provider
   * already reports success, otherwise from the provider webhook).
   */
  refundInvoicePayment(input: RefundInvoicePaymentInput): Promise<RefundInvoicePaymentResult>;
  /**
   * Read back an in-person (Terminal / tap-to-pay) payment so the
   * CRM can allocate it to an invoice (phase 5). The tap itself
   * happens in a native app through the provider's Terminal SDK —
   * never in this web app; this read is how a completed tap gets
   * verified with the provider before it is recorded.
   */
  retrieveInPersonPayment(
    paymentIntentId: string,
    environment: PaymentEnvironment,
  ): Promise<InPersonPaymentStatus | { error: string }>;
}

/** The provider exists in the catalog but the company has not
 * connected its own account with it — no checkout may be offered. */
export class PaymentProviderNotConfiguredError extends Error {
  constructor(providerName: string) {
    super(`${providerName} is not connected for this company yet`);
    this.name = "PaymentProviderNotConfiguredError";
  }
}

/** The company connected the provider, but the live wiring for this
 * operation has not been activated. Distinct from "not configured"
 * so owner-facing copy never claims a connection that isn't there —
 * and never offers a checkout that cannot complete. */
export class PaymentProviderNotActivatedError extends Error {
  constructor(providerName: string) {
    super(`${providerName} payments are not activated yet`);
    this.name = "PaymentProviderNotActivatedError";
  }
}
