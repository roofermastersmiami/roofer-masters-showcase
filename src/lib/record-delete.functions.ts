// tenant-audit: reviewed — both deletes first read the record through the signed-in
// user's own access and check that user's role in the record's company. Leads are then
// deleted with the user's client (admin-only delete policy). Properties have no delete
// policy, so the service-role client deletes only the exact id + company already proven.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const idInput = (input: unknown) => z.object({ id: z.string().uuid() }).parse(input);

/** Delete a lead that has no projects, proposals, estimates or invoices. */
export const deleteLead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(idInput)
  .handler(async ({ data, context }) => {
    const { deleteLeadSafely } = await import("./record-delete.server");
    const auth = context.supabase;
    const count = async (
      table: "roof_jobs" | "proposals" | "roof_estimates" | "crm_invoices",
      leadId: string,
    ) => {
      const { count: total, error } = await auth
        .from(table)
        .select("id", { count: "exact", head: true })
        .eq("lead_id", leadId);
      if (error) throw new Error("Could not check what is linked to this lead");
      return total ?? 0;
    };
    return deleteLeadSafely(
      {
        getLead: async (id) => {
          const { data: lead, error } = await auth
            .from("leads")
            .select("id,company_id")
            .eq("id", id)
            .maybeSingle();
          if (error) throw new Error("Could not load this lead");
          return lead;
        },
        getRole: async (userId, companyId) => {
          const { data: membership, error } = await auth
            .from("crm_company_memberships")
            .select("role")
            .eq("user_id", userId)
            .eq("company_id", companyId)
            .maybeSingle();
          if (error) throw new Error("Could not verify your company access");
          return membership?.role ?? null;
        },
        countLinked: async (id) => {
          const [projects, proposals, estimates, invoices] = await Promise.all([
            count("roof_jobs", id),
            count("proposals", id),
            count("roof_estimates", id),
            count("crm_invoices", id),
          ]);
          return {
            project: projects,
            proposal: proposals,
            estimate: estimates,
            invoice: invoices,
          };
        },
        deleteLead: async (id) => {
          const { data: deleted, error } = await auth
            .from("leads")
            .delete()
            .eq("id", id)
            .select("id")
            .maybeSingle();
          if (error) throw new Error("Could not delete this lead");
          return !!deleted;
        },
      },
      context.userId,
      data.id,
    );
  });

/** Delete a property that nothing else in the CRM points at. */
export const deleteProperty = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(idInput)
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { deletePropertySafely } = await import("./record-delete.server");
    const auth = context.supabase;
    const count = async (
      table:
        | "roof_report_orders"
        | "roof_drawings"
        | "roof_jobs"
        | "roof_estimates"
        | "proposals"
        | "crm_invoices",
      propertyId: string,
    ) => {
      // Counted with the service role so records the caller's role cannot read
      // (for example invoices) still block the delete.
      const { count: total, error } = await supabaseAdmin
        .from(table)
        .select("id", { count: "exact", head: true })
        .eq("property_id", propertyId);
      if (error) throw new Error("Could not check what is linked to this property");
      return total ?? 0;
    };
    return deletePropertySafely(
      {
        getProperty: async (id) => {
          const { data: property, error } = await auth
            .from("crm_properties")
            .select("id,company_id")
            .eq("id", id)
            .maybeSingle();
          if (error) throw new Error("Could not load this property");
          return property;
        },
        getRole: async (userId, companyId) => {
          const { data: membership, error } = await auth
            .from("crm_company_memberships")
            .select("role")
            .eq("user_id", userId)
            .eq("company_id", companyId)
            .maybeSingle();
          if (error) throw new Error("Could not verify your company access");
          return membership?.role ?? null;
        },
        countLinked: async (id) => {
          const [reports, drawings, projects, estimates, proposals, invoices] = await Promise.all([
            count("roof_report_orders", id),
            count("roof_drawings", id),
            count("roof_jobs", id),
            count("roof_estimates", id),
            count("proposals", id),
            count("crm_invoices", id),
          ]);
          return {
            "roof report": reports,
            "roof drawing": drawings,
            project: projects,
            estimate: estimates,
            proposal: proposals,
            invoice: invoices,
          };
        },
        deleteProperty: async (id, companyId) => {
          const { data: deleted, error } = await supabaseAdmin
            .from("crm_properties")
            .delete()
            .eq("id", id)
            .eq("company_id", companyId)
            .select("id")
            .maybeSingle();
          if (error) throw new Error("Could not delete this property");
          return !!deleted;
        },
      },
      context.userId,
      data.id,
    );
  });
