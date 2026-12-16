// tenant-audit: reviewed — the GoCardless bank-rail provider
// (ACTIVATED by the partner integration, Dec 10, 2026; spec
// gocardless-partner-integration-spec.md §3.2). Public checkout
// operations are capability-token scoped to an issued invoice; the
// company is derived from the locked invoice row, never from
// caller input. The company's GoCardless access token is read
// server-side only (gocardless.server.ts), used as the API Bearer
// credential, and never logged or returned. Amounts come only from
// the reserve_invoice_checkout RPC; settlement runs through the
// same guarded settle_invoice_checkout RPC the Stripe path uses,
// after the payment's state and metadata association are verified
// against GoCardless's own API responses.
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PAYMENT_PROVIDER_CATALOG } from "./provider";
import {
  PaymentProviderNotConfiguredError,
  type CreateInvoiceCheckoutInput,
  type CreateInvoiceCheckoutResult,
  type InvoicePaymentProvider,
  type RefundInvoicePaymentInput,
  type RefundInvoicePaymentResult,
} from "./invoice-provider.server";
import { loadProviderConnections, loadCompanyPaymentSettings } from "./provider.server";
import {
  createCompanyGoCardlessClient,
  getGoCardlessBillingRequest,
  getGoCardlessErrorMessage,
  getGoCardlessPayment,
  type GoCardlessClient,
  type GoCardlessPayment,
} from "./gocardless.server";
import { isGoCardlessHostedUrl } from "./gocardless";

/**
 * GoCardless (bank payments / ACH) — the bank rail's adapter.
 *
 * Customer authorisation uses Billing Requests (GoCardless's
 * current API for new integrators): POST /billing_requests with a
 * mandate_request (currency USD selects the ACH scheme) plus a
 * payment_request for the reserved amount, then
 * POST /billing_request_flows for the hosted `authorisation_url`
 * the customer approves on GoCardless's pages — the CRM never sees
 * bank details. The billing request id is stored as the checkout
 * row's session id, mirroring the Stripe session id's role.
 *
 * Settlement routing: the checkout id is stamped into BOTH
 * sub-requests' metadata at creation — GoCardless applies
 * payment_request.metadata to the payment it creates at fulfilment
 * and mandate_request.metadata to the mandate — so a payment event
 * (or a reconcile read) can always find its checkout row, and
 * settlement verifies that association before any money state
 * moves. Outcomes arrive asynchronously (the partner webhook is
 * the push path; reconcileInvoiceCheckout is the pull path).
 *
 * Refunds: POST /refunds with links.payment and
 * total_amount_confirmation (the total refunded for that payment
 * after this refund — GoCardless's required safeguard when a
 * payment link is present). Refunds are restricted by default on
 * GoCardless accounts and must be enabled by GoCardless before
 * they can be created; when they aren't, GoCardless's own error is
 * what surfaces.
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

async function adminClient(): Promise<SupabaseClient> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as unknown as SupabaseClient;
}

/**
 * Settle a GoCardless payment into the invoice ledger, shared by
 * the reconcile path and the partner webhook. The payment must be
 * in a collected state (confirmed or paid_out), carry the checkout
 * id this integration stamped into its metadata at creation, and
 * belong to a checkout row whose session id, company and
 * environment all line up — then the guarded RPC records it
 * (idempotently: a redelivery or a reconcile/webhook race is a
 * no-op). Returns true when the payment is recorded as settled.
 */
export async function settleGoCardlessPayment(
  companyId: string,
  environment: CreateInvoiceCheckoutInput["environment"],
  payment: GoCardlessPayment,
): Promise<boolean> {
  if (payment.status !== "confirmed" && payment.status !== "paid_out") return false;
  const checkoutId = payment.metadata?.["checkout_id"];
  if (!checkoutId || !payment.amount || payment.amount <= 0) return false;
  if (payment.currency && payment.currency.toLowerCase() !== "usd") return false;
  const admin = await adminClient();
  const { data: checkout, error: checkoutError } = await admin
    .from("invoice_checkouts")
    .select("id,session_id,company_id")
    .eq("id", checkoutId)
    .maybeSingle();
  if (checkoutError)
    throw new Error("Could not verify the payment checkout; owner review required");
  if (
    !checkout ||
    checkout.company_id !== companyId ||
    !checkout.session_id ||
    payment.metadata?.["environment"] !== environment
  )
    return false;
  const { error } = await admin.rpc("settle_invoice_checkout", {
    p_session_id: checkout.session_id,
    p_environment: environment,
    p_amount_cents: payment.amount,
  });
  if (error) throw new Error("Payment received but could not be reconciled; owner review required");
  return true;
}

/** Close a pending checkout row whose GoCardless payment ended
 * without collection (failed / cancelled), mirroring
 * markInvoiceCheckoutEnded on the Stripe side. */
