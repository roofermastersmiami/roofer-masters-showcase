import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { neighborFlyerPdf } from "@/lib/neighbor-flyer-pdf";

describe("neighborFlyerPdf", () => {
  it("builds a one-page flyer from the company branding and the job's street", async () => {
    const bytes = await neighborFlyerPdf({
      companyName: "Roofer Masters",
      companyPhone: "305-942-3093",
      streetLabel: "SW 139th Ct",
      city: "Miami",
    });
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
  });

  it("refuses copy carrying a banned claim", async () => {
    await expect(
      neighborFlyerPdf({
        companyName: "Licensed and Insured Roofing",
        streetLabel: "SW 139th Ct",
        city: "Miami",
      }),
    ).rejects.toThrow(/banned-claims/);
    await expect(neighborFlyerPdf({ streetLabel: "" })).rejects.toThrow(/street/);
  });
});
