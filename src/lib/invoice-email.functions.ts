// tenant-audit: reviewed — the owner-initiated invoice send. The
// caller's same-company accounting membership is verified against
// the invoice's company before any send; the recipient is the
// invoice's own snapshot email, never caller-supplied. When the
// server's email isn't configured the function returns a plain
// not-configured result (no throw) so the UI can keep the existing
// mailto-draft behavior and say so.
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const sendInvoiceByEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ invoice_id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: invoice, error: invoiceError } = await supabaseAdmin
      .from("crm_invoices")
      .select("id,company_id,customer_email,status")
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
    if (invoice.status !== "issued") throw new Error("Issue the invoice before sending it");
    if (!invoice.customer_email) throw new Error("This invoice has no customer email address");
    const { sendInvoiceEmailNow } = await import("./invoice-email.server");
    const result = await sendInvoiceEmailNow({
      invoiceId: data.invoice_id,
      kind: "invoice_sent",
      // A manual send is its own log event every time; the
      // automation's dedupe keys on '' / payment ids and is
      // unaffected.
      reference: `manual-${crypto.randomUUID()}`,
      origin: new URL(getRequest().url).origin,
    });
    if (result.outcome === "not-configured")
      return { sent: false as const, reason: "not-configured" as const };
    if (result.outcome === "sent") return { sent: true as const, to: invoice.customer_email };
    if (result.outcome === "failed") throw new Error(`Email could not be sent: ${result.detail}`);
    throw new Error("Invoice could not be sent");
  });
