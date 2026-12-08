// tenant-audit: reviewed — collect-in-person (tap-to-pay)
// allocation. The caller's same-company accounting membership is
// verified against the invoice's company; the company must have
// tap-to-pay genuinely available (settings on + card rail
// connected, the provider.ts rule) or the function refuses with
// the settings page's own blocker text; and the amount recorded is
// Stripe's own amount_received on a succeeded PaymentIntent — the
// caller supplies only the intent's id, never an amount, so a
// typed-in number can never inflate a balance. Recording goes
// through record_terminal_payment (migration 0106), which is
// idempotent on the PaymentIntent id.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { SupabaseClient } from "@supabase/supabase-js";

export const recordTapToPayPayment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z
      .object({
        invoice_id: z.string().uuid(),
        payment_intent_id: z.string().regex(/^pi_[a-zA-Z0-9_]+$/),
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as unknown as SupabaseClient;
    const { data: invoice, error: invoiceError } = await supabaseAdmin
      .from("crm_invoices")
      .select("id,company_id,environment,status")
      .eq("id", data.invoice_id)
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
    if (invoice.status !== "issued")
      throw new Error("Issue the invoice before recording a payment");

    const environment = z.enum(["sandbox", "live"]).parse(invoice.environment);
    const { resolveCompanyPaymentOptions } = await import("./payments/provider.server");
    const { railBlocker } = await import("./payments/provider");
    const options = await resolveCompanyPaymentOptions(invoice.company_id, environment);
    if (!options.rails.includes("tap_to_pay")) {
      throw new Error(
        railBlocker("tap_to_pay", options.settings, options.connections) ??
          "Tap to pay isn't available for this company.",
      );
    }

    const { stripeInvoicePaymentProvider } = await import("./payments/stripe-provider.server");
    const intent = await stripeInvoicePaymentProvider.retrieveInPersonPayment(
      data.payment_intent_id,
      environment,
      { companyId: invoice.company_id },
    );
    if ("error" in intent) throw new Error(intent.error);
    if (intent.status !== "succeeded")
      throw new Error(
        "Stripe doesn't show this tap payment as completed yet — check the payment in Stripe and try again once it succeeds.",
      );
    if (intent.currency !== "usd" || !intent.amountReceivedCents)
      throw new Error("This payment isn't a completed USD tap payment.");

    const { data: paymentId, error: recordError } = await admin.rpc("record_terminal_payment", {
      p_invoice_id: invoice.id,
      p_payment_intent_id: data.payment_intent_id,
      p_amount_cents: intent.amountReceivedCents,
      p_environment: environment,
    });
    if (recordError || !paymentId)
      throw new Error(recordError?.message ?? "Could not record the tap payment");
    return { payment_id: paymentId as string, amount_cents: intent.amountReceivedCents };
  });
