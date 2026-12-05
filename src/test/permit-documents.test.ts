import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import {
  assemblePermitDocumentsPackagePdf,
  createNailingAffidavitPdf,
  createNoticeOfCommencementPdf,
  nocDocumentStatus,
  type PermitDocumentData,
} from "@/lib/permit-documents";

const fullData: PermitDocumentData = {
  companyName: "Roofer Masters LLC",
  companyAddress: "26620 SW 138th Ct, Homestead, FL 33032",
  companyPhone: "305-942-3093",
  qualifierName: "Fredy Ortez",
  cccLicenseNumber: null,
  ownerName: "Test Homeowner",
  ownerMailingAddress: "2602 W 71st Pl, Hialeah, FL 33016",
  propertyAddress: "2602 W 71st Pl, Hialeah, FL 33016",
  legalDescription: "Lot 12 Block 3, Example Subdivision, PB 40 PG 12",
  folioNumber: "30-0000-000-0000",
  permitNumber: null,
  jurisdictionName: "City of Hialeah",
  county: "Miami-Dade",
  permitType: "Roof replacement",
  roofSystem: "metal",
  underlayment: "Polystick XFR",
};

describe("permit documents package PDFs", () => {
  it("generates a valid Notice of Commencement PDF from CRM data", async () => {
    const bytes = await createNoticeOfCommencementPdf(fullData);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    const loaded = await PDFDocument.load(bytes);
    expect(loaded.getPageCount()).toBeGreaterThanOrEqual(1);
  });

  it("generates a valid nailing affidavit PDF from CRM data", async () => {
    const bytes = await createNailingAffidavitPdf(fullData);
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    const loaded = await PDFDocument.load(bytes);
    expect(loaded.getPageCount()).toBeGreaterThanOrEqual(1);
  });

  it("generates both documents even when the CRM record is nearly empty", async () => {
    const bytes = await assemblePermitDocumentsPackagePdf({});
    const loaded = await PDFDocument.load(bytes);
    // NOC pages + affidavit pages, all blanks — nothing invented.
    expect(loaded.getPageCount()).toBeGreaterThanOrEqual(2);
  });

  it("packages the NOC and the affidavit into one file", async () => {
    const [noc, affidavit, packaged] = await Promise.all([
      createNoticeOfCommencementPdf(fullData),
      createNailingAffidavitPdf(fullData),
      assemblePermitDocumentsPackagePdf(fullData),
    ]);
    const counts = await Promise.all(
      [noc, affidavit, packaged].map(async (bytes) =>
        (await PDFDocument.load(bytes)).getPageCount(),
      ),
    );
    expect(counts[2]).toBe(counts[0]! + counts[1]!);
  });
});

describe("nocDocumentStatus", () => {
  it("is not_started with no tracking and no generated package", () => {
    expect(nocDocumentStatus(null, false)).toBe("not_started");
    expect(nocDocumentStatus({ recording_status: "not_started" }, false)).toBe("not_started");
  });

  it("generation alone reaches only Prepared", () => {
    expect(nocDocumentStatus(null, true)).toBe("prepared");
    expect(nocDocumentStatus({ recording_status: "draft" }, false)).toBe("prepared");
  });

  it("advances only on human-confirmed dates", () => {
    expect(nocDocumentStatus({ recording_status: "draft", signed_on: "2026-12-05" }, true)).toBe(
      "signed",
    );
    expect(
      nocDocumentStatus(
        { recording_status: "draft", signed_on: "2026-12-05", notarized_on: "2026-12-06" },
        true,
      ),
    ).toBe("notarized");
  });

  it("is recorded only from the evidence-guarded tracking record", () => {
    expect(
      nocDocumentStatus(
        {
          recording_status: "recorded",
          signed_on: "2026-12-05",
          notarized_on: "2026-12-06",
        },
        true,
      ),
    ).toBe("recorded");
  });
});
