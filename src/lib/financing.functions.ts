// tenant-audit: reviewed — financing display settings (WS7). Reads
// and writes resolve the caller's company from their own
// authenticated membership (never a client-supplied company id);
// writes additionally require an owner/admin/accounting role in that
// company, verified before the service_role upsert. The settings are
// display copy the company wrote itself (a lender name and its own
// terms text) — no credentials, no lender integration, nothing
// sensitive crosses this boundary.
import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { resolveCompanyContext } from "@/lib/company-context";
import {
  financingSettingsInputSchema,
  parseFinancingSettings,
  type FinancingSettings,
} from "@/lib/financing";

const SETTINGS_ROLES = ["owner", "admin", "accounting"] as const;

async function callerCompany(
  context: { supabase: SupabaseClient; userId: string },
  requireSettingsRole: boolean,
): Promise<{ companyId: string; role: string }> {
  const { data: memberships, error } = await context.supabase
    .from("crm_company_memberships")
    .select("company_id, user_id, role")
    .eq("user_id", context.userId);
  if (error) throw new Error("Could not verify company membership");
  const resolved = resolveCompanyContext(context.userId, memberships ?? []);
  if (!resolved.ok) throw new Error("Your account is not assigned to a company");
  if (requireSettingsRole && !(SETTINGS_ROLES as readonly string[]).includes(resolved.role))
    throw new Error("You do not have access to this company's financing settings");
  return { companyId: resolved.companyId, role: resolved.role };
}

export interface FinancingSettingsView {
  /** The raw stored values for the form (empty strings when unset). */
  lenderName: string;
  termsText: string;
  /** The displayable configuration, or null while the slot is inert. */
  configured: FinancingSettings | null;
}

/** The caller's company's financing display settings (form view). */
export const getMyFinancingSettings = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<FinancingSettingsView> => {
    const { companyId } = await callerCompany(context, false);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // crm_company_financing_settings arrives with migration 0116; the
    // generated types predate it, so the read goes through an untyped
    // handle (the pattern payment-settings.functions.ts uses for the
    // 0102 tables).
    const admin = supabaseAdmin as unknown as SupabaseClient;
    const { data, error } = await admin
      .from("crm_company_financing_settings")
      .select("lender_name, terms_text")
      .eq("company_id", companyId)
      .maybeSingle();
    if (error) throw new Error("Could not load financing settings");
    return {
      lenderName: data?.lender_name ?? "",
      termsText: data?.terms_text ?? "",
      configured: parseFinancingSettings(data),
    };
  });

/**
 * Save the caller's company's financing display settings. Blank in
 * either field unpublishes the slot: the row stores NULLs and
 * proposals go back to rendering exactly as before.
 */
export const updateMyFinancingSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => financingSettingsInputSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { companyId } = await callerCompany(context, true);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as unknown as SupabaseClient;
    const { error } = await admin.from("crm_company_financing_settings").upsert(
      {
        company_id: companyId,
        lender_name: data.lenderName || null,
        terms_text: data.termsText || null,
      },
      { onConflict: "company_id" },
    );
    if (error) throw new Error("Could not save financing settings");
    return { ok: true as const };
  });
