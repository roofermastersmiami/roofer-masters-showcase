import { createStripeClient, type StripeEnv } from "./stripe.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

// Both verified webhooks and the customer return flow use the same idempotent settlement path.
// A session created as a Stripe Connect DIRECT charge lives on the
// company's connected account, so reading it back needs the
// Stripe-Account header. The account is resolved, in order: an
// explicit caller-supplied account (the Connect webhook's event
// account), then the checkout row's company's stored connected
// account. Sessions on the platform account resolve to no account
// and read exactly as before.
export async function reconcileInvoiceSession(
  sessionId: string,
  environment: StripeEnv,
  options?: { stripeAccount?: string | undefined },
) {
  const { data: checkout, error: checkoutError } = await supabaseAdmin
    .from("invoice_checkouts")
    .select("id,invoice_id,company_id")
    .eq("session_id", sessionId)
    .eq("environment", environment)
    .maybeSingle();
  if (checkoutError)
    throw new Error("Could not verify the payment checkout; owner review required");
  let stripeAccount = options?.stripeAccount;
  if (!stripeAccount && checkout?.company_id) {
    const { loadStripeConnectRecord } = await import("./payments/provider.server");
    const record = await loadStripeConnectRecord(checkout.company_id, environment);
    stripeAccount = record?.stripeAccountId;
  }
  const session = await createStripeClient(environment).checkout.sessions.retrieve(
    sessionId,
    undefined,
    stripeAccount ? { stripeAccount } : undefined,
  );
  if (session.payment_status !== "paid") return false;
  if (
    session.mode !== "payment" ||
    session.currency !== "usd" ||
    session.amount_total === null ||
    session.amount_total <= 0 ||
    session.metadata?.["environment"] !== environment
  )
    throw new Error("Payment currency, amount, or environment mismatch");
  if (
    !checkout ||
    !checkout.company_id ||
    checkout.invoice_id !== session.metadata["invoiceId"] ||
    checkout.id !== session.metadata["checkoutId"]
  )
    throw new Error("Payment invoice mismatch");
  const { error } = await supabaseAdmin.rpc("settle_invoice_checkout", {
    p_session_id: sessionId,
    p_environment: environment,
    p_amount_cents: session.amount_total,
  });
  if (error) throw new Error("Payment received but could not be reconciled; owner review required");
  return true;
}

/**
 * A checkout session that ended without payment (expired, or an
 * async payment failed): the pending checkout row follows the
 * session so the invoice can offer a fresh checkout. Shared by the
 * platform webhook and the Connect webhook — with direct charges
 * the session lives on the connected account, but the row it maps
 * to is the same row either way. Returns true when a pending row
 * was closed.
 */
export async function markInvoiceCheckoutEnded(
  sessionId: string,
  environment: StripeEnv,
  status: "expired" | "failed",
): Promise<boolean> {
  const { data: checkout, error: lookupError } = await supabaseAdmin
    .from("invoice_checkouts")
    .select("id,company_id")
    .eq("session_id", sessionId)
    .eq("environment", environment)
    .eq("status", "pending")
    .maybeSingle();
  if (lookupError) throw lookupError;
  if (!checkout) return false;
  if (!checkout.company_id) throw new Error("Checkout company is missing");
  const { error } = await supabaseAdmin
    .from("invoice_checkouts")
    .update({ status })
    .eq("id", checkout.id)
    .eq("company_id", checkout.company_id)
    .eq("status", "pending");
  if (error) throw error;
  return true;
}

/**
 * A refund outcome reported by the Stripe webhook (charge.refunded):
 * the ledger moves only here and in the refund server function,
 * both through the same guarded RPCs — finalize applies the money
 * movement exactly once, fail only marks a pending refund the
 * provider gave up on. Refunds created outside the CRM (e.g. in the
 * Stripe dashboard) have no row; the RPCs no-op and return false.
 */
