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
    ["contractor.companyName", null],
    ["contractor.businessAddress", null],
    ["contractor.businessTaxReceiptNumber", null],
    ["qualifier.name", qualifier.qualifier_name || null],
    ["qualifier.cccLicenseNumber", qualifier.ccc_license_number || null],
    ["qualifier.phone", qualifier.qualifier_phone || null],
    ["qualifier.email", qualifier.qualifier_email || null],
    ["roof.measuredGeometry", roofMeasurement],
  ];
  const missingFields = missingFieldValues.filter(([, value]) => value == null).map(([field]) => field);

  return {
    schemaVersion: 1,
    handoffMode: "manual_review_clipboard",
    submissionNotice: "This payload is a preparation aid only. It does not fill or submit the municipality portal. Confirm every field against the current official application before filing.",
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
    },
    project: {
      permitType: input.permitType,
      projectKind: input.projectKind,
      roofingSystem: input.roofingSystem,
      description: null,
      internalNotes: input.applicationNotes || null,
      jobValueCents: null,
      permitFeeCents: input.permitFeeCents,
    },
    contractor: {
      companyName: null,
      businessAddress: null,
      businessTaxReceiptNumber: null,
      qualifierName: qualifier.qualifier_name || null,
      cccLicenseNumber: qualifier.ccc_license_number || null,
      phone: qualifier.qualifier_phone || null,
      email: qualifier.qualifier_email || null,
    },
    roofMeasurement,
    productApprovals: input.productApprovals,
    noticeOfCommencement: input.noticeOfCommencement,
    missingFields,
  };
}
