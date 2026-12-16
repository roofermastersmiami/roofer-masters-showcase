import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { resolveCompanyContext } from "./company-context";

/**
 * The sending company's public identity for customer-facing output
 * (white-label sweep, Dec 14 2026): every document, email and message
 * the CRM generates for a subscribing company carries THAT company's
 * name and phone — never the platform operator's. The single source
 * is the company's own records: crm_companies.name (collected at
 * signup, required) and crm_company_profiles.phone (the profile
 * basics table whose own comment says the phone is "shown on
 * proposals, invoices and the billing page").
 *
 * There is deliberately NO company email field in the schema, so no
 * generated output prints a company email; and there is no fallback
 * identity anywhere in this module — a value the company has not set
 * comes back empty and the caller omits that segment cleanly. The
 * platform company (Roofer Masters) gets its own details through
 * exactly this path, from its own rows, like everyone else.
 */
export type CompanyIdentity = {
  name: string;
  phone: string | null;
};

export const EMPTY_COMPANY_IDENTITY: CompanyIdentity = { name: "", phone: null };

export function normalizeCompanyIdentity(
  name: unknown,
  phone: unknown,
): CompanyIdentity {
  const cleanName = typeof name === "string" ? name.trim() : "";
  const cleanPhone = typeof phone === "string" ? phone.trim() : "";
  return { name: cleanName, phone: cleanPhone ? cleanPhone : null };
}

/**
 * "phone | email" style contact line from whatever the company has
 * actually set — empty string when it has set neither, so callers
 * print the line only when it is non-empty.
 */
export function companyContactLine(parts: {
  phone?: string | null;
  email?: string | null;
}): string {
  return [parts.phone, parts.email]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean)
    .join(" | ");
}

/**
 * Browser read for surfaces acting as the signed-in user's own
 * company (PDF Studio's signature-request email, financial
 * exports): resolve the user's company the way Onboarding does,
 * then read that company's identity.
 */
export const myCompanyIdentityQuery = queryOptions({
  queryKey: ["company-identity", "mine"] as const,
  queryFn: async (): Promise<CompanyIdentity> => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return EMPTY_COMPANY_IDENTITY;
    const { data, error } = await supabase
      .from("crm_company_memberships")
      .select("company_id, user_id, role")
      .eq("user_id", user.id);
    if (error) return EMPTY_COMPANY_IDENTITY;
    const resolved = resolveCompanyContext(
      user.id,
      (data ?? []).map((row) => ({
        company_id: row.company_id as string,
        user_id: row.user_id as string,
        role: row.role as string,
      })),
    );
    if (!resolved.ok) return EMPTY_COMPANY_IDENTITY;
    return loadCompanyIdentity(supabase as unknown as CompanyIdentityDb, resolved.companyId);
  },
});

/**
 * Browser read for surfaces that know only a job id (change orders,
 * material orders): the job's company, then that company's identity.
 */
export const companyIdentityForJobQuery = (jobId: string) =>
  queryOptions({
    queryKey: ["company-identity-for-job", jobId] as const,
    queryFn: async (): Promise<CompanyIdentity> => {
      const { data, error } = await supabase
        .from("roof_jobs")
        .select("company_id")
        .eq("id", jobId)
        .maybeSingle();
      if (error || !data?.company_id) return EMPTY_COMPANY_IDENTITY;
      return loadCompanyIdentity(supabase as unknown as CompanyIdentityDb, data.company_id);
    },
  });

/** Structural minimum of a Supabase-like client for the server loader. */
export type CompanyIdentityDb = {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (
        column: string,
        value: string,
      ) => {
        maybeSingle: () => Promise<{ data: unknown; error: unknown }>;
      };
    };
  };
};

/**
 * Server-side identity read (admin or RLS-scoped client). Tolerant by
 * design, matching the shared-document payload functions: a missing
 * company/profile row — or the profile table not existing yet on an
 * unmigrated database — yields empty fields, never an error and never
 * another company's details.
 */
export async function loadCompanyIdentity(
  db: CompanyIdentityDb,
  companyId: string | null | undefined,
): Promise<CompanyIdentity> {
  if (!companyId) return EMPTY_COMPANY_IDENTITY;
  try {
    const [companyResult, profileResult] = await Promise.all([
      db.from("crm_companies").select("name").eq("id", companyId).maybeSingle(),
      db.from("crm_company_profiles").select("phone").eq("company_id", companyId).maybeSingle(),
    ]);
    if (companyResult.error) return EMPTY_COMPANY_IDENTITY;
    const company = companyResult.data as { name?: unknown } | null;
    const profile = profileResult.error
      ? null
      : (profileResult.data as { phone?: unknown } | null);
    return normalizeCompanyIdentity(company?.name, profile?.phone);
  } catch {
    return EMPTY_COMPANY_IDENTITY;
  }
}

/**
 * Browser read for dashboard surfaces that compose a customer-facing
 * draft (mailto / WhatsApp / PDF download). Keyed by the company the
 * row on screen belongs to; RLS already scopes both tables to company
 * members.
 */
export const companyIdentityQuery = (companyId: string) =>
  queryOptions({
    queryKey: ["company-identity", companyId] as const,
    queryFn: async (): Promise<CompanyIdentity> => {
      const [companyResult, profileResult] = await Promise.all([
        supabase.from("crm_companies").select("name").eq("id", companyId).maybeSingle(),
        // crm_company_profiles predates the generated types in some
        // worktrees; the scoped untyped handle is the same one
        // Onboarding uses for this table.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (supabase as any)
          .from("crm_company_profiles")
          .select("phone")
          .eq("company_id", companyId)
          .maybeSingle(),
      ]);
      if (companyResult.error) throw companyResult.error;
      return normalizeCompanyIdentity(
        companyResult.data?.name,
        profileResult.error ? null : profileResult.data?.phone,
      );
    },
  });