export async function reconcileStripeRefund(
  providerRefundId: string,
  status: string | null,
): Promise<boolean> {
  const admin = supabaseAdmin as unknown as import("@supabase/supabase-js").SupabaseClient;
  if (status === "succeeded") {
    const { data, error } = await admin.rpc("finalize_invoice_refund", {
      p_provider_refund_id: providerRefundId,
    });
    if (error) throw new Error("Refund could not be reconciled; owner review required");
    return data === true;
  }
  if (status === "failed" || status === "canceled") {
    const { data, error } = await admin.rpc("fail_invoice_refund", {
      p_provider_refund_id: providerRefundId,
    });
    if (error) throw new Error("Refund failure could not be recorded; owner review required");
    return data === true;
  }
  return false;
}

/**
 * A tap-to-pay (Terminal) payment the webhook reports as succeeded.
 * Only PaymentIntents the future companion app creates for invoice
 * collection — metadata source "tap_to_pay" with the invoice id and
 * environment stamped at creation — are auto-allocated; anything
 * else is ignored (the owner can still match it by hand through
 * recordTapToPayPayment). The amount recorded is Stripe's own
 * amount_received, and record_terminal_payment is idempotent on
 * the intent id, so redeliveries are no-ops.
 */
export async function reconcileTerminalPayment(
  intent: {
    id: string;
    status: string;
    amount_received: number | null;
    currency: string | null;
    metadata?: Record<string, string> | null;
  },
  environment: StripeEnv,
): Promise<boolean> {
  if (intent.status !== "succeeded") return false;
  if (intent.metadata?.["source"] !== "tap_to_pay") return false;
  if (intent.metadata?.["environment"] !== environment) return false;
  const invoiceId = intent.metadata?.["invoiceId"];
  if (!invoiceId || !intent.amount_received || intent.amount_received <= 0) return false;
  if (intent.currency !== "usd") return false;
  const admin = supabaseAdmin as unknown as import("@supabase/supabase-js").SupabaseClient;
  const { error } = await admin.rpc("record_terminal_payment", {
    p_invoice_id: invoiceId,
    p_payment_intent_id: intent.id,
    p_amount_cents: intent.amount_received,
    p_environment: environment,
  });
  if (error) throw new Error("Tap payment could not be recorded; owner review required");
  return true;
}

/**
 * A PaymentIntent outcome reported on a CONNECTED account (the
 * Connect webhook's payment_intent.succeeded /
 * payment_intent.payment_failed events — with direct charges these
 * fire on the company's account, never on the platform webhook).
 * Recording is keyed on the metadata the charge creation stamps on
 * the intent:
 *   - tap-to-pay intents (source "tap_to_pay") settle through
 *     reconcileTerminalPayment, exactly like platform-account taps.
 *   - invoice checkout intents (invoiceId + checkoutId) settle
 *     through their checkout session: the session id comes from
 *     the checkout row the metadata names, and settlement runs the
 *     same idempotent path as checkout.session.completed —
 *     whichever of the two events lands first settles, the other
 *     is a no-op.
 *   - anything else (no CRM metadata) is not ours to record.
 * A FAILED intent records nothing, deliberately: a declined card
 * inside an open checkout session is an attempt, not an outcome —
 * the customer can retry in the same session, and the session's
 * own lifecycle events (expired / async_payment_failed) own the
 * checkout row's ending. Returns true when a payment was recorded.
 */
export async function reconcileConnectedPaymentIntent(
  intent: {
    id: string;
    status: string;
    amount_received: number | null;
    currency: string | null;
    metadata?: Record<string, string> | null;
  },
  environment: StripeEnv,
  stripeAccountId?: string | null,
): Promise<boolean> {
  if (intent.metadata?.["source"] === "tap_to_pay")
    return reconcileTerminalPayment(intent, environment);
  if (intent.status !== "succeeded") return false;
  const invoiceId = intent.metadata?.["invoiceId"];
  const checkoutId = intent.metadata?.["checkoutId"];
  if (!invoiceId || !checkoutId) return false;
  if (intent.metadata?.["environment"] !== environment) return false;
  const { data: checkout, error: checkoutError } = await supabaseAdmin
    .from("invoice_checkouts")
    .select("session_id")
    .eq("id", checkoutId)
    .eq("invoice_id", invoiceId)
    .maybeSingle();
  if (checkoutError)
    throw new Error("Could not verify the payment checkout; owner review required");
  if (!checkout?.session_id) return false;
  return reconcileInvoiceSession(checkout.session_id, environment, {
    stripeAccount: stripeAccountId ?? undefined,
  });
}
