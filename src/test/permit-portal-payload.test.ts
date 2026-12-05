import { describe, expect, it } from "vitest";
import { buildPermitPortalPayload } from "@/lib/permit-portal-payload";
import type { RoofDrawing } from "@/lib/roof-geometry";
import {
  getPermitChecklist,
  MIAMI_DADE_UNINCORPORATED_PROFILE,
} from "@/lib/permit-jurisdiction-checklists";

const roofDrawing: RoofDrawing = {
  planes: [
    {
      id: "plane-1",
      name: "Main slope",
      points: [
        { x: 0, y: 0, z: 0 },
        { x: 10, y: 5, z: 0 },
        { x: 10, y: 5, z: 10 },
        { x: 0, y: 0, z: 10 },
      ],
      edges: ["eave", "rake", "ridge", "rake"],
    },
  ],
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
      profileId: "miami-city-residential-roofing",
      portalUrl: "https://www.miami.gov/permits",
      permitType: "Roof replacement",
      propertyAddress: "100 Example Street, Miami, FL",
      propertyFolio: "01-1234-567-8900",
      projectKind: "reroof",
      roofingSystem: "metal",
      applicationNotes: "Project type: reroof",
      permitFeeCents: 12500,
      companyName: "Roofer Masters",
      qualifier: {
        qualifier_name: "Test Qualifier",
        ccc_license_number: "CCC1234567",
        qualifier_phone: "305-555-0100",
        qualifier_email: "permits@example.com",
      },
      productApprovals: [],
      noticeOfCommencement: null,
      roofDrawing,
      checklist: null,
    });
    expect(payload.property.folio).toBe("01-1234-567-8900");
    expect(payload.contractor.companyName).toBe("Roofer Masters");
    expect(payload.contractor.phone).toBe("305-555-0100");
    expect(payload.contractor.email).toBe("permits@example.com");
    expect(payload.project.jobValueCents).toBeNull();
    expect(payload.missingFields).toContain("project.jobValueCents");
    expect(payload.project.permitFeeCents).toBe(12500);
    expect(payload.roofMeasurement?.areaSqFt).toBeGreaterThan(0);
    expect(payload.missingFields).toContain("property.ownerName");
    expect(payload.missingFields).not.toContain("roof.measuredGeometry");
    expect(payload.jurisdiction.officialFormMap.formNames).toContain(
      "Uniform Roofing Application (upload as application document)",
    );
    expect(
      (payload.jurisdiction.officialFormMap.fields as Record<string, unknown>)["Property folio"],
    ).toBe("01-1234-567-8900");
  });

  it("selects the published Miami-Dade HVHZ sections for each roof system", () => {
    const build = (roofingSystem: "low_slope" | "asphalt_shingle" | "tile" | "metal") =>
      buildPermitPortalPayload({
        jurisdiction: "Unincorporated Miami-Dade",
        profileId: "miami-dade-unincorporated",
        portalUrl: "https://www.miamidade.gov/permits",
        permitType: "Roof replacement",
        propertyAddress: "100 Example Street, Miami, FL",
        propertyFolio: "30-1234-567-8900",
        projectKind: "reroof",
        roofingSystem,
        applicationNotes: "",
        permitFeeCents: null,
        companyName: "Roofer Masters",
        qualifier: null,
        productApprovals: [
          { kind: "NOA", number: "NOA-123", manufacturer: "Example", productName: "Roof system" },
        ],
        noticeOfCommencement: null,
        roofDrawing,
        checklist: null,
      });
    const metal = build("metal");
    expect(
      (metal.jurisdiction.officialFormMap.fields as Record<string, unknown>)[
        "Required HVHZ sections"
      ],
    ).toEqual(["A", "B", "D"]);
    expect(metal.jurisdiction.officialFormMap.formNames).toContain(
      "HVHZ Section D — Metal Roof System",
    );
    const tile = build("tile");
    expect(
      (tile.jurisdiction.officialFormMap.fields as Record<string, unknown>)[
        "Required HVHZ sections"
      ],
    ).toEqual(["A", "B", "D", "E"]);
    expect(tile.jurisdiction.officialFormMap.formNames).toContain(
      "HVHZ Section E — Tile Calculations",
    );
    const lowSlope = build("low_slope");
    expect(
      (lowSlope.jurisdiction.officialFormMap.fields as Record<string, unknown>)[
        "Required HVHZ sections"
      ],
    ).toEqual(["A", "B", "C"]);
    expect(lowSlope.jurisdiction.officialFormMap.formNames).toContain(
      "HVHZ Section C — applicable low-slope assembly form(s)",
    );
  });

  it("maps Miami-Dade metal reroof to the current official Sections A/B/D and Form 1524", () => {
    const checklist = getPermitChecklist({
      profileId: MIAMI_DADE_UNINCORPORATED_PROFILE.id,
      roofingSystem: "metal",
      projectKind: "reroof",
      folio: "30-1234567",
      parcelAuthorityVerified: true,
    });
    const payload = buildPermitPortalPayload({
      jurisdiction: "Miami-Dade County — unincorporated area",
      profileId: MIAMI_DADE_UNINCORPORATED_PROFILE.id,
      portalUrl: "https://www.miamidade.gov/permits",
      permitType: "Roof replacement",
      propertyAddress: "100 Example Street, Miami, FL",
      propertyFolio: "30-1234567",
      projectKind: "reroof",
      roofingSystem: "metal",
      applicationNotes: "",
      permitFeeCents: null,
      companyName: "Roofer Masters",
      qualifier: null,
      productApprovals: [],
      noticeOfCommencement: null,
      roofDrawing: null,
      checklist,
    });
    expect(payload.jurisdiction.requiredRoofingSections).toEqual(["A", "B", "D"]);
    expect(payload.jurisdiction.officialFormMap.formNames).toContain(
      "HVHZ Section D — Metal Roof System",
    );
    expect(payload.jurisdiction.officialFormMap.officialSources).toContain(
      "https://www.miamidade.gov/resources/economy/permits/documents/roof-section-a-b.pdf",
    );
    expect(payload.jurisdiction.officialFormMap.officialSources).toContain(
      "https://www.miamidade.gov/resources/economy/permits/documents/roof-section-d-metal-roof.pdf",
    );
    expect(payload.jurisdiction.officialFormMap.officialSources).toContain(
      "https://www.miamidade.gov/resources/economy/permits/documents/roof-owners-notification.pdf",
    );
  });

  it("maps Coral Springs to current Broward application fields without treating permit fees as job value", () => {
    const payload = buildPermitPortalPayload({
      jurisdiction: "City of Coral Springs, Broward County",
      profileId: "broward-coral-springs-residential-reroof",
      portalUrl: "https://www.coralsprings.gov/Building",
      permitType: "Roof replacement",
      propertyAddress: "100 Example Street, Coral Springs, FL",
      propertyFolio: "4941-01-001",
      projectKind: "reroof",
      roofingSystem: "metal",
      applicationNotes: "",
      permitFeeCents: 25000,
      companyName: "Roofer Masters",
      qualifier: {
        qualifier_name: "Test Qualifier",
        ccc_license_number: "CCC1234567",
        qualifier_phone: "305-555-0100",
        qualifier_email: "permits@example.com",
      },
      productApprovals: [],
      noticeOfCommencement: {
        assessmentStatus: "assessed",
        recordingStatus: "recorded",
        contractValueCents: 8_750_000,
        thresholdAmountCents: 500_000,
        recordingCounty: "Broward",
        instrumentNumber: "2026-123",
        recordedOn: "2026-11-01",
      },
      roofDrawing: null,
      checklist: null,
    });
    const fields = payload.jurisdiction.officialFormMap.fields as Record<string, unknown>;
    expect(fields["Job Address"]).toBe("100 Example Street, Coral Springs, FL");
    expect(fields["Tax Folio No."]).toBe("4941-01-001");
    expect(fields["Job Value"]).toBe(87_500);
    expect(fields["Contracting Co."]).toBe("Roofer Masters");
    expect(fields["Qualifier's Name"]).toBe("Test Qualifier");
    expect(fields["License Number"]).toBe("CCC1234567");
    expect(fields["Contracting Co. — Phone"]).toBe("305-555-0100");
    expect(fields["Contracting Co. — Email"]).toBe("permits@example.com");
    expect(String(fields["Owner / Agent Signature"])).toContain("notarized");
    expect(payload.project.permitFeeCents).toBe(25000);
    expect(payload.project.jobValueCents).toBe(8_750_000);
    expect(payload.missingFields).toContain("property.ownerName");
    expect(payload.missingFields).not.toContain("project.jobValueCents");
  });

  it("maps Monroe County online filing, $5,000 NOC, and owner-builder inspections", () => {
    const payload = buildPermitPortalPayload({
      jurisdiction: "Monroe County — unincorporated area",
      profileId: "monroe-county-unincorporated-roofing",
      portalUrl: "https://www.monroecounty-fl.gov/onlinepermitting",
      permitType: "Roof replacement",
      propertyAddress: "100 Example Street, Monroe County, FL",
      propertyFolio: "00000000",
      projectKind: "reroof",
      roofingSystem: "metal",
      applicationNotes: "",
      permitFeeCents: null,
      companyName: "Roofer Masters",
      qualifier: null,
      productApprovals: [],
      noticeOfCommencement: null,
      roofDrawing: null,
      checklist: null,
    });
    expect(payload.jurisdiction.officialFormMap.formNames[0]).toContain(
      "online permit application",
    );
    const fields = payload.jurisdiction.officialFormMap.fields as Record<string, unknown>;
    expect(String(fields["Notice of Commencement threshold"])).toContain("greater than $5,000");
    expect(String(fields["Owner-builder reroof form"])).toContain("inspection (175)");
    expect(payload.jurisdiction.officialFormMap.officialSources).toContain(
      "https://www.monroecounty-fl.gov/DocumentCenter/View/33157/NOTICE-OF-COMMENCEMENT-NOC-OCT-2024_fillable?bidId=",
    );
  });

  it("populates owner, legal, assembly, and company fields when the record carries them", () => {
    const payload = buildPermitPortalPayload({
      jurisdiction: "Miami-Dade County",
      profileId: null,
      portalUrl: "https://www.miamidade.gov/global/economy/building/how-to-apply-for-permit.page",
      permitType: "Roof replacement",
      propertyAddress: "123 Example St, Miami, FL",
      propertyFolio: "30-1234-001-0010",
      projectKind: null,
      roofingSystem: null,
      applicationNotes: "",
      permitFeeCents: null,
      companyName: "Roofer Masters",
      ownerName: "Example Owner",
      ownerPhone: "305-555-0100",
      ownerEmail: "owner@example.com",
      ownerMailingAddress: "123 Example St, Miami, FL 33101",
      legalDescription: "LOT 1 BLK 2 EXAMPLE SUBDIVISION",
      underlayment: "Polystick XFR",
      attachmentMethod: "Mechanically fastened",
      contractValueCents: 4_500_000,
      company: {
        legalName: "Roofer Masters LLC",
        addressLine: "26620 SW 138th Ct",
        city: "Homestead",
        state: "FL",
        zip: "33032",
        phone: "305-942-3093",
        email: "roofermasters@gmail.com",
      },
      qualifier: {
        qualifier_name: "Qualifier Example",
        ccc_license_number: "CCC0000000",
        qualifier_phone: null,
        qualifier_email: null,
      },
      productApprovals: [],
      noticeOfCommencement: null,
      roofDrawing: null,
      checklist: null,
    });
    expect(payload.property.ownerName).toBe("Example Owner");
    expect(payload.property.legalDescription).toBe("LOT 1 BLK 2 EXAMPLE SUBDIVISION");
    expect(payload.project.underlayment).toBe("Polystick XFR");
    expect(payload.project.attachmentMethod).toBe("Mechanically fastened");
    expect(payload.project.jobValueCents).toBe(4_500_000);
    expect(payload.contractor.businessAddress).toBe("26620 SW 138th Ct");
    expect(payload.contractor.companyName).toBe("Roofer Masters LLC");
    for (const field of [
      "property.ownerName",
      "property.ownerPhone",
      "property.ownerEmail",
      "property.ownerAddress",
      "property.legalDescription",
      "project.underlayment",
      "project.attachmentMethod",
      "project.jobValueCents",
      "contractor.businessAddress",
      "contractor.businessCity",
      "contractor.businessState",
      "contractor.businessZip",
    ]) {
      expect(payload.missingFields).not.toContain(field);
    }
    // Fields the CRM still does not record stay honestly missing.
    expect(payload.missingFields).toContain("property.floodZone");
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
