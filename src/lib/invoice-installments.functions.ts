// tenant-audit: reviewed — draw-schedule writes for invoices. The
// caller's same-company accounting membership is verified before the
// RPC is invoked, and set_invoice_installments re-checks it against
// the locked invoice row and derives company_id from that row, never
// from the caller. Schedule reads for the owner UI go through the
// member-read RLS policy on crm_invoice_installments.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { installmentScheduleSchema } from "./invoice-installments";

export const setInvoiceInstallments = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ invoice_id: z.string().uuid(), installments: installmentScheduleSchema }).parse(input),
  )
  .handler(async ({ data, context }) => {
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
    if (!membership) throw new Error("You do not have access to this company's invoices");
    // set_invoice_installments arrives with migration 0103; the
    // generated types predate it, so the call goes through an
    // untyped handle (the pattern the 0098 language reads use).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: saved, error } = await (context.supabase as any).rpc(
      "set_invoice_installments",
      {
        p_invoice_id: data.invoice_id,
        p_installments: data.installments.map((item) => ({
          name: item.name,
          percent: item.percent,
          due_date: item.due_date,
        })),
      },
    );
    if (error) throw new Error(error.message);
    return { installments: saved };
  });
