// tenant-audit: reviewed — public checkout operations are capability-token scoped to an issued invoice; checkout reads and lifecycle writes are company-scoped, settlement validates invoice/session/environment association, and cancellation requires same-company accounting membership.
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const checkoutSchema = z.object({
  token: z.string().uuid(),
  kind: z.enum(["deposit", "balance", "installment"]),
  environment: z.enum(["sandbox", "live"]),
});
export const createInvoiceCheckout = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) => checkoutSchema.parse(input))
  .handler(async ({ data }) => {
    // The Stripe card flow now runs behind the payment layer's
    // provider interface (src/lib/payments/stripe-provider.server.ts)
    // — the adapter carries this handler's original logic unchanged.
    const { stripeInvoicePaymentProvider } = await import("./payments/stripe-provider.server");
    return stripeInvoicePaymentProvider.createInvoiceCheckout({
      token: data.token,
      kind: data.kind,
      environment: data.environment,
      origin: new URL(getRequest().url).origin,
    });
  });

export const confirmInvoiceCheckout = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        token: z.string().uuid(),
        session_id: z.string().regex(/^cs_[a-zA-Z0-9_]+$/),
        environment: z.enum(["sandbox", "live"]),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const { getStripeErrorMessage } = await import("./stripe.server");
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: invoice, error: invoiceError } = await supabaseAdmin
        .from("crm_invoices")
        .select("id,company_id")
        .eq("token", data.token)
        .eq("environment", data.environment)
        .eq("status", "issued")
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();
      if (invoiceError) throw new Error("Could not verify invoice");
      if (!invoice) return { error: "Invoice unavailable" };
      const { data: checkout, error: checkoutError } = await supabaseAdmin
        .from("invoice_checkouts")
        .select("id")
        .eq("session_id", data.session_id)
        .eq("invoice_id", invoice.id)
        .eq("company_id", invoice.company_id)
        .eq("environment", data.environment)
        .maybeSingle();
      if (checkoutError) throw new Error("Could not verify payment session");
      if (!checkout) return { error: "Payment session does not belong to this invoice" };
      const { stripeInvoicePaymentProvider } = await import("./payments/stripe-provider.server");
      return {
        paid: await stripeInvoicePaymentProvider.reconcileInvoiceCheckout(
          data.session_id,
          data.environment,
        ),
      };
    } catch (error) {
      return { error: getStripeErrorMessage(error) };
    }
  });

export const cancelInvoiceCheckout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ invoice_id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { createStripeClient, getStripeErrorMessage } = await import("./stripe.server");
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: invoice, error: invoiceError } = await supabaseAdmin
        .from("crm_invoices")
        .select("id,company_id")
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
      if (!membership) return { error: "You do not have access to this company's invoices" };
      const { data: checkout, error: checkoutError } = await supabaseAdmin
        .from("invoice_checkouts")
        .select("id,session_id,environment")
        .eq("invoice_id", data.invoice_id)
        .eq("company_id", invoice.company_id)
        .eq("status", "pending")
        .maybeSingle();
      if (checkoutError) throw new Error("Could not load pending checkout");
      if (!checkout) return { ok: true };
      if (!checkout.session_id) return { error: "Checkout is being prepared; please wait" };
      const env = z.enum(["sandbox", "live"]).parse(checkout.environment);
      const stripe = createStripeClient(env);
      // A direct-charge session lives on the company's connected
      // account; the read and the expire must address that account.
      const { loadStripeConnectRecord } = await import("./payments/provider.server");
      const connectRecord = await loadStripeConnectRecord(invoice.company_id, env);
      const accountOptions = connectRecord
        ? { stripeAccount: connectRecord.stripeAccountId }
        : undefined;
      const session = await stripe.checkout.sessions.retrieve(
        checkout.session_id,
        undefined,
        accountOptions,
      );
      if (session.payment_status === "paid") {
        const { reconcileInvoiceSession } = await import("./invoice-payments.server");
        await reconcileInvoiceSession(checkout.session_id, env, {
          stripeAccount: connectRecord?.stripeAccountId,
        });
        return { ok: true };
      }
      if (session.status === "complete")
        return { error: "Payment is processing and cannot be canceled yet" };
      if (session.status === "open")
        await stripe.checkout.sessions.expire(checkout.session_id, undefined, accountOptions);
      const { data: expired, error } = await supabaseAdmin
        .from("invoice_checkouts")
        .update({ status: "expired" })
        .eq("id", checkout.id)
        .eq("company_id", invoice.company_id)
        .eq("status", "pending")
        .select("id")
        .maybeSingle();
      if (error) throw error;
      if (!expired) {
        const { data: current, error: currentError } = await supabaseAdmin
          .from("invoice_checkouts")
          .select("status")
          .eq("id", checkout.id)
          .eq("company_id", invoice.company_id)
          .maybeSingle();
        if (currentError) throw new Error("Could not verify checkout status after cancellation");
        if (current?.status === "paid" || current?.status === "expired") return { ok: true };
        return { error: "Checkout status changed. Refresh the invoice before trying again." };
      }
      return { ok: true };
    } catch (error) {
      return { error: getStripeErrorMessage(error) };
    }
  });
