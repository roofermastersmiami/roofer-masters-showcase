import { describe, expect, it } from "vitest";
import {
  CITY_OF_MIAMI_BUILDING_RECORDS_URL,
  FLORIDA_PRODUCT_APPROVAL_SEARCH_URL,
  MIAMI_DADE_NOA_SEARCH_URL,
  MIAMI_DADE_PERMIT_RECORDS_SEARCH_URL,
  officialLinksFor,
} from "@/lib/permit-official-links";

describe("permit official links", () => {
  it("always carries the two verified state/county approval searches", () => {
    const links = officialLinksFor({});
    expect(links.floridaProductApprovalSearchUrl).toBe(FLORIDA_PRODUCT_APPROVAL_SEARCH_URL);
    expect(links.floridaProductApprovalSearchUrl).toBe(
      "https://www.floridabuilding.org/pr/pr_app_srch.aspx",
    );
    expect(links.miamiDadeNoaSearchUrl).toBe(MIAMI_DADE_NOA_SEARCH_URL);
    expect(links.miamiDadeNoaSearchUrl).toBe(
      "https://www.miamidade.gov/building/pc-search_app.asp",
    );
  });

  it("passes through only a recorded portal URL", () => {
    expect(officialLinksFor({ portalUrl: "https://portal.example.gov/" }).portalUrl).toBe(
      "https://portal.example.gov/",
    );
    expect(officialLinksFor({ portalUrl: "  " }).portalUrl).toBeNull();
    expect(officialLinksFor({}).portalUrl).toBeNull();
  });

  it("links the county permit records search only for unincorporated Miami-Dade", () => {
    const links = officialLinksFor({
      county: "Miami-Dade",
      municipality: "Unincorporated Miami-Dade",
    });
    expect(links.recordsSearch?.url).toBe(MIAMI_DADE_PERMIT_RECORDS_SEARCH_URL);
  });

  it("links the City of Miami building records request for City of Miami permits", () => {
    const links = officialLinksFor({ county: "Miami-Dade", municipality: "City of Miami" });
    expect(links.recordsSearch?.url).toBe(CITY_OF_MIAMI_BUILDING_RECORDS_URL);
  });

  it("invents no records link for jurisdictions without a verified one", () => {
    expect(
      officialLinksFor({ county: "Miami-Dade", municipality: "City of Hialeah" }).recordsSearch,
    ).toBeNull();
    expect(
      officialLinksFor({ county: "Broward", municipality: "City of Hollywood" }).recordsSearch,
    ).toBeNull();
    expect(
      officialLinksFor({ county: "Monroe", municipality: "City of Key West" }).recordsSearch,
    ).toBeNull();
  });
});
