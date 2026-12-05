// tenant-audit: reviewed — save/delete delegate to SECURITY DEFINER RPCs
// that derive the company from the caller's own membership; the customer
// ensure below verifies same-company membership before any service-role
// write and scopes every write to the source lead's company.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { customerSchema } from "./crm-foundation";
import { applyCustomerEnsure, createSupabaseEnsureStore } from "./customer-ensure.server";
export const saveCustomer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => customerSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: id, error } = await context.supabase.rpc("save_crm_customer", {
      p_customer: data,
    });
    if (error || !id) throw new Error("Could not save this customer");
    return { id };
  });

/** Delete only an unlinked CRM customer; the source lead is retained. */
export const deleteCustomer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: deletedId, error } = await context.supabase.rpc("delete_crm_customer", {
      p_customer_id: data.id,
    });
    if (error || !deletedId) {
      throw new Error(error?.message || "Could not delete this customer");
    }
    return { id: deletedId };
  });

/**
 * Guarantee the lead has exactly one complete, linked CRM customer,
 * creating or linking one if needed. Idempotent — safe to call whenever
 * a lead converts (proposal signed, job created) and to re-run freely.
 */
export const ensureCustomerForLead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ leadId: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { data: lead, error: leadError } = await context.supabase
      .from("leads")
      .select("id, company_id")
      .eq("id", data.leadId)
      .maybeSingle();
    if (leadError) throw new Error("Could not verify lead");
    if (!lead?.company_id) throw new Error("Lead unavailable");
    const { data: membership, error: membershipError } = await context.supabase
      .from("crm_company_memberships")
      .select("role")
      .eq("company_id", lead.company_id)
      .eq("user_id", context.userId)
      .in("role", ["owner", "admin", "office", "sales"])
      .maybeSingle();
    if (membershipError) throw new Error("Could not verify company permissions");
    if (!membership) throw new Error("You do not have access to this company's customers");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const result = await applyCustomerEnsure(createSupabaseEnsureStore(supabaseAdmin), data.leadId);
    if (!result) throw new Error("Lead unavailable");
    return result;
  });
