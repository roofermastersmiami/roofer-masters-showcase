// tenant-audit: reviewed — the GoCardless bank-rail provider slot.
// It performs NO network calls and reads NO credential values: the
// only database touch is the service_role-only has_payment_credential
// existence check for the company the caller established from a
// locked invoice row. Until a company connects its own GoCardless
// account, every operation refuses with a typed not-configured error
// and the invoice page never offers the rail (provider.ts makes the
// same determination for rendering).
import { PAYMENT_PROVIDER_CATALOG } from "./provider";
import {
  PaymentProviderNotActivatedError,
  PaymentProviderNotConfiguredError,
  type CreateInvoiceCheckoutInput,
  type CreateInvoiceCheckoutResult,
  type InvoicePaymentProvider,
  type RefundInvoicePaymentInput,
  type RefundInvoicePaymentResult,
} from "./invoice-provider.server";
import { loadProviderConnections, loadCompanyPaymentSettings } from "./provider.server";

/**
 * GoCardless (bank payments / ACH) — the inert slot.
 *
 * The real wiring lands when Fredy opens the GoCardless account and
 * a company connects it; per the build rules, nothing here invents
 * credentials or calls the API. What IS fixed now is the shape of
 * that wiring, taken from GoCardless's own public documentation
 * (checked Dec 7, 2026):
 *
 * - API base: https://api.gocardless.com (sandbox:
 *   https://api-sandbox.gocardless.com), authenticated with the
 *   company's own access token as `Authorization: Bearer <token>`
 *   plus a `GoCardless-Version: 2015-07-06` header.
 *   (GoCardless API introduction, gocardless.com/blog/an-introduction-to-our-api
 *   and the API reference at docs.gocardless.com.)
 * - Customer authorization uses Billing Requests — the current API
 *   for new integrators: POST /billing_requests with a
 *   mandate_request (currency USD selects the ACH scheme), then
 *   POST /billing_request_flows with redirect/exit URIs to get the
 *   hosted `authorisation_url` the customer approves on
 *   GoCardless's pages — the CRM never sees bank details. The older
 *   Redirect Flows API is deprecated for new integrators and is NOT
 *   what this adapter will use.
 *   (docs.gocardless.com/docs/collect-payments/setting-up-mandates)
 * - Once a mandate exists, a payment is created against it and
 *   GoCardless reports the outcome asynchronously (webhooks); the
 *   settlement side will mirror the Stripe path — verify with the
 *   provider, then record through the same guarded ledger RPCs.
 *
 * Until activation, createInvoiceCheckout refuses honestly:
 * not-configured when the company has stored no GoCardless
 * credential, not-activated when it has (the account exists but the
 * live wiring has not been switched on). Neither path renders or
 * pretends a checkout.
 */
/** The GoCardless adapter needs the company id (its availability is
 * per-company in a way the hosted card flow's is not), so its
 * checkout and refund inputs widen the shared contract with it. */
export interface GoCardlessInvoicePaymentProvider extends InvoicePaymentProvider {
  createInvoiceCheckout(
    input: CreateInvoiceCheckoutInput & { companyId: string },
  ): Promise<CreateInvoiceCheckoutResult>;
  refundInvoicePayment(
    input: RefundInvoicePaymentInput & { companyId: string },
  ): Promise<RefundInvoicePaymentResult>;
}

export const gocardlessInvoicePaymentProvider: GoCardlessInvoicePaymentProvider = {
  descriptor: PAYMENT_PROVIDER_CATALOG.gocardless,

  async createInvoiceCheckout(
    input: CreateInvoiceCheckoutInput & { companyId: string },
  ): Promise<CreateInvoiceCheckoutResult> {
    const settings = await loadCompanyPaymentSettings(input.companyId);
    const connections = await loadProviderConnections(input.companyId, input.environment, settings);
    if (!connections.achConnected)
      throw new PaymentProviderNotConfiguredError(PAYMENT_PROVIDER_CATALOG.gocardless.name);
    throw new PaymentProviderNotActivatedError(PAYMENT_PROVIDER_CATALOG.gocardless.name);
  },

  async reconcileInvoiceCheckout(): Promise<boolean> {
    // No GoCardless checkout can exist before activation, so there
    // is never anything to reconcile yet.
    return false;
  },

  /**
   * Refunds (phase 4) — stubbed but typed, like the checkout slot.
   * The activation wiring, from GoCardless's public API reference
   * (docs.gocardless.com/docs/api-reference/refund, checked
   * Dec 7, 2026): POST /refunds with `links.payment` set to the
   * original payment and `total_amount_confirmation` set to the
   * total refunded for that payment after this refund (a safeguard
   * GoCardless requires when a payment link is present — the
   * shared contract's totalRefundedAfterCents exists for exactly
   * this); amounts are minor units. Refunds are restricted by
   * default on GoCardless accounts and must be enabled by
   * GoCardless before they can be created. None of that runs until
   * the rail activates — this method refuses with the same typed
   * errors as checkout and never invents a call.
   */
  async refundInvoicePayment(
    input: RefundInvoicePaymentInput & { companyId: string },
  ): Promise<RefundInvoicePaymentResult> {
    const settings = await loadCompanyPaymentSettings(input.companyId);
    const connections = await loadProviderConnections(input.companyId, input.environment, settings);
    if (!connections.achConnected)
      throw new PaymentProviderNotConfiguredError(PAYMENT_PROVIDER_CATALOG.gocardless.name);
    throw new PaymentProviderNotActivatedError(PAYMENT_PROVIDER_CATALOG.gocardless.name);
  },

  /**
   * Tap-to-pay never runs on the bank rail — the catalog marks
   * GoCardless supportsTapToPay: false and the tap rail resolves
   * to the card provider (provider.server.ts providerForRail), so
   * this is unreachable in normal routing; it refuses typed rather
   * than pretending.
   */
  async retrieveInPersonPayment(): Promise<never> {
    throw new PaymentProviderNotConfiguredError(PAYMENT_PROVIDER_CATALOG.gocardless.name);
  },
};
