import { describe, expect, it } from "vitest";
import {
  getPacketMissingInfo,
  getPermitReadiness,
  type PermitReadinessInput,
} from "@/lib/permit-readiness";

const completeInput: PermitReadinessInput = {
  application: {
    jurisdiction_name: "Miami-Dade County",
    permit_type: "Roof replacement",
    roof_system: "metal",
    assembly_id: "assembly-metal-xfr",
    underlayment: "Polystick XFR",
    attachment_method: "Mechanically fastened",
    folio_number: "30-1234-001-0010",
    legal_description: "LOT 1 BLK 2 EXAMPLE SUBDIVISION PB 1 PG 1",
    owner_name: "Example Owner",
    contract_value_cents: 4_500_000,
    portal_url: "https://www.miamidade.gov/global/economy/building/how-to-apply-for-permit.page",
  },
  settings: {
    company_name: "Roofer Masters",
    company_legal_name: "Roofer Masters LLC",
    company_address_line: "26620 SW 138th Ct",
    company_city: "Homestead",
    company_state: "FL",
    company_zip: "33032",
    qualifier_name: "Qualifier Example",
    ccc_license_number: "CCC0000000",
  },
  hasDrawing: true,
  approvalCount: 2,
  verifiedApprovalCount: 1,
  noc: { assessed: true, required: true, recorded: true },
};

describe("permit readiness", () => {
  it("reports nothing missing for a complete record", () => {
    expect(getPermitReadiness(completeInput)).toEqual([]);
    expect(getPacketMissingInfo(completeInput)).toEqual([]);
  });

  it("flags every unrecorded application field on an empty record", () => {
    const missing = getPermitReadiness({
      application: {},
      settings: {},
      hasDrawing: false,
      approvalCount: 0,
      verifiedApprovalCount: 0,
      noc: null,
    });
    const keys = missing.map((item) => item.key);
    for (const key of [
      "jurisdiction",
      "permit_type",
      "roof_system",
      "underlayment",
      "attachment_method",
      "folio_number",
      "legal_description",
      "owner_name",
      "contract_value",
      "drawing",
      "approvals",
      "company_name",
      "company_address",
      "qualifier_name",
      "ccc_license_number",
    ]) {
      expect(keys).toContain(key);
    }
  });

  it("never treats a missing CCC number as satisfied", () => {
    const missing = getPermitReadiness({
      ...completeInput,
      settings: { ...completeInput.settings, ccc_license_number: "" },
    });
    expect(missing.map((item) => item.key)).toEqual(["ccc_license_number"]);
    expect(missing[0]?.severity).toBe("required");
  });

  it("requires a recorded NOC before inspections when the assessment says required", () => {
    const missing = getPermitReadiness({
      ...completeInput,
      noc: { assessed: true, required: true, recorded: false },
    });
    expect(missing.map((item) => item.key)).toEqual(["noc_recorded"]);
  });

  it("treats portal URL, approval verification, and NOC assessment as recommended only", () => {
    const missing = getPermitReadiness({
      ...completeInput,
      application: { ...completeInput.application, portal_url: null },
      verifiedApprovalCount: 0,
      noc: null,
    });
    expect(missing.every((item) => item.severity === "recommended")).toBe(true);
    expect(getPacketMissingInfo({ ...completeInput, noc: null })).toEqual([]);
  });

  it("flags an ungenerated documents package and an unprepared affidavit as recommended", () => {
    const missing = getPermitReadiness({
      ...completeInput,
      documents: {
        packageGenerated: false,
        nocStatus: "not_started",
        affidavitStatus: "not_prepared",
      },
    });
    const keys = missing.map((item) => item.key);
    expect(keys).toContain("documents_package");
    expect(keys).toContain("affidavit_prepared");
    expect(missing.every((item) => item.severity === "recommended")).toBe(true);
    // Recommended document items never block the packet's missing-info list.
    expect(
      getPacketMissingInfo({
        ...completeInput,
        documents: {
          packageGenerated: false,
          nocStatus: "not_started",
          affidavitStatus: "not_prepared",
        },
      }),
    ).toEqual([]);
  });

  it("walks the affidavit and NOC paper steps as they advance", () => {
    const affidavitSigned = getPermitReadiness({
      ...completeInput,
      documents: { packageGenerated: true, nocStatus: "notarized", affidavitStatus: "signed" },
    });
    expect(affidavitSigned.map((item) => item.key)).toEqual(["affidavit_notarized"]);

    const nocPrepared = getPermitReadiness({
      ...completeInput,
      documents: { packageGenerated: true, nocStatus: "prepared", affidavitStatus: "filed" },
    });
    expect(nocPrepared.map((item) => item.key)).toEqual(["noc_signed"]);

    const allDone = getPermitReadiness({
      ...completeInput,
      documents: { packageGenerated: true, nocStatus: "recorded", affidavitStatus: "filed" },
    });
    expect(allDone).toEqual([]);
  });

  it("stays silent about documents when no document state is supplied", () => {
    expect(getPermitReadiness(completeInput)).toEqual([]);
  });
});
