import { measureDrawing, type RoofDrawing } from "@/lib/roof-geometry";
import type { PermitChecklistResult, PermitProjectKind, RoofingSystem } from "@/lib/permit-jurisdiction-checklists";

export interface PermitPortalPayloadInput {
  jurisdiction: string;
  profileId: string | null;
  portalUrl: string;
  permitType: string;
  propertyAddress: string;
  propertyFolio: string | null;
  projectKind: PermitProjectKind | null;
  roofingSystem: RoofingSystem | null;
  applicationNotes: string;
  permitFeeCents: number | null;
  companyName: string | null;
  qualifier: {
    qualifier_name?: string | null;
    ccc_license_number?: string | null;
    qualifier_phone?: string | null;
    qualifier_email?: string | null;
  } | null;
  productApprovals: Array<{
    kind: string;
    number: string;
    manufacturer: string;
    productName: string;
  }>;
  noticeOfCommencement: {
    assessmentStatus: string;
    recordingStatus: string;
    contractValueCents: number | null;
    thresholdAmountCents: number | null;
    recordingCounty: string | null;
    instrumentNumber: string | null;
    recordedOn: string | null;
  } | null;
  roofDrawing: RoofDrawing | null;
  checklist: PermitChecklistResult | null;
}

/**
 * Builds a review-only clipboard payload. It deliberately distinguishes
 * permit fees from construction/job value and leaves unknown official-form
 * fields null rather than guessing or stuffing free-text notes into folio fields.
 */