export async function markGoCardlessCheckoutEnded(
  sessionId: string,
  environment: CreateInvoiceCheckoutInput["environment"],
): Promise<boolean> {
  const admin = await adminClient();
  const { data: checkout, error: lookupError } = await admin
    .from("invoice_checkouts")
    .select("id,company_id")
    .eq("session_id", sessionId)
    .eq("environment", environment)
    .eq("status", "pending")
    .maybeSingle();
  if (lookupError) throw lookupError;
  if (!checkout?.company_id) return false;
  const { error } = await admin
    .from("invoice_checkouts")
    .update({ status: "failed" })
    .eq("id", checkout.id)
    .eq("company_id", checkout.company_id)
    .eq("status", "pending");
  if (error) throw error;
  return true;
}

async function createBillingRequestFlow(
  client: GoCardlessClient,
  billingRequestId: string,
  invoicePageUrl: string,
): Promise<string> {
  const result = await client.post<{ billing_request_flows: { authorisation_url?: string } }>(
    "/billing_request_flows",
    {
      redirect_uri: invoicePageUrl,
      exit_uri: invoicePageUrl,
      links: { billing_request: billingRequestId },
    },
  );
  const url = result.billing_request_flows?.authorisation_url;
  if (!isGoCardlessHostedUrl(url))
    throw new Error("GoCardless did not return an authorisation link");
  return url;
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
    const client = await createCompanyGoCardlessClient(input.companyId, input.environment);
    if (!client)
      throw new PaymentProviderNotConfiguredError(PAYMENT_PROVIDER_CATALOG.gocardless.name);
    try {
      const admin = await adminClient();
      const { data: invoice, error: invoiceError } = await admin
        .from("crm_invoices")
        .select("id,number,title,environment,company_id")
        .eq("token", input.token)
        .eq("status", "issued")
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();
      if (invoiceError) throw new Error("Could not load invoice for checkout");
      if (
        !invoice ||
        invoice.company_id !== input.companyId ||
        invoice.environment !== input.environment
      )
        return { error: "This invoice is unavailable in this payment environment." };
      const invoicePageUrl = `${input.origin}/invoice/${input.token}`;

      // A pending checkout already exists for this invoice: reuse
      // its billing request rather than minting a second mandate
      // for the same payment. A fresh flow is created for it (the
      // payer may have abandoned the first one).
      const { data: pending, error: pendingError } = await admin
        .from("invoice_checkouts")
        .select("id,session_id")
        .eq("invoice_id", invoice.id)
        .eq("company_id", input.companyId)
        .eq("status", "pending")
        .maybeSingle();
      if (pendingError) throw new Error("Could not verify existing checkout");
      if (pending) {
        if (!pending.session_id)
          return { error: "Checkout is being prepared. Please try again shortly." };
        const existing = await getGoCardlessBillingRequest(client, pending.session_id);
        if (existing.status === "fulfilled") {
          const paymentId = existing.links?.payment_request_payment;
          if (paymentId) {
            const payment = await getGoCardlessPayment(client, paymentId);
            if (await settleGoCardlessPayment(input.companyId, input.environment, payment))
              return { error: "Payment received. Refresh this invoice for its updated balance." };
          }
          return { error: "Your payment is still processing. Please wait for confirmation." };
        }
        if (existing.status !== "cancelled") {
          const url = await createBillingRequestFlow(client, pending.session_id, invoicePageUrl);
          return { redirectUrl: url };
        }
        const { data: expired, error: expireError } = await admin
          .from("invoice_checkouts")
          .update({ status: "expired" })
          .eq("id", pending.id)
          .eq("company_id", input.companyId)
          .eq("status", "pending")
          .select("id")
          .maybeSingle();
        if (expireError) throw expireError;
        if (!expired)
          return {
            error:
              "Checkout status changed while preparing payment. Refresh the invoice and try again.",
          };
      }

      const { data: reservation, error: reserveError } = await admin.rpc(
        "reserve_invoice_checkout",
        { p_token: input.token, p_environment: input.environment, p_kind: input.kind },
      );
      if (reserveError || !reservation)
        return { error: reserveError?.message ?? "Could not prepare payment" };
      const reservationSchema = z.object({
        id: z.string().uuid(),
        amount: z.number().int().min(50).max(Number.MAX_SAFE_INTEGER),
      });
      const parsedReservation = reservationSchema.safeParse(reservation);
      if (!parsedReservation.success) {
        const recoverableId = z.object({ id: z.string().uuid() }).safeParse(reservation);
        if (recoverableId.success) {
          const { error: releaseError } = await admin
            .from("invoice_checkouts")
            .update({ status: "failed" })
            .eq("id", recoverableId.data.id)
            .eq("company_id", input.companyId)
            .eq("status", "pending");
          if (releaseError)
            throw new Error(
              "Invalid checkout reservation could not be released; owner review required",
            );
        }
        throw new Error("Payment reservation returned invalid data; please try again");
      }
      const reserved = parsedReservation.data;
      try {
        // White-label (Dec 14 2026): the payment description names
        // the INVOICE'S company, loaded tolerantly from its own
        // record — never the platform operator. A missing name drops
        // the prefix cleanly.
        const { loadCompanyIdentity } = await import("../company-identity");
        const identity = await loadCompanyIdentity(admin as never, invoice.company_id);
        const description = identity.name
          ? `${identity.name} invoice RM-${invoice.number} — ${invoice.title}`
          : `Invoice RM-${invoice.number} — ${invoice.title}`;
        const metadata = {
          checkout_id: reserved.id,
          invoice_id: invoice.id,
          environment: input.environment,
        };
        const billingRequest = await client.post<{
          billing_requests: { id: string };
        }>(
          "/billing_requests",
          {
            mandate_request: { currency: "USD", metadata },
            payment_request: {
              amount: reserved.amount,
              currency: "USD",
              description,
              metadata,
            },
          },
          { idempotencyKey: `invoice-checkout-${reserved.id}` },
        );
        const billingRequestId = billingRequest.billing_requests?.id;
        if (!billingRequestId) throw new Error("GoCardless did not return a billing request");
        const { data: registered, error } = await admin
          .from("invoice_checkouts")
          .update({ session_id: billingRequestId })
          .eq("id", reserved.id)
          .eq("company_id", input.companyId)
          .eq("status", "pending")
          .select("id")
          .maybeSingle();
        if (error || !registered)
          throw new Error(
            error
              ? "Could not register checkout; please try again"
              : "Checkout reservation changed before registration; please try again",
          );
        const url = await createBillingRequestFlow(client, billingRequestId, invoicePageUrl);
        return { redirectUrl: url };
      } catch (error) {
        const { error: failureError } = await admin
          .from("invoice_checkouts")
          .update({ status: "failed" })
          .eq("id", reserved.id)
          .eq("company_id", input.companyId)
          .eq("status", "pending");
        if (failureError)
          throw new Error(
            "Checkout setup failed and its reservation could not be released; owner review required",
          );
        throw error;
      }
    } catch (error) {
      return { error: getGoCardlessErrorMessage(error) };
    }
  },

  /**
   * The pull half of settlement: read the billing request and its
   * payment back from GoCardless and settle through the same
   * guarded path the webhook uses. sessionId is the billing
   * request id stored on the checkout row.
   */
  async reconcileInvoiceCheckout(sessionId, environment): Promise<boolean> {
    const admin = await adminClient();
    const { data: checkout, error: checkoutError } = await admin
      .from("invoice_checkouts")
      .select("id,company_id")
      .eq("session_id", sessionId)
      .eq("environment", environment)
      .maybeSingle();
    if (checkoutError)
      throw new Error("Could not verify the payment checkout; owner review required");
    if (!checkout?.company_id) return false;
    const client = await createCompanyGoCardlessClient(checkout.company_id, environment);
    if (!client) return false;
    const billingRequest = await getGoCardlessBillingRequest(client, sessionId);
    const paymentId = billingRequest.links?.payment_request_payment;
    if (!paymentId) return false;
    const payment = await getGoCardlessPayment(client, paymentId);
    if (payment.status === "failed" || payment.status === "cancelled") {
      await markGoCardlessCheckoutEnded(sessionId, environment);
      return false;
    }
    return settleGoCardlessPayment(checkout.company_id, environment, payment);
  },

  async refundInvoicePayment(
    input: RefundInvoicePaymentInput & { companyId: string },
  ): Promise<RefundInvoicePaymentResult> {
    const settings = await loadCompanyPaymentSettings(input.companyId);
    const connections = await loadProviderConnections(input.companyId, input.environment, settings);
    if (!connections.achConnected)
      throw new PaymentProviderNotConfiguredError(PAYMENT_PROVIDER_CATALOG.gocardless.name);
    const client = await createCompanyGoCardlessClient(input.companyId, input.environment);
    if (!client)
      throw new PaymentProviderNotConfiguredError(PAYMENT_PROVIDER_CATALOG.gocardless.name);
    try {
      // Our payment rows carry the billing request id as the
      // provider session id; the refund is created against the
      // payment that billing request produced. A payment id passed
      // directly is used as-is.
      let paymentId = input.providerSessionId;
      if (!paymentId.startsWith("PM")) {
        const billingRequest = await getGoCardlessBillingRequest(client, input.providerSessionId);
        const resolved = billingRequest.links?.payment_request_payment;
        if (!resolved) return { error: "This payment has no bank payment to refund." };
        paymentId = resolved;
      }
      const refund = await client.post<{
        refunds: { id: string; status?: string };
      }>(
        "/refunds",
        {
          amount: input.amountCents,
          total_amount_confirmation: input.totalRefundedAfterCents,
          links: { payment: paymentId },
          metadata: { invoicePaymentId: input.paymentId },
        },
        { idempotencyKey: `invoice-refund-${input.paymentId}-${input.totalRefundedAfterCents}` },
      );
      const providerRefundId = refund.refunds?.id;
      if (!providerRefundId) return { error: "GoCardless did not return a refund." };
      const rawStatus = refund.refunds?.status;
      const status =
        rawStatus === "paid" ? "succeeded" : rawStatus === "failed" ? "failed" : "pending";
      return { providerRefundId, status } as const;
    } catch (error) {
      return { error: getGoCardlessErrorMessage(error) };
    }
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
