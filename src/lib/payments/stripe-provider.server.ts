// tenant-audit: reviewed — the Stripe invoice-payment provider behind
// the payment layer. Public checkout operations are capability-token
// scoped to an issued invoice; checkout reads and lifecycle writes
// are company-scoped, settlement validates invoice/session/
// environment association, and amounts come only from the
// reserve_invoice_checkout RPC. This adapter is the original
// createInvoiceCheckout logic moved behind the provider interface —
// the Stripe behavior (embedded checkout, idempotency keys,
// pending-session reuse, reservation release on failure) is the
// behavior the CRM has run in production. Stripe Connect (migration
// 0113) adds exactly one branch: when the invoice's company has a
// connected account Stripe reports as charges-enabled, the session
// is created as a DIRECT charge on that account (the company is the
// merchant of record; the platform application fee rides along when
// one is set — src/lib/payments/provider.ts owns the decision; the
// fee is platform configuration, default 0). Companies without an
// active connected account get the platform-gateway session exactly
// as before. Refunds follow the charge: a direct charge is refunded
// on the connected account with the application fee refunded
// proportionally; a legacy destination charge (taken before the
// direct-charge switch) still reverses its transfer.
import { z } from "zod";
import type Stripe from "stripe";
import { PAYMENT_PROVIDER_CATALOG, type PaymentEnvironment } from "./provider";
import type {
  CreateInvoiceCheckoutInput,
  CreateInvoiceCheckoutResult,
  InPersonPaymentStatus,
  InvoicePaymentProvider,
} from "./invoice-provider.server";

/**
 * The Stripe adapter with its one Connect-aware widening: an
 * in-person (tap to pay) PaymentIntent created by the companion app
 * lives on the company's connected account when it has one, so the
 * retrieve needs the company to look the account up. Callers that
 * don't pass a company get the platform-account read exactly as
 * before.
 */
export interface StripeInvoicePaymentProvider extends InvoicePaymentProvider {
  retrieveInPersonPayment(
    paymentIntentId: string,
    environment: PaymentEnvironment,
    options?: { companyId?: string },
  ): Promise<InPersonPaymentStatus | { error: string }>;
}

/**
 * Read a checkout session back, wherever it lives. A session
 * created as a direct charge sits on the company's connected
 * account and only answers there; a platform session only answers
 * on the platform account. The caller usually knows which from the
 * company's stored record, but a session can predate the record
 * (created minutes before the company connected, or before the
 * direct-charge switch), so a connected-account miss falls back to
 * the platform read instead of failing the customer's payment.
 */
async function retrieveCheckoutSession(
  stripe: Stripe,
  sessionId: string,
  stripeAccount?: string,
): Promise<{ session: Stripe.Checkout.Session; onConnectedAccount: boolean }> {
  if (stripeAccount) {
    try {
      const session = await stripe.checkout.sessions.retrieve(sessionId, undefined, {
        stripeAccount,
      });
      return { session, onConnectedAccount: true };
    } catch (error) {
      if ((error as { code?: string } | null)?.code !== "resource_missing") throw error;
    }
  }
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  return { session, onConnectedAccount: false };
}

