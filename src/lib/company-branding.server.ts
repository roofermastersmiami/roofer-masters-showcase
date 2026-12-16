// tenant-audit: reviewed — this helper only ever reads the branding of the
// ONE company_id its caller already resolved from a capability token (or an
// authenticated membership check); the company id never comes from public
// input, and the only values returned are that company's display name, a
// short-lived signed URL for its own uploaded logo, and the brand colour
// resolved from its own stored palette/accent.
import type { CompanyBranding } from "./company-branding";
import { resolveBrandColor } from "./crm-theme";

/**
 * The minimal shape of the service-role client this loader needs. Callers
 * pass their existing supabaseAdmin; the loader never creates a client and
 * never runs for a company the caller has not already scoped to.
 */
interface BrandingAdminClient {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (
        column: string,
        value: string,
      ) => {
        maybeSingle: () => PromiseLike<{
          data: Record<string, unknown> | null;
          error: unknown;
        }>;
      };
    };
  };
  storage: {
    from: (bucket: string) => {
      createSignedUrl: (
        path: string,
        expiresIn: number,
      ) => PromiseLike<{ data: { signedUrl: string } | null; error: unknown }>;
    };
  };
}

/**
 * Resolve the display branding for one company: its crm_companies name,
 * when the company uploaded a logo a signed URL for it, and the brand
 * colour its stored palette/accent resolves to.
 *
 * The branding row is read exactly as the CRM shell reads it —
 * crm_company_branding keyed by company_id — and the logo lives in the
 * private `crm-company-branding` bucket, so the URL is a signed URL (one
 * hour, matching the shell): it works for an unauthenticated portal visitor
 * because the signature, not a session, is the credential, and it expires.
 *
 * Tolerant by design: branding is decoration on a page the customer needs
 * for their project records, so any failure (no company row, no branding
 * row, storage not configured) degrades to the company name alone or null
 * instead of failing the page.
 */
export async function loadCompanyBranding(
  admin: BrandingAdminClient,
  companyId: string,
): Promise<CompanyBranding | null> {
  try {
    const { data: company, error: companyError } = await admin
      .from("crm_companies")
      .select("name")
      .eq("id", companyId)
      .maybeSingle();
    if (companyError || typeof company?.["name"] !== "string" || !company["name"]) return null;
    const name = company["name"] as string;
    let logoUrl: string | null = null;
    let brandingRow: Record<string, unknown> | null = null;
    try {
      const { data: branding } = await admin
        .from("crm_company_branding")
        .select("logo_path, theme_palette, theme_accent")
        .eq("company_id", companyId)
        .maybeSingle();
      brandingRow = branding;
      const logoPath = branding?.["logo_path"];
      if (typeof logoPath === "string" && logoPath) {
        const { data: signed } = await admin.storage
          .from("crm-company-branding")
          .createSignedUrl(logoPath, 60 * 60);
        logoUrl = signed?.signedUrl ?? null;
      }
    } catch {
      logoUrl = null;
    }
    const primaryColor = resolveBrandColor(
      brandingRow?.["theme_palette"],
      brandingRow?.["theme_accent"],
    );
    return { name, logoUrl, primaryColor };
  } catch {
    return null;
  }
}
