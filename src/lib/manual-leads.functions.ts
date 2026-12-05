// tenant-audit: reviewed — manual lead creation delegates entirely to the
// SECURITY DEFINER create_crm_lead RPC (migration 0090), which derives the
// company from the authenticated caller's own membership, validates the
// caller's role, and scopes the lead/customer/property/order writes to that
// company. This function only validates the dashboard form and forwards it
// through the caller's authenticated Supabase client; it never uses a
// service-role client or accepts a company identifier from the browser.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { manualLeadSchema, type ManualLeadSource } from "./lead-schema";

const createManualLeadResultSchema = z.object({
  lead_id: z.string().uuid(),
  customer_id: z.string().uuid(),
  property_id: z.string().uuid(),
  order_id: z.string().uuid().nullable(),
  created: z.boolean(),
});

export type CreateManualLeadResult = z.infer<typeof createManualLeadResultSchema>;

type CreateCrmLeadArgs = {
  p_name: string;
  p_phone: string;
  p_email: string;
  p_address: string;
  p_service: string;
  p_source: ManualLeadSource;
  p_notes: string;
  p_start_measurement: boolean;
};

type CreateCrmLeadRpc = (
  fn: "create_crm_lead",
  args: CreateCrmLeadArgs,
) => Promise<{
  data: unknown;
  error: { message: string; code?: string } | null;
}>;

export const createManualLead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => manualLeadSchema.parse(input))
  .handler(async ({ data, context }) => {
    // create_crm_lead ships in migration 0090; the generated Supabase client
    // types predate it and must not be hand-edited, so this call is widened
    // to the RPC's exact shape (the same pattern used for other
    // post-generation database functions in this codebase).
    const rpc = context.supabase.rpc as unknown as CreateCrmLeadRpc;
    const { data: result, error } = await rpc("create_crm_lead", {
      p_name: data.name,
      p_phone: data.phone,
      p_email: data.email,
      p_address: data.address,
      p_service: data.service,
      p_source: data.source,
      p_notes: data.notes,
      p_start_measurement: data.start_measurement,
    });
    if (error) {
      if (error.message.includes("Access denied")) {
        throw new Error(
          "Your account does not have permission to add leads. Ask the CRM owner to check your team role.",
        );
      }
      if (error.message.includes("Invalid lead details")) {
        throw new Error(
          "The lead details were rejected. Check the name, property address, phone, email, service, and notes.",
        );
      }
      if (
        error.message.includes("Authentication required") ||
        error.message.includes("single company membership")
      ) {
        throw new Error(
          "Your CRM sign-in or company membership needs attention before adding a lead.",
        );
      }
      throw new Error(
        `Could not add this lead: ${error.message} (${error.code ?? "database error"})`,
      );
    }
    const parsed = createManualLeadResultSchema.safeParse(result);
    if (!parsed.success) {
      throw new Error("Could not add this lead: the database did not return the new lead.");
    }
    return parsed.data;
  });
