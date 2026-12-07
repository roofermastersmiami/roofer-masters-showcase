// tenant-audit: reviewed — both functions derive the caller's
// company from the caller's own crm_company_memberships row (never
// a client-supplied company id) and require the platform admin
// role, because a bundle contains the company's money records.
// The service-role store is only ever invoked with that resolved
// company id, and the export pipeline scopes every read to it.
import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { resolveCompanyContext } from "@/lib/company-context";

async function ownerCompany(context: {
  supabase: SupabaseClient;
  userId: string;
}): Promise<string> {
  const { data: roleOk, error: roleError } = await context.supabase.rpc("has_any_role", {
    _user_id: context.userId,
    _roles: ["admin"],
  });
  if (roleError || !roleOk) throw new Error("Only the company owner can export company data");
  const { data: memberships, error } = await context.supabase
    .from("crm_company_memberships")
    .select("company_id, user_id, role")
    .eq("user_id", context.userId);
  if (error) throw new Error("Could not verify company membership");
  const resolved = resolveCompanyContext(context.userId, memberships ?? []);
  if (!resolved.ok) throw new Error("Could not resolve your company");
  return resolved.companyId;
}

async function exportStore() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { createSupabaseExportStore } = await import("@/lib/data-export.server");
  return createSupabaseExportStore(supabaseAdmin as unknown as SupabaseClient);
}

/** Owner: when the last nightly export ran and what it holds. */
export const getDataExportStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const companyId = await ownerCompany(context);
    const store = await exportStore();
    const latest = await store.lastReadyExport(companyId);
    if (!latest) return { lastExportAt: null, rowCounts: null, byteSize: null };
    return {
      lastExportAt: latest.created_at,
      rowCounts: latest.row_counts,
      byteSize: latest.byte_size,
    };
  });

/**
 * Owner: one-tap "Download my data". Builds a fresh bundle when
 * the company's data moved since the last export, then returns a
 * short-lived signed download URL for the newest bundle.
 */
export const downloadMyData = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const companyId = await ownerCompany(context);
    const store = await exportStore();
    const { ensureCompanyDownload } = await import("@/lib/data-export.server");
    return ensureCompanyDownload(store, companyId);
  });
