import type { CSSProperties } from "react";

/**
 * The display branding a customer-facing page shows for the company that
 * issued the link: the SUBSCRIBING company's own name, logo and brand
 * colour — never the platform's. The payload half is resolved server-side
 * by loadCompanyBranding (company-branding.server.ts) from crm_companies +
 * crm_company_branding, keyed by company_id exactly as the CRM shell
 * reads them, and rides along in the token-gated payloads (client portal,
 * job portal, shared invoice, shared proposal, signature request).
 */
export interface CompanyBranding {
  name: string;
  logoUrl: string | null;
  /**
   * The company's own brand colour (hex), resolved from its stored
   * palette/accent by resolveBrandColor (crm-theme.ts). Null when the
   * company kept the original brand — pages then wear the default look
   * with no override, exactly as they did before branding carried a
   * colour.
   */
  primaryColor: string | null;
}

/**
 * The CSS-variable override that makes a customer-facing page wear the
 * issuing company's brand colour: the same five variables the CRM shell
 * sets for an accent override (--primary, --primary-glow, --ring,
 * --accent, --accent-foreground), scoped to the page's root element so
 * every text-primary / bg-primary / border-primary inside follows.
 * Foreground tokens are deliberately untouched — the existing accessible
 * pairings stay exactly as they are. Returns undefined when the company
 * kept the original brand (or is unknown): the page then renders with
 * the default look, byte for byte as before. (The React import is
 * type-only, so this stays safe to import from server code.)
 */
export function companyBrandStyle(
  branding: { primaryColor?: string | null } | null | undefined,
): CSSProperties | undefined {
  const color = branding?.primaryColor;
  if (!color) return undefined;
  return {
    "--primary": color,
    "--primary-glow": color,
    "--ring": color,
    "--accent": `color-mix(in srgb, ${color} 13%, white)`,
    "--accent-foreground": color,
  } as CSSProperties;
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
