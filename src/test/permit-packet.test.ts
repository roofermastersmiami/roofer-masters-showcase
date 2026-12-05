import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import {
  assemblePermitPacketPdf,
  createPermitPacketPdf,
  displayPermitDate,
} from "@/lib/permit-packet";
import type { RoofDrawing } from "@/lib/roof-geometry";

describe("permit summary PDF", () => {
  it("creates a readable PDF containing the supplied permit record", async () => {
    const bytes = await createPermitPacketPdf({
      jobTitle: "Roof replacement",
      propertyAddress: "100 Example Street, Miami, FL",
      jurisdiction: "Miami-Dade County",
      permitType: "Roof replacement",
      permitNumber: "TEST-123",
      status: "issued",
      submittedAt: "2026-11-01T14:00:00.000Z",
      issuedAt: "2026-11-03T14:00:00.000Z",
      expiresAt: "2027-11-03",
      feeCents: 12500,
      applicationNotes: "Test record only",
      inspections: [
        {
          type: "Roof dry-in",
          status: "scheduled",
          scheduledAt: "2026-11-10T14:00:00.000Z",
          confirmationNumber: "CONF-456",
        },
      ],
    });

    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    const loaded = await PDFDocument.load(bytes);
    expect(loaded.getPageCount()).toBeGreaterThan(0);
  });

  it("renders catalog approval references, official links, and document statuses", async () => {
    const bytes = await createPermitPacketPdf({
      jobTitle: "Roof replacement",
      propertyAddress: "100 Example Street, Miami, FL",
      jurisdiction: "Miami-Dade County",
      permitType: "Roof replacement",
      status: "draft",
      inspections: [],
      catalogApprovals: [
        {
          kind: "miami_dade_noa",
          number: "23-1115.06",
          item: "Polystick XFR Underlayment (1.5 Sq)",
          system: "Metal Roof",
        },
      ],
      officialLinks: {
        portalUrl: "https://www.miamidade.gov/Apps/RER/ePermittingMenu/Home/Permits",
        floridaProductApprovalSearchUrl: "https://www.floridabuilding.org/pr/pr_app_srch.aspx",
        miamiDadeNoaSearchUrl: "https://www.miamidade.gov/building/pc-search_app.asp",
        recordsSearch: {
          label: "Miami-Dade permit records search",
          url: "https://www.miamidade.gov/Apps/RER/ePermittingMenu/Home/Permits",
        },
      },
      documentStatuses: {
        noticeOfCommencement: "Prepared — waiting for the owner's signature",
        nailingAffidavit: "Not prepared yet",
      },
    });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    const loaded = await PDFDocument.load(bytes);
    expect(loaded.getPageCount()).toBeGreaterThan(0);
  });

  it("creates a multi-page packet for long notes and unbroken portal values", async () => {
    const bytes = await createPermitPacketPdf({
      jobTitle: "Roof replacement",
      propertyAddress: "100 Example Street, Miami, FL",
      jurisdiction: "Miami-Dade County",
      permitType: "Roof replacement",
      portalUrl: `https://example.gov/${"permit-reference".repeat(60)}`,
      status: "draft",
      applicationNotes: "Long note " + "X".repeat(2400),
      inspections: [],
    });
    const loaded = await PDFDocument.load(bytes);
    expect(loaded.getPageCount()).toBeGreaterThan(1);
  });

  it("creates a valid packet when no inspections or optional details exist", async () => {
    const bytes = await createPermitPacketPdf({
      jobTitle: "Roof repair",
      propertyAddress: "",
      jurisdiction: "City of Miami",
      permitType: "Roof repair",
      status: "draft",
      inspections: [],
    });

    const loaded = await PDFDocument.load(bytes);
    // The cover sheet lists every application field (owner, folio, legal
    // description, roof system, underlayment, attachment, contract value)
    // so a sparse record now spans two pages instead of one.
    expect(loaded.getPageCount()).toBe(2);
  });

  it("merges real uploaded PDF attachments after the CRM preparation cover sheet", async () => {
    const source = await PDFDocument.create();
    source.addPage([612, 792]);
    source.addPage([612, 792]);
    const attachmentBytes = await source.save();
    const bytes = await assemblePermitPacketPdf(
      {
        company: { qualifierName: "Test Qualifier", cccLicenseNumber: "CCC1234567" },
        jobTitle: "Roof replacement",
        propertyAddress: "100 Example Street, Miami, FL",
        jurisdiction: "Miami-Dade County",
        permitType: "Roof replacement",
        status: "draft",
        inspections: [],
      },
      [{ name: "NOA-attachment.pdf", contentType: "application/pdf", bytes: attachmentBytes }],
    );
    const merged = await PDFDocument.load(bytes);
    expect(merged.getPageCount()).toBe(4);
  });

  it("embeds uploaded official-form scans (PNG) as packet pages", async () => {
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8//8/AwMDEwMDAwMDAwAkBgMB/DXemwAAAABJRU5ErkJggg==";
    const pngBytes = Uint8Array.from(atob(pngBase64), (character) => character.charCodeAt(0));
    const packetData = {
      jobTitle: "Roof replacement",
      propertyAddress: "100 Example Street, Miami, FL",
      jurisdiction: "Miami-Dade County",
      permitType: "Roof replacement",
      status: "draft",
      officialFormNames: ["HVHZ Section A & B"],
      officialFormSources: [
        "https://www.miamidade.gov/resources/economy/permits/documents/roof-section-a-b.pdf",
      ],
      inspections: [],
    };
    const cover = await createPermitPacketPdf(packetData);
    const coverPageCount = (await PDFDocument.load(cover)).getPageCount();
    const bytes = await assemblePermitPacketPdf(packetData, [
      {
        name: "completed-section-a-b.png",
        contentType: "image/png",
        bytes: pngBytes,
      },
    ]);
    const merged = await PDFDocument.load(bytes);
    expect(merged.getPageCount()).toBe(coverPageCount + 1);
  });

  it("adds a vector roof plan from saved measured roof geometry", async () => {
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
    const bytes = await assemblePermitPacketPdf(
      {
        jobTitle: "Measured roof",
        propertyAddress: "100 Example Street, Miami, FL",
        jurisdiction: "City of Miami",
        permitType: "Roof replacement",
        status: "draft",
        inspections: [],
        roofDrawing,
      },
      [],
    );
    const loaded = await PDFDocument.load(bytes);
    expect(loaded.getPageCount()).toBe(3);
  });

  it("prints the MISSING INFORMATION section when the readiness check reports gaps", async () => {
    // Defect check from the 2026-12-04 live walkthrough: the in-app
    // readiness panel listed missing items, and the generated packet must
    // print them too (permit-readiness getPacketMissingInfo feeds this).
    const packetText = async (bytes: Uint8Array) => {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false } as never).promise;
      const texts: string[] = [];
      for (let index = 1; index <= doc.numPages; index++) {
        const page = await doc.getPage(index);
        const content = await page.getTextContent();
        texts.push(content.items.map((item) => (item as { str: string }).str).join(" "));
      }
      return texts.join("\n");
    };
    const base = {
      jobTitle: "Roof replacement",
      propertyAddress: "100 Example Street, Miami, FL",
      jurisdiction: "Miami-Dade County",
      permitType: "Roof replacement",
      status: "draft",
      inspections: [],
    };
    const withGaps = await packetText(
      await assemblePermitPacketPdf(
        {
          ...base,
          missingInfo: ["Qualifier name", "Qualifier CCC license number"],
        },
        [],
      ),
    );
    expect(withGaps).toContain("MISSING INFORMATION");
    expect(withGaps).toContain("Qualifier name");
    expect(withGaps).toContain("Qualifier CCC license number");

    const complete = await packetText(await assemblePermitPacketPdf({ ...base }, []));
    expect(complete).not.toContain("MISSING INFORMATION");
  }, 60000);

  it("rejects unsupported uploaded attachment formats", async () => {
    await expect(
      assemblePermitPacketPdf(
        {
          jobTitle: "Roof replacement",
          propertyAddress: "",
          jurisdiction: "Miami-Dade County",
          permitType: "Roof replacement",
          status: "draft",
          inspections: [],
        },
        [{ name: "notes.txt", contentType: "text/plain", bytes: new Uint8Array([1, 2, 3]) }],
      ),
    ).rejects.toThrow("Unsupported permit attachment");
  });
});

describe("permit expiration date formatting", () => {
  it("preserves the stored calendar date without timezone conversion", () => {
    expect(displayPermitDate("2027-11-03")).toBe("November 3, 2027");
    expect(displayPermitDate("2024-02-29")).toBe("February 29, 2024");
    expect(displayPermitDate("2025-02-29")).toBe("2025-02-29");
  });

  it("handles missing and malformed date-only values safely", () => {
    expect(displayPermitDate(null)).toBe("Not recorded");
    expect(displayPermitDate("not-a-date")).toBe("not-a-date");
    expect(displayPermitDate("2027-02-30")).toBe("2027-02-30");
  });
});
