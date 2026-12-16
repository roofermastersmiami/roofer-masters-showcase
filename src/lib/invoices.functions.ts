// tenant-audit: reviewed — invoice creation derives company_id from the authorized lead and validates proposal company/lead; status changes verify same-company accounting membership before invoking the independently guarded RPC. Public invoice reads use an unguessable expiring capability token and return a restricted field set.
import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";
import { invoiceSchema, invoiceTotals } from "./crm-schema";
import type { CompanyBranding } from "./company-branding";

type InvoiceInsert = Database["public"]["Tables"]["crm_invoices"]["Insert"];

export const createInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => invoiceSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: lead, error: leadError } = await context.supabase
      .from("leads")
      .select("name,email,address,company_id")
      .eq("id", data.lead_id)
      .maybeSingle();
    if (leadError) throw new Error("Could not verify customer details");
    if (!lead?.company_id) throw new Error("Customer is not assigned to a company");

    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("role")
      .eq("company_id", lead.company_id)
      .eq("user_id", context.userId)
      .in("role", ["owner", "admin", "accounting"])
      .maybeSingle();
    if (membershipError) throw new Error("Could not verify accounting permissions");
    if (!membership) throw new Error("You do not have access to this company's invoices");

    let propertyId: string | null = null;
    if (data.proposal_id) {
      const { data: proposal, error: proposalError } = await context.supabase
        .from("proposals")
        .select("lead_id,is_template,property_id,company_id")
        .eq("id", data.proposal_id)
        .maybeSingle();
      if (proposalError) throw new Error("Could not verify proposal details");
      if (
        !proposal ||
        proposal.is_template ||
        proposal.lead_id !== data.lead_id ||
        proposal.company_id !== lead.company_id
      )
        throw new Error("Proposal must belong to this customer and company");
      propertyId = proposal.property_id;
    }

    const totals = invoiceTotals(data.items, data.tax_percent);
    const depositCents = Math.round(totals.total * (data.deposit_percent / 100));
    if (!Number.isSafeInteger(depositCents) || depositCents < 0 || depositCents > totals.total) {
      throw new Error("Invoice deposit exceeds the supported amount");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // `language` (migration 0098) is not in the generated types yet;
    // the cast keeps the typed write while the field rides along to
    // the database at runtime.
    const invoiceInsert = {
      company_id: lead.company_id,
      lead_id: data.lead_id,
      proposal_id: data.proposal_id,
      property_id: propertyId,
      title: data.title,
      customer_name: lead.name,
      customer_email: lead.email ?? "",
      customer_address: lead.address ?? "",
      items: data.items,
      subtotal_cents: totals.subtotal,
      tax_cents: totals.tax,
      total_cents: totals.total,
      deposit_cents: depositCents,
      due_date: data.due_date,
      notes: data.notes,
      environment: data.environment,
      language: data.language,
    } as InvoiceInsert;
    const { data: invoice, error } = await supabaseAdmin
      .from("crm_invoices")
      .insert(invoiceInsert)
      .select("id")
      .single();
    if (error || !invoice) throw new Error("Could not save invoice");
    return invoice;
  });
export const changeInvoiceStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ id: z.string().uuid(), status: z.enum(["issued", "void"]) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: invoice, error: invoiceError } = await supabaseAdmin
      .from("crm_invoices")
      .select("id,company_id")
      .eq("id", data.id)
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
    const { data: changed, error } = await context.supabase.rpc("set_invoice_status", {
      p_invoice_id: data.id,
      p_status: data.status,
    });
    if (error || !changed) throw new Error(error?.message ?? "Invoice cannot be changed");
    return { ok: true };
  });
