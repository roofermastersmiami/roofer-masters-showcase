// tenant-audit: reviewed — the Stripe invoice-payment provider behind
// the payment layer. Public checkout operations are capability-token
// scoped to an issued invoice; checkout reads and lifecycle writes
// are company-scoped, settlement validates invoice/session/
// environment association, and amounts come only from the
// reserve_invoice_checkout RPC. This adapter is the original
// createInvoiceCheckout logic moved behind the provider interface
// unchanged — the Stripe behavior (embedded checkout, idempotency
// keys, pending-session reuse, reservation release on failure) is
// byte-for-byte the behavior the CRM has run in production.
import { z } from "zod";
import { PAYMENT_PROVIDER_CATALOG } from "./provider";
import type {
  CreateInvoiceCheckoutInput,
  CreateInvoiceCheckoutResult,
  InvoicePaymentProvider,
} from "./invoice-provider.server";

export const stripeInvoicePaymentProvider: InvoicePaymentProvider = {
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
        const session = await stripe.checkout.sessions.retrieve(pending.session_id);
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
        const prices = await stripe.prices.list({
          lookup_keys: ["roofing_invoice_base"],
          limit: 1,
        });
        const price = prices.data[0];
        if (!price) throw new Error("Roofing payment product is not configured");
        const productId = typeof price.product === "string" ? price.product : price.product.id;
        const origin = input.origin;
        const description = `Roofer Masters invoice RM-${invoice.number} — ${invoice.title}`;
        const session = await stripe.checkout.sessions.create(
          {
            mode: "payment",
            ui_mode: "embedded_page",
            payment_method_types: ["card"],
            line_items: [
              {
                price_data: {
                  currency: "usd",
                  product: productId,
                  unit_amount: reserved.amount,
                  tax_behavior: "inclusive",
                },
                quantity: 1,
              },
            ],
            automatic_tax: { enabled: true },
            billing_address_collection: "required",
            return_url: `${origin}/invoice/${data.token}?session_id={CHECKOUT_SESSION_ID}`,
            payment_intent_data: { description },
            metadata: {
              invoiceId: invoice.id,
              checkoutId: reserved.id,
              environment: data.environment,
            },
            expires_at: Math.floor(Date.now() / 1000) + 1800,
          },
          { idempotencyKey: `invoice-checkout-${reserved.id}` },
        );
        if (!session.client_secret) {
          await stripe.checkout.sessions.expire(session.id);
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
          await stripe.checkout.sessions.expire(session.id);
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
      // Our payment rows carry the checkout session id; the refund
      // itself is created against the session's PaymentIntent.
      const session = await stripe.checkout.sessions.retrieve(input.providerSessionId);
      const paymentIntent =
        typeof session.payment_intent === "string"
          ? session.payment_intent
          : session.payment_intent?.id;
      if (!paymentIntent)
        return { error: "This payment has no card payment to refund." };
      const refund = await stripe.refunds.create(
        {
          payment_intent: paymentIntent,
          amount: input.amountCents,
          metadata: { invoicePaymentId: input.paymentId },
        },
        {
          // Retrying the same logical refund (same payment, same
          // resulting refunded total) replays instead of doubling.
          idempotencyKey: `invoice-refund-${input.paymentId}-${input.totalRefundedAfterCents}`,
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

  async retrieveInPersonPayment(paymentIntentId, environment) {
    const { createStripeClient, getStripeErrorMessage } = await import("../stripe.server");
    try {
      const intent = await createStripeClient(environment).paymentIntents.retrieve(paymentIntentId);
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
