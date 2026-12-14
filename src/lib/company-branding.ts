/**
 * The display branding a customer-facing page shows for the company that
 * issued the link: the SUBSCRIBING company's own name and logo — never the
 * platform's. The payload half is resolved server-side by
 * loadCompanyBranding (company-branding.server.ts) from crm_companies +
 * crm_company_branding, keyed by company_id exactly as the CRM shell
 * reads them, and rides along in the token-gated payloads (client portal,
 * job portal, shared invoice, shared proposal, signature request).
 */
export interface CompanyBranding {
  name: string;
  logoUrl: string | null;
}

/**
 * The branded page title for a customer-facing page: "<base> | <company>"
 * when the issuing company is known, the bare base when it is not (an
 * expired or unknown link must not fall back to the platform's name).
 */
export function brandedPageTitle(
  base: string,
  branding: CompanyBranding | null | undefined,
): string {
  return branding?.name ? `${base} | ${branding.name}` : base;
}

/**
 * The branded meta description: "<base> from <company>." when the issuing
 * company is known, the bare base when it is not.
 */
export function brandedPageDescription(
  base: string,
  branding: CompanyBranding | null | undefined,
): string {
  return branding?.name ? `${base} from ${branding.name}.` : `${base}.`;
}