export const getSharedInvoice = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => z.object({ token: z.string().uuid() }).parse(input))
  .handler(async ({ data }) => {
    setResponseHeader("Cache-Control", "private, no-store");
    setResponseHeader("Referrer-Policy", "no-referrer");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: invoice, error } = await supabaseAdmin
      .from("crm_invoices")
      .select(
        "number,title,customer_name,items,subtotal_cents,tax_cents,total_cents,deposit_cents,paid_cents,due_date,notes,environment",
      )
      .eq("token", data.token)
      .eq("status", "issued")
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (error) throw new Error("Could not load shared invoice");
    if (!invoice) return null;
    // The invoice's customer-document language (migration 0098) rides
    // in a separate tolerant read: the generated types predate the
    // column, and the payment page must keep working (in English)
    // until the migration is applied.
    let language: string | null = null;
    try {
      const langResult = await (supabaseAdmin as any)
        .from("crm_invoices")
        .select("language")
        .eq("token", data.token)
        .maybeSingle();
      if (!langResult.error) language = langResult.data?.language ?? null;
    } catch {
      language = null;
    }
    // Bank-payment availability (payment layer, migration 0102): the
    // page may offer "pay by bank" only when the invoice's company
    // has chosen a bank provider, switched it on AND connected its
    // own account — the payment layer's rule, computed server-side.
    // Tolerant in the direction of today: any failure (including the
    // settings tables not existing yet) means not offered, and the
    // page renders exactly as it always has.
    let achAvailable = false;
    let invoiceId: string | null = null;
    let companyId: string | null = null;
    try {
      const companyResult = await (supabaseAdmin as any)
        .from("crm_invoices")
        .select("id,company_id")
        .eq("token", data.token)
        .maybeSingle();
      companyId = (companyResult.data?.company_id as string | null | undefined) ?? null;
      invoiceId = (companyResult.data?.id as string | null | undefined) ?? null;
      if (!companyResult.error && companyId) {
        const { resolveCompanyPaymentOptions } = await import("./payments/provider.server");
        const environment = invoice.environment === "live" ? "live" : "sandbox";
        const options = await resolveCompanyPaymentOptions(companyId, environment);
        achAvailable = options.achAvailable;
      }
    } catch {
      achAvailable = false;
    }
    // Draw schedule (phase 2, migration 0103): the public-safe draw
    // rows ride along so the page can collect the currently-due
    // installment. Tolerant like the reads above — before the
    // migration applies there are simply no rows, and the page falls
    // back to deposit + balance exactly as before.
    let installments: {
      position: number;
      name: string;
      percent: number;
      amount_cents: number;
      paid_cents: number;
      due_date: string | null;
    }[] = [];
    try {
      if (invoiceId) {
        const instResult = await (supabaseAdmin as any)
          .from("crm_invoice_installments")
          .select("position,name,percent,amount_cents,paid_cents,due_date")
          .eq("invoice_id", invoiceId)
          .order("position", { ascending: true });
        if (!instResult.error && Array.isArray(instResult.data))
          installments = instResult.data.map((row: Record<string, unknown>) => ({
            position: Number(row["position"]),
            name: String(row["name"] ?? ""),
            percent: Number(row["percent"]),
            amount_cents: Number(row["amount_cents"]),
            paid_cents: Number(row["paid_cents"]),
            due_date: (row["due_date"] as string | null) ?? null,
          }));
      }
    } catch {
      installments = [];
    }
    // The page wears the ISSUING company's brand (name + uploaded
    // logo) and carries that company's own phone for its footer and
    // the downloaded PDF — both resolved from the invoice's own
    // company_id, never the platform operator's (PR #495 branding +
    // white-label sweep, Dec 2026). Tolerant like the reads above: a
    // failed read leaves the identity empty rather than substituting
    // anyone else's.
    let company: (CompanyBranding & { phone: string | null }) | null = null;
    try {
      if (companyId) {
        const { loadCompanyBranding } = await import("./company-branding.server");
        const { loadCompanyIdentity } = await import("./company-identity");
        const branding = await loadCompanyBranding(supabaseAdmin, companyId);
        const identity = await loadCompanyIdentity(supabaseAdmin as never, companyId).catch(() => ({
          name: "",
          phone: null as string | null,
        }));
        company = {
          name: branding?.name || identity.name,
          logoUrl: branding?.logoUrl ?? null,
          primaryColor: branding?.primaryColor ?? null,
          phone: identity.phone,
        };
      }
    } catch {
      company = null;
    }
    return { ...invoice, language, ach_available: achAvailable, installments, company };
  });
