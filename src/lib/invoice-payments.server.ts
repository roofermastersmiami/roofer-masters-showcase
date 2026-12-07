import { createStripeClient, type StripeEnv } from "./stripe.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

// Both verified webhooks and the customer return flow use the same idempotent settlement path.
export async function reconcileInvoiceSession(sessionId: string, environment: StripeEnv) {
  const session = await createStripeClient(environment).checkout.sessions.retrieve(sessionId);
  if (session.payment_status !== "paid") return false;
  if (
    session.mode !== "payment" ||
    session.currency !== "usd" ||
    session.amount_total === null ||
    session.amount_total <= 0 ||
    session.metadata?.["environment"] !== environment
  )
    throw new Error("Payment currency, amount, or environment mismatch");
  const { data: checkout, error: checkoutError } = await supabaseAdmin
    .from("invoice_checkouts")
    .select("id,invoice_id,company_id")
    .eq("session_id", sessionId)
    .eq("environment", environment)
    .maybeSingle();
  if (checkoutError)
    throw new Error("Could not verify the payment checkout; owner review required");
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
