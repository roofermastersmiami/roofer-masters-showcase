import { describe, expect, it } from "vitest";
import {
  catalogApprovalsForJob,
  extractApprovalReferences,
  type CatalogApprovalRow,
} from "@/lib/permit-catalog-approvals";

const catalog: CatalogApprovalRow[] = [
  {
    id: "cat-xfr",
    system: "Metal Roof",
    item: "Polystick XFR Underlayment (1.5 Sq)",
    description:
      "Polystick XFR by Polyglass — self-adhered SBS underlayment. Miami-Dade NOA 23-1115.06. About 1.5 squares net per roll.",
  },
  {
    id: "cat-versashield",
    system: "Metal Roof",
    item: "GAF VersaShield (3.5 Sq)",
    description: "Fiberglass fire barrier. Miami-Dade NOA 26-0807.06.",
  },
  {
    id: "cat-panels",
    system: "Metal Roof",
    item: "Standing seam metal panels",
    description: "24-gauge Galvalume panels. HVHZ approved.",
  },
  {
    id: "cat-heritage",
    system: "Shingle Roof",
    item: "TAMKO Heritage Shingles",
    description: "Architectural shingles. Miami-Dade NOA 26-0331.03.",
  },
];

describe("extractApprovalReferences", () => {
  it("extracts a Miami-Dade NOA number exactly as printed", () => {
    expect(extractApprovalReferences("Miami-Dade NOA 23-1115.06 applies.")).toEqual([
      { kind: "miami_dade_noa", number: "23-1115.06" },
    ]);
  });

  it("dedupes repeated references and ignores empty text", () => {
    expect(extractApprovalReferences("NOA 23-1115.06 and again NOA 23-1115.06")).toHaveLength(1);
    expect(extractApprovalReferences("")).toEqual([]);
    expect(extractApprovalReferences(null)).toEqual([]);
    expect(extractApprovalReferences("No approvals mentioned.")).toEqual([]);
  });

  it("extracts an FL number only when tied to a Florida approval", () => {
    expect(
      extractApprovalReferences("Florida Product Approval FL 17678.1 for this panel."),
    ).toEqual([{ kind: "florida_product_approval", number: "FL17678.1" }]);
    expect(extractApprovalReferences("Ships from FL 33177 warehouse.")).toEqual([]);
  });
});

describe("catalogApprovalsForJob", () => {
  it("matches the underlayment the permit records to its catalog NOA", () => {
    const references = catalogApprovalsForJob(catalog, {
      roofSystem: "metal",
      underlayment: "Polystick XFR",
    });
    expect(references).toEqual([
      {
        catalogId: "cat-xfr",
        item: "Polystick XFR Underlayment (1.5 Sq)",
        system: "Metal Roof",
        kind: "miami_dade_noa",
        number: "23-1115.06",
      },
    ]);
  });

  it("does not leak another system's products into the job", () => {
    const references = catalogApprovalsForJob(catalog, {
      roofSystem: "metal",
      underlayment: "TAMKO Heritage",
    });
    expect(references).toEqual([]);
  });

  it("returns nothing when the job names no underlayment and no assembly", () => {
    expect(catalogApprovalsForJob(catalog, { roofSystem: "metal" })).toEqual([]);
    expect(catalogApprovalsForJob(catalog, { roofSystem: "other", underlayment: "XFR" })).toEqual(
      [],
    );
  });

  it("honours explicit catalog ids (the assembly path) across systems", () => {
    const references = catalogApprovalsForJob(catalog, {
      roofSystem: "metal",
      catalogIds: ["cat-heritage", "cat-panels"],
    });
    expect(references).toEqual([
      {
        catalogId: "cat-heritage",
        item: "TAMKO Heritage Shingles",
        system: "Shingle Roof",
        kind: "miami_dade_noa",
        number: "26-0331.03",
      },
    ]);
  });
});