export function buildPermitPortalPayload(input: PermitPortalPayloadInput) {
  let roofMeasurement: {
    areaSqFt: number;
    squares: number;
    planes: Array<{ name: string; areaSqFt: number; pitchRisePer12: number }>;
    accuracy: string | null;
    siteVerified: boolean;
  } | null = null;

  if (input.roofDrawing) {
    const measured = measureDrawing(input.roofDrawing);
    roofMeasurement = {
      areaSqFt: Math.round(measured.area * 100) / 100,
      squares: Math.round(measured.squares * 1000) / 1000,
      planes: measured.planes.map((plane) => ({
        name: plane.name,
        areaSqFt: Math.round(plane.area * 100) / 100,
        pitchRisePer12: Math.round(plane.pitch * 10) / 10,
      })),
      accuracy: input.roofDrawing.accuracy ?? null,
      siteVerified: input.roofDrawing.verified,
    };
  }

  const qualifier = input.qualifier ?? {};
  const commonBrowardFields = {
    "Job Address": input.propertyAddress || null,
    "Unit": null,
    "City": null,
    "Tax Folio No.": input.propertyFolio,
    "Flood Zn": null,
    "BFE": null,
    "Floor Area": null,
    "Job Value": null,
    "Building Use": null,
    "Construction Type": null,
    "Occupancy Group": null,
    "Present Use": null,
    "Proposed Use": null,
    "Description of Work": null,
    "Legal Description": null,
    "Property Owner": null,
    "Property Owner — Phone": null,
    "Property Owner — Email": null,
    "Owner's Address": null,
    "Contracting Co.": input.companyName,
    "Contracting Co. — Phone": qualifier.qualifier_phone || null,
    "Contracting Co. — Email": qualifier.qualifier_email || null,
    "Company Address": null,
    "Qualifier's Name": qualifier.qualifier_name || null,
    "Owner-Builder": null,
    "License Number": qualifier.ccc_license_number || null,
    "Business Tax Receipt Number": null,
    "Architect/Engineer's Name": null,
    "Architect/Engineer's Phone": null,
    "Architect/Engineer's Email": null,
    "Bonding Company": null,
    "Fee Simple Titleholder's Name": null,
    "Mortgage Lender's Name": null,
    "Owner / Agent Signature": "Must be signed and notarized on the official form",
    "Qualifier Signature": "Must be signed and notarized on the official form",
  };
  const miamiDadeOfficialSources = [
    "https://www.miamidade.gov/permits/library/roofing-permit.pdf",
    "https://www.miamidade.gov/resources/economy/permits/documents/roof-section-a-b.pdf",
  ];
  const miamiDadeFormNames = [
    "HVHZ Uniform Roofing Permit instruction page",
    "HVHZ Sections A & B — General Information and Roof Plan",
  ];
  if (input.roofingSystem === "low_slope") {
    miamiDadeFormNames.push("Section C — select the applicable single-ply membrane or built-up roof system form");
    miamiDadeOfficialSources.push(
      "https://www.miamidade.gov/resources/economy/permits/documents/roof-section-c-single-ply-membrane-roof-systems.pdf",
      "https://www.miamidade.gov/resources/economy/permits/documents/roof-section-c-built-up-roof-systems.pdf",
    );
  } else if (input.roofingSystem === "asphalt_shingle") {
    miamiDadeFormNames.push("Section D — Shingle Roof System");
    miamiDadeOfficialSources.push("https://www.miamidade.gov/resources/economy/permits/documents/roof-section-d-shingle-roof.pdf");
  } else if (input.roofingSystem === "metal") {
    miamiDadeFormNames.push("Section D — Metal Roof System");
    miamiDadeOfficialSources.push("https://www.miamidade.gov/resources/economy/permits/documents/roof-section-d-metal-roof.pdf");
  } else if (input.roofingSystem === "tile") {
    miamiDadeFormNames.push("Section D — Tile Roof System", "Section E — Tile Calculations");
    miamiDadeOfficialSources.push(
      "https://www.miamidade.gov/resources/economy/permits/documents/roof-section-d-tile-roof.pdf",
      "https://www.miamidade.gov/resources/economy/permits/documents/roof-section-e.pdf",
    );
  } else if (input.roofingSystem === "wood_shake") {
    miamiDadeFormNames.push("Section D — Wood Shingle / Shake Roof System");
    miamiDadeOfficialSources.push("https://www.miamidade.gov/resources/economy/permits/documents/roof-section-d-wood-shake.pdf");
  }
  if (["reroof", "multifamily_reroof", "commercial_reroof"].includes(input.projectKind ?? "unknown")) {
    miamiDadeFormNames.push("Owner's Notification for Roofing Considerations — Form 1524");
    miamiDadeOfficialSources.push("https://www.miamidade.gov/resources/economy/permits/documents/roof-owners-notification.pdf");
  }
  const officialFormMap = input.profileId === "miami-dade-unincorporated"
    ? {
        formNames: [
          "Uniform Roofing Permit Application",
          "HVHZ Roof Permit Section A & B (includes roof plan)",
          ...miamiDadeSections.includes("C") ? ["HVHZ Section C — applicable low-slope assembly form(s)"] : [],
          ...miamiDadeSections.includes("D") ? [input.roofingSystem === "metal" ? "HVHZ Section D — Metal Roof System" : input.roofingSystem === "tile" ? "HVHZ Section D — Tile Roof System" : "HVHZ Section D — Shingle / applicable roof system"] : [],
          ...miamiDadeSections.includes("E") ? ["HVHZ Section E — Tile Calculations"] : [],
          ...(input.roofingSystem === "low_slope" ? ["Applicable HVHZ coping, edge, gutter and parapet detail forms"] : []),
          "Owner's Notification for Roofing Considerations (re-roofing only)",
        ],
        officialSources: miamiDadeOfficialSources,
        fields: {
          "Roof category / roof type": input.roofingSystem,
          "Required HVHZ sections": miamiDadeSections,
          "Roof plan diagram": roofMeasurement ? "Measured CRM roof plan included as a supporting drawing; complete official Section A & B and any required signed/sealed drawings" : null,
          "Property folio": input.propertyFolio,
          "NOA / Florida Product Approval numbers": input.productApprovals.map((item) => item.number),
          "Owner notification": input.projectKind === "reroof" || input.projectKind === "multifamily_reroof" || input.projectKind === "commercial_reroof" ? "Required for reroof; attach completed official form" : "Confirm for project type",
        },
      }
    : input.profileId === "miami-city-residential-roofing"
      ? {
          formNames: ["City of Miami Building Roofing Permit application through iBuild", "Uniform Roofing Application (upload as application document)", "NOA or Florida Product Approval for roofing materials", "City standard file-named drawing/document uploads", ...(input.projectKind === "reroof" || input.projectKind === "multifamily_reroof" || input.projectKind === "commercial_reroof" ? ["Owner Notification for Roofing Considerations / reroof disclosure — confirm the current form for this application"] : [])],
          officialSources: ["https://www.miami.gov/Permits-Construction/Permit-Catalog/Get-a-Roofing-Permit", "https://www.miami.gov/files/assets/public/v/2/document-resources/pdf-docs/building/checklists/residential-permit-re-roofing-shingle-roof-applicant-checklist_remediated.pdf"],
          fields: {
            "Property folio": input.propertyFolio,
            "Roof plan with dimensions and slope": roofMeasurement ? "Measured CRM plan included as supporting drawing; upload to the correct ePlan drawing folder and verify city requirements" : null,
            "Roofing system": input.roofingSystem,
            "NOA / Florida Product Approval": input.productApprovals.map((item) => item.number),
            "Owner-builder eligibility": input.roofingSystem === "asphalt_shingle" ? "Residential shingle owner-builder option is limited; confirm exam and interview" : null,
            "iBuild / ePlan workflow": "Apply in iBuild; upload drawings and documents in ProjectDox/ePlan after application and payment steps",
            "Owner's Notification Form 1524": input.checklist?.items.some((item) => item.id === "miami-city-owner-notification") ?? false,
          },
        }
      : input.profileId === "broward-coral-springs-residential-reroof"
        ? {
            formNames: ["Broward County Uniform Building Permit Application", "Building Permit Application Zoning Addendum", "Roofers Application Packet"],
            officialSources: ["https://www.broward.org/CodeAppeals/Documents/Broward%20County%20Uniform%20Building%20Permit%20Application.pdf", "https://www.coralsprings.gov/files/assets/public/v/11/documents/building/checklists/013.0-roof-reroof-permit-application-checklist-ada.pdf"],
            fields: commonBrowardFields,
          }
        : input.profileId?.startsWith("broward-")
          ? {
              formNames: ["Broward County Uniform Building Permit Application", "Jurisdiction-specific roofing checklist / attachments"],
              officialSources: ["https://www.broward.org/CodeAppeals/Documents/Broward%20County%20Uniform%20Building%20Permit%20Application.pdf", ...(input.checklist?.profile.sourceUrls ?? [])],
              fields: commonBrowardFields,
            }
          : input.profileId === "monroe-county-unincorporated-roofing"
            ? {
                formNames: ["Monroe County online permit application — no paper application required for online filing"],
                officialSources: ["https://www.monroecounty-fl.gov/onlinepermitting", "https://www.monroecounty-fl.gov/buildingpermits"],
                fields: {
                  "Property address": input.propertyAddress || null,
                  "Roofing system / project scope": input.roofingSystem,
                  "Owner-builder reroof form": input.projectKind === "reroof" ? "Check owner-builder applicability and attach County requirement form if applicable" : null,
                  "Notice of Commencement": input.noticeOfCommencement ? "NOC record available; verify recording and upload requirements" : null,
                  "Roof plan / supporting documents": roofMeasurement ? "Measured roof plan included; upload other documents requested by plan review" : null,
                },
              }
            : {
                formNames: [],
                officialSources: input.checklist?.profile.sourceUrls ?? [],
                fields: {},
              };
  const missingFieldValues: Array<[string, unknown]> = [
    ["property.ownerName", null],
    ["property.ownerPhone", null],
    ["property.ownerEmail", null],
    ["property.city", null],
    ["property.state", "FL"],
    ["property.zip", null],
    ["property.legalDescription", null],
    ["project.jobValueCents", null],
    ["property.unit", null],
    ["property.floodZone", null],
    ["property.baseFloodElevation", null],
    ["property.floorArea", null],
    ["property.legalDescription", null],
    ["property.ownerName", null],
    ["property.ownerPhone", null],
    ["property.ownerEmail", null],
    ["project.jobValueCents", null],
    ["project.buildingUse", null],
    ["project.constructionType", null],
    ["project.occupancyGroup", null],
    ["project.presentUse", null],
    ["project.proposedUse", null],
    ["project.description", null],
    ["contractor.companyName", input.companyName || null],
    ["contractor.businessAddress", null],
    ["contractor.businessTaxReceiptNumber", null],
    ["contractor.phone", qualifier.qualifier_phone || null],
    ["contractor.email", qualifier.qualifier_email || null],
    ["qualifier.name", qualifier.qualifier_name || null],
    ["qualifier.cccLicenseNumber", qualifier.ccc_license_number || null],
    ["roof.measuredGeometry", roofMeasurement],
  ];
  const missingFields = missingFieldValues.filter(([, value]) => value == null).map(([field]) => field);

  return {
    schemaVersion: 1,
    handoffMode: "manual_review_clipboard",
    submissionNotice: "This payload is a preparation aid only. It does not fill or submit the municipality portal. Confirm every field against the current official application before filing.",
    missingFieldsNotice: "These are data fields not currently available in the CRM record; they are not a declaration that every field is required by every jurisdiction.",
    jurisdiction: {
      name: input.jurisdiction,
      profileId: input.profileId,
      portalUrl: input.portalUrl,
      authorityConfirmed: input.checklist?.authorityConfirmed ?? false,
      codeReferenceCurrent: input.checklist?.codeReferenceCurrent ?? false,
      requiredRoofingSections: input.checklist?.requiredRoofingSections ?? [],
      requiredDocuments: (input.checklist?.items ?? []).map((item) => ({
        label: item.label,
        detail: item.detail,
        appliesWhen: item.appliesWhen,
        officialSourceUrl: item.sourceUrl,
      })),
      warnings: input.checklist?.warnings ?? ["No jurisdiction-specific official checklist was available for this permit record."],
      officialFormMap,
    },
    property: {
      address: input.propertyAddress || null,
      folio: input.propertyFolio,
      ownerName: null,
      ownerPhone: null,
      ownerEmail: null,
      unit: null,
      city: null,
      state: "FL",
      zip: null,
      legalDescription: null,
      floodZone: null,
      baseFloodElevation: null,
      floorAreaSqFt: null,
    },
    project: {
      permitType: input.permitType,
      projectKind: input.projectKind,
      roofingSystem: input.roofingSystem,
      description: null,
      buildingUse: null,
      constructionType: null,
      occupancyGroup: null,
      presentUse: null,
      proposedUse: null,
      internalNotes: input.applicationNotes || null,
      jobValueCents: null,
      permitFeeCents: input.permitFeeCents,
    },
    contractor: {
      companyName: input.companyName || null,
      businessAddress: null,
      businessTaxReceiptNumber: null,
      phone: qualifier.qualifier_phone || null,
      email: qualifier.qualifier_email || null,
      qualifierName: qualifier.qualifier_name || null,
      cccLicenseNumber: qualifier.ccc_license_number || null,
    },
    qualifier: {
      name: qualifier.qualifier_name || null,
      cccLicenseNumber: qualifier.ccc_license_number || null,
    },
    roofMeasurement,
    productApprovals: input.productApprovals,
    noticeOfCommencement: input.noticeOfCommencement,
    missingFields,
  };
}
