import { describe, expect, it } from "vitest";
import { buildPermitPortalPayload } from "@/lib/permit-portal-payload";
import type { RoofDrawing } from "@/lib/roof-geometry";

const roofDrawing: RoofDrawing = {
  planes: [{
    id: "plane-1",
    name: "Main slope",
    points: [
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 5, z: 0 },
      { x: 10, y: 5, z: 10 },
      { x: 0, y: 0, z: 10 },
    ],
    edges: ["eave", "rake", "ridge", "rake"],
  }],
  penetrations: [],
  waste: 0,
  roof_type: "Metal Roof" as const,
  notes: "",
  condition: "",
  verified: true,
  accuracy: "site_verified" as const,
};

describe("permit portal handoff payload", () => {
  it("keeps folio separate and never mislabels permit fee as job value", () => {
    const payload = buildPermitPortalPayload({
      jurisdiction: "City of Miami",
      profileId: "city-of-miami-residential-roofing",
      portalUrl: "https://www.miami.gov/permits",
      permitType: "Roof replacement",
      propertyAddress: "100 Example Street, Miami, FL",
      propertyFolio: "01-1234-567-8900",
      projectKind: "reroof",
      roofingSystem: "metal",
      applicationNotes: "Project type: reroof",
      permitFeeCents: 12500,
      companyName: "Roofer Masters",
      qualifier: { qualifier_name: "Test Qualifier", ccc_license_number: "CCC1234567" },
      productApprovals: [],
      noticeOfCommencement: null,
      roofDrawing,
      checklist: null,
    });
    expect(payload.property.folio).toBe("01-1234-567-8900");
    expect(payload.contractor.companyName).toBe("Roofer Masters");
    expect(payload.project.jobValueCents).toBeNull();
    expect(payload.project.permitFeeCents).toBe(12500);
    expect(payload.roofMeasurement?.areaSqFt).toBeGreaterThan(0);
    expect(payload.missingFields).toContain("property.ownerName");
    expect(payload.missingFields).not.toContain("roof.measuredGeometry");
    expect(payload.jurisdiction.officialFormMap.formNames).toContain("Uniform Roofing Application (PAP) and HVHZ form (RPF)");
    expect((payload.jurisdiction.officialFormMap.fields as Record<string, unknown>)["Property folio"]).toBe("01-1234-567-8900");
  });

  it("marks roof geometry as missing instead of inventing measurements", () => {
    const payload = buildPermitPortalPayload({
      jurisdiction: "Unresolved authority",
      profileId: null,
      portalUrl: "https://example.gov/permits",
      permitType: "Roof replacement",
      propertyAddress: "",
      propertyFolio: null,
      projectKind: null,
      roofingSystem: null,
      applicationNotes: "",
      permitFeeCents: null,
      companyName: null,
      qualifier: null,
      productApprovals: [],
      noticeOfCommencement: null,
      roofDrawing: null,
      checklist: null,
    });
    expect(payload.roofMeasurement).toBeNull();
    expect(payload.missingFields).toContain("roof.measuredGeometry");
    expect(payload.jurisdiction.authorityConfirmed).toBe(false);
    expect(payload.jurisdiction.requiredDocuments).toEqual([]);
  });
});
