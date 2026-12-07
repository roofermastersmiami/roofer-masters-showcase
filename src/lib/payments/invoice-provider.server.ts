import type {
  PaymentEnvironment,
  PaymentProviderDescriptor,
} from "./provider";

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

export interface InvoicePaymentProvider {
  readonly descriptor: PaymentProviderDescriptor;
  /**
   * Prepare a customer checkout for an issued invoice identified by
   * its capability token. Amounts are always derived server-side
   * (the reserve_invoice_checkout RPC), never taken from the caller.
   */
  createInvoiceCheckout(
    input: CreateInvoiceCheckoutInput,
  ): Promise<CreateInvoiceCheckoutResult>;
  /**
   * Settle a checkout the provider reports as paid, through the same
   * idempotent, row-locked settlement path webhooks use. Returns
   * true when the payment is recorded.
   */
  reconcileInvoiceCheckout(sessionId: string, environment: PaymentEnvironment): Promise<boolean>;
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
