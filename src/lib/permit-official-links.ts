/**
 * Official links shown on every permit record and printed in the packet.
 *
 * Only URLs verified against the authority's own published pages live here:
 * - Florida Product Approval search — floridabuilding.org Product Approval
 *   "Product or Application Search" (verified live).
 * - Miami-Dade Product Control (NOA) search — the county's Product Control
 *   Search application (verified from the county's Product Approval page).
 * - Property records searches — only the two verified ones below. A
 *   jurisdiction without a verified records link gets none; no URL is ever
 *   guessed or assembled.
 *
 * The jurisdiction portal URL is NOT a constant: it comes from the permit
 * or its jurisdiction record, where PR #343 seeded only verified URLs.
 */

export const FLORIDA_PRODUCT_APPROVAL_SEARCH_URL =
  "https://www.floridabuilding.org/pr/pr_app_srch.aspx";

export const MIAMI_DADE_NOA_SEARCH_URL = "https://www.miamidade.gov/building/pc-search_app.asp";

export const MIAMI_DADE_PERMIT_RECORDS_SEARCH_URL =
  "https://www.miamidade.gov/Apps/RER/ePermittingMenu/Home/Permits";

export const CITY_OF_MIAMI_BUILDING_RECORDS_URL =
  "https://www.miami.gov/Permits-Construction/Property-Information/Request-Building-Records-Microfilm";

export interface PermitRecordsSearchLink {
  label: string;
  url: string;
}

export interface PermitOfficialLinks {
  /** The jurisdiction's official portal — only when recorded/verified. */
  portalUrl: string | null;
  floridaProductApprovalSearchUrl: string;
  miamiDadeNoaSearchUrl: string;
  /** Property permit-history / building-records search, when a verified one exists. */
  recordsSearch: PermitRecordsSearchLink | null;
}

export function officialLinksFor(input: {
  portalUrl?: string | null;
  county?: string | null;
  municipality?: string | null;
}): PermitOfficialLinks {
  const portal = input.portalUrl?.trim();
  let recordsSearch: PermitRecordsSearchLink | null = null;
  if (input.municipality === "City of Miami") {
    recordsSearch = {
      label: "City of Miami building records request (Microfilm)",
      url: CITY_OF_MIAMI_BUILDING_RECORDS_URL,
    };
  } else if (input.county === "Miami-Dade" && input.municipality === "Unincorporated Miami-Dade") {
    recordsSearch = {
      label: "Miami-Dade permit records search",
      url: MIAMI_DADE_PERMIT_RECORDS_SEARCH_URL,
    };
  }
  return {
    portalUrl: portal ? portal : null,
    floridaProductApprovalSearchUrl: FLORIDA_PRODUCT_APPROVAL_SEARCH_URL,
    miamiDadeNoaSearchUrl: MIAMI_DADE_NOA_SEARCH_URL,
    recordsSearch,
  };
}
