// tenant-audit: reviewed — the owner-initiated invoice refund. The
// caller's same-company accounting membership is verified against
// the payment's invoice before anything runs; only Stripe payments
// can be refunded through a provider (manual payments were never
// charged by one, so there is nothing for a provider to give
// back). The amount is validated against the payment's remaining
// refundable balance here and again, under row locks, in
// apply_invoice_refund; the provider's answer is recorded exactly
// as reported and the ledger moves only through
// finalize_invoice_refund.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { SupabaseClient } from "@supabase/supabase-js";
import { refundableRemainingCents, validateRefundAmount } from "./invoice-refunds";

export const refundInvoicePayment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        payment_id: z.string().uuid(),
        amount_cents: z.number().int().positive().optional(),
        reason: z.string().trim().max(500).optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as unknown as SupabaseClient;
    const { data: payment, error: paymentError } = await supabaseAdmin
      .from("invoice_payments")
      .select("id,invoice_id,amount_cents,method,provider_event_id")
      .eq("id", data.payment_id)
      .maybeSingle();
    if (paymentError || !payment) throw new Error("Could not load the payment to refund");
    const { data: invoice, error: invoiceError } = await supabaseAdmin
      .from("crm_invoices")
      .select("id,company_id,environment")
      .eq("id", payment.invoice_id)
      .maybeSingle();
    if (invoiceError || !invoice?.company_id) throw new Error("Could not verify invoice company");
    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("role")
      .eq("company_id", invoice.company_id)
      .eq("user_id", context.userId)
      .in("role", ["owner", "admin", "accounting"])
      .maybeSingle();
    if (membershipError) throw new Error("Could not verify accounting permissions");
    if (!membership) throw new Error("You do not have access to this company's invoices");
    if (payment.method !== "stripe")
      throw new Error(
        "Only card payments can be refunded here — this payment was recorded manually, so there is no provider charge to return.",
      );
    if (!payment.provider_event_id)
      throw new Error("This payment has no provider session to refund against");

    const { data: refundRows, error: refundsError } = await admin
      .from("invoice_refunds")
      .select("amount_cents,status")
      .eq("payment_id", payment.id);
    if (refundsError) throw new Error("Could not load this payment's refunds");
    const remaining = refundableRemainingCents(payment.amount_cents, refundRows ?? []);
    const amount = data.amount_cents ?? remaining;
    const invalid = validateRefundAmount(amount, remaining);
    if (invalid) throw new Error(invalid);

    const environment = z.enum(["sandbox", "live"]).parse(invoice.environment);
    const { stripeInvoicePaymentProvider } = await import("./payments/stripe-provider.server");
    const result = await stripeInvoicePaymentProvider.refundInvoicePayment({
      providerSessionId: payment.provider_event_id,
      environment,
      companyId: invoice.company_id,
      paymentId: payment.id,
      amountCents: amount,
      reason: data.reason ?? "",
      totalRefundedAfterCents: payment.amount_cents - remaining + amount,
    });
    if ("error" in result) throw new Error(result.error);

    const { data: refundId, error: applyError } = await admin.rpc("apply_invoice_refund", {
      p_payment_id: payment.id,
      p_provider: "stripe",
      p_provider_refund_id: result.providerRefundId,
      p_amount_cents: amount,
      p_reason: data.reason ?? "",
      p_status: result.status,
    });
    if (applyError || !refundId)
      throw new Error(
        "Stripe accepted the refund but it could not be recorded; owner review required",
      );
    if (result.status === "succeeded") {
      const { error: finalizeError } = await admin.rpc("finalize_invoice_refund", {
        p_provider_refund_id: result.providerRefundId,
      });
      if (finalizeError)
        throw new Error("The refund succeeded but its balance update needs owner review");
    }
    return { refund_id: refundId as string, status: result.status };
  });
