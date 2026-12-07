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
 * checkout input widens the shared contract with it. */
export interface GoCardlessInvoicePaymentProvider extends InvoicePaymentProvider {
  createInvoiceCheckout(
    input: CreateInvoiceCheckoutInput & { companyId: string },
  ): Promise<CreateInvoiceCheckoutResult>;
}

export const gocardlessInvoicePaymentProvider: GoCardlessInvoicePaymentProvider = {
  descriptor: PAYMENT_PROVIDER_CATALOG.gocardless,

  async createInvoiceCheckout(
    input: CreateInvoiceCheckoutInput & { companyId: string },
  ): Promise<CreateInvoiceCheckoutResult> {
    const settings = await loadCompanyPaymentSettings(input.companyId);
    const connections = await loadProviderConnections(
      input.companyId,
      input.environment,
      settings,
    );
    if (!connections.achConnected)
      throw new PaymentProviderNotConfiguredError(
        PAYMENT_PROVIDER_CATALOG.gocardless.name,
      );
    throw new PaymentProviderNotActivatedError(PAYMENT_PROVIDER_CATALOG.gocardless.name);
  },

  async reconcileInvoiceCheckout(): Promise<boolean> {
    // No GoCardless checkout can exist before activation, so there
    // is never anything to reconcile yet.
    return false;
  },
};