export const stripeInvoicePaymentProvider: StripeInvoicePaymentProvider = {
  descriptor: PAYMENT_PROVIDER_CATALOG.stripe,

  async createInvoiceCheckout(
    input: CreateInvoiceCheckoutInput,
  ): Promise<CreateInvoiceCheckoutResult> {
    const { createStripeClient, getStripeErrorMessage } = await import("../stripe.server");
    const data = input;
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: invoice, error: invoiceError } = await supabaseAdmin
        .from("crm_invoices")
        .select("id,number,title,environment,company_id")
        .eq("token", data.token)
        .eq("status", "issued")
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();
      if (invoiceError) throw new Error("Could not load invoice for checkout");
      if (!invoice || !invoice.company_id || invoice.environment !== data.environment)
        return { error: "This invoice is unavailable in this payment environment." };
      const stripe = createStripeClient(data.environment);
      // The company's connected-account record decides where this
      // invoice's card money lives: a charges-enabled connected
      // account takes DIRECT charges on its own account; everyone
      // else charges on the platform gateway. Loaded once here —
      // the pending-session read below and the new session both
      // need it. Decided by the pure layer, never by caller input:
      // the company comes from the invoice row.
      const { loadStripeConnectRecord, platformFeeBps } = await import("./provider.server");
      const connectRecord = await loadStripeConnectRecord(invoice.company_id, data.environment);
      const { data: pending, error: pendingError } = await supabaseAdmin
        .from("invoice_checkouts")
        .select("id,session_id")
        .eq("invoice_id", invoice.id)
        .eq("company_id", invoice.company_id)
        .eq("status", "pending")
        .maybeSingle();
      if (pendingError) throw new Error("Could not verify existing checkout");
      if (pending) {
        if (!pending.session_id)
          return { error: "Checkout is being prepared. Please try again shortly." };
        const { session } = await retrieveCheckoutSession(
          stripe,
          pending.session_id,
          connectRecord?.stripeAccountId,
        );
        if (session.status === "open") {
          if (!session.client_secret)
            throw new Error("Stripe checkout is missing its client secret");
          return { clientSecret: session.client_secret };
        }
        if (session.payment_status === "paid") {
          const { reconcileInvoiceSession } = await import("../invoice-payments.server");
          await reconcileInvoiceSession(pending.session_id, data.environment);
          return { error: "Payment received. Refresh this invoice for its updated balance." };
        }
        if (session.status === "complete")
          return { error: "Your payment is still processing. Please wait for confirmation." };
        const { data: expired, error: expireError } = await supabaseAdmin
          .from("invoice_checkouts")
          .update({ status: "expired" })
          .eq("id", pending.id)
          .eq("company_id", invoice.company_id)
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
      const { data: reservation, error: reserveError } = await supabaseAdmin.rpc(
        "reserve_invoice_checkout",
        { p_token: data.token, p_environment: data.environment, p_kind: data.kind },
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
          const { error: releaseError } = await supabaseAdmin
            .from("invoice_checkouts")
            .update({ status: "failed" })
            .eq("id", recoverableId.data.id)
            .eq("company_id", invoice.company_id)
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
        const origin = input.origin;
        // White-label (Dec 14 2026): the charge description names the
        // INVOICE'S company, loaded tolerantly from its own record —
        // never the platform operator. A missing name drops the
        // prefix cleanly.
        const { loadCompanyIdentity } = await import("../company-identity");
        const identity = await loadCompanyIdentity(
          supabaseAdmin as never,
          invoice.company_id,
        );
        const description = identity.name
          ? `${identity.name} invoice RM-${invoice.number} — ${invoice.title}`
          : `Invoice RM-${invoice.number} — ${invoice.title}`;
        // Stripe Connect routing (direct charges): a company whose
        // own Stripe account is connected and charges-enabled takes
        // this payment ON its own account — the session is created
        // with the Stripe-Account header, the company is the
        // merchant of record, and the platform application fee
        // rides along when one is set. Everyone else keeps the
        // platform-gateway charge exactly as before. The product
        // differs by side: the platform session references the
        // platform's product, while a connected account has no such
        // product — its session carries the product inline
        // (product_data), which Stripe creates on that account.
        const { directChargeParams } = await import("./provider");
        const direct = directChargeParams(connectRecord, reserved.amount, platformFeeBps());
        let productId = "";
        if (!direct) {
          const prices = await stripe.prices.list({
            lookup_keys: ["roofing_invoice_base"],
            limit: 1,
          });
          const price = prices.data[0];
          if (!price) throw new Error("Roofing payment product is not configured");
          productId = typeof price.product === "string" ? price.product : price.product.id;
        }
        const sessionAccountOptions = direct
          ? { stripeAccount: direct.stripeAccountId }
          : undefined;
        const session = await stripe.checkout.sessions.create(
          {
            mode: "payment",
            ui_mode: "embedded_page",
            payment_method_types: ["card"],
            line_items: [
              {
                price_data: direct
                  ? {
                      currency: "usd",
                      product_data: { name: "Invoice payment", description },
                      unit_amount: reserved.amount,
                      tax_behavior: "inclusive" as const,
                    }
                  : {
                      currency: "usd",
                      product: productId,
                      unit_amount: reserved.amount,
                      tax_behavior: "inclusive" as const,
                    },
                quantity: 1,
              },
            ],
            automatic_tax: { enabled: true },
            billing_address_collection: "required",
            return_url: `${origin}/invoice/${data.token}?session_id={CHECKOUT_SESSION_ID}`,
            payment_intent_data: {
              description,
              ...(direct?.applicationFeeAmount !== undefined
                ? { application_fee_amount: direct.applicationFeeAmount }
                : {}),
              // The intent carries the invoice association so
              // payment events on the connected account (where no
              // session event may be subscribed) can be recorded
              // against the right checkout — the Connect webhook
              // keys on exactly this metadata.
              metadata: {
                invoiceId: invoice.id,
                checkoutId: reserved.id,
                environment: data.environment,
              },
            },
            metadata: {
              invoiceId: invoice.id,
              checkoutId: reserved.id,
              environment: data.environment,
              ...(direct ? { stripeConnectAccount: direct.stripeAccountId } : {}),
            },
            expires_at: Math.floor(Date.now() / 1000) + 1800,
          },
          {
            idempotencyKey: `invoice-checkout-${reserved.id}`,
            ...(sessionAccountOptions ?? {}),
          },
        );
        if (!session.client_secret) {
          await stripe.checkout.sessions.expire(session.id, undefined, sessionAccountOptions);
          throw new Error("Stripe checkout did not return a client secret");
        }
        const { data: registered, error } = await supabaseAdmin
          .from("invoice_checkouts")
          .update({ session_id: session.id })
          .eq("id", reserved.id)
          .eq("company_id", invoice.company_id)
          .eq("status", "pending")
          .select("id")
          .maybeSingle();
        if (error || !registered) {
          await stripe.checkout.sessions.expire(session.id, undefined, sessionAccountOptions);
          throw new Error(
            error
              ? "Could not register checkout; please try again"
              : "Checkout reservation changed before registration; please try again",
          );
        }
        return { clientSecret: session.client_secret };
      } catch (error) {
        const { error: failureError } = await supabaseAdmin
          .from("invoice_checkouts")
          .update({ status: "failed" })
          .eq("id", reserved.id)
          .eq("company_id", invoice.company_id)
          .eq("status", "pending");
        if (failureError)
          throw new Error(
            "Checkout setup failed and its reservation could not be released; owner review required",
          );
        throw error;
      }
    } catch (error) {
      return { error: getStripeErrorMessage(error) };
    }
  },

  async reconcileInvoiceCheckout(sessionId, environment) {
    const { reconcileInvoiceSession } = await import("../invoice-payments.server");
    return reconcileInvoiceSession(sessionId, environment);
  },

  async refundInvoicePayment(input) {
    const { createStripeClient, getStripeErrorMessage } = await import("../stripe.server");
    try {
      const stripe = createStripeClient(input.environment);
      // The refund is created wherever the original charge lives.
      // A direct charge (Stripe Connect) lives on the company's
      // connected account — resolved from the payment's company —
      // and is refunded there, with the application fee refunded
      // proportionally when one was taken. A charge taken before
      // the company connected (or before the direct-charge switch)
      // lives on the platform account; the session lookup tries
      // the connected account first and falls back, so both
      // histories refund correctly.
      let stripeAccount: string | undefined;
      if (input.companyId) {
        const { loadStripeConnectRecord } = await import("./provider.server");
        const record = await loadStripeConnectRecord(input.companyId, input.environment);
        stripeAccount = record?.stripeAccountId;
      }
      // Our payment rows carry the checkout session id; the refund
      // itself is created against the session's PaymentIntent.
      const { session, onConnectedAccount } = await retrieveCheckoutSession(
        stripe,
        input.providerSessionId,
        stripeAccount,
      );
      const paymentIntent =
        typeof session.payment_intent === "string"
          ? session.payment_intent
          : session.payment_intent?.id;
      if (!paymentIntent) return { error: "This payment has no card payment to refund." };
      const accountOptions = onConnectedAccount && stripeAccount ? { stripeAccount } : undefined;
      const intent = await stripe.paymentIntents.retrieve(paymentIntent, undefined, accountOptions);
      // A legacy destination charge settled through the platform
      // into the company's account: reversing the transfer pulls
      // the refund back from that account instead of leaving the
      // platform holding the difference. Direct charges have no
      // transfer — the refund on the connected account IS the
      // money moving back.
      const wasDestinationCharge =
        !onConnectedAccount && Boolean(intent.transfer_data?.destination);
      const feeWasTaken = onConnectedAccount && (intent.application_fee_amount ?? 0) > 0;
      const refund = await stripe.refunds.create(
        {
          payment_intent: paymentIntent,
          amount: input.amountCents,
          ...(feeWasTaken ? { refund_application_fee: true } : {}),
          ...(wasDestinationCharge ? { reverse_transfer: true } : {}),
          metadata: { invoicePaymentId: input.paymentId },
        },
        {
          // Retrying the same logical refund (same payment, same
          // resulting refunded total) replays instead of doubling.
          idempotencyKey: `invoice-refund-${input.paymentId}-${input.totalRefundedAfterCents}`,
          ...(accountOptions ?? {}),
        },
      );
      const status =
        refund.status === "succeeded"
          ? "succeeded"
          : refund.status === "failed" || refund.status === "canceled"
            ? "failed"
            : "pending";
      return { providerRefundId: refund.id, status } as const;
    } catch (error) {
      return { error: getStripeErrorMessage(error) };
    }
  },

  async retrieveInPersonPayment(paymentIntentId, environment, options) {
    const { createStripeClient, getStripeErrorMessage } = await import("../stripe.server");
    try {
      const stripe = createStripeClient(environment);
      // Tap-to-pay intents the companion app creates for a company
      // with a connected Stripe account live on THAT account; the
      // read needs the Stripe-Account header (the SDK's
      // stripeAccount option). No connected account — the intent is
      // on the platform account, read exactly as before.
      let stripeAccount: string | undefined;
      if (options?.companyId) {
        const { loadStripeConnectRecord } = await import("./provider.server");
        const record = await loadStripeConnectRecord(options.companyId, environment);
        stripeAccount = record?.stripeAccountId;
      }
      const intent = await stripe.paymentIntents.retrieve(
        paymentIntentId,
        undefined,
        stripeAccount ? { stripeAccount } : undefined,
      );
      return {
        status: intent.status,
        amountReceivedCents: intent.amount_received ?? null,
        currency: intent.currency ?? null,
      };
    } catch (error) {
      return { error: getStripeErrorMessage(error) };
    }
  },
};
