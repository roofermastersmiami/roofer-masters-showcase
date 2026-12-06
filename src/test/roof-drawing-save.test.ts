import { describe, expect, it } from "vitest";
import { saveReportDrawingRecord, type RoofDrawingSaveDeps } from "@/lib/roof-drawing-save.server";
import { roofPreset } from "@/lib/roof-geometry";

/**
 * The shared report-linked drawing save (src/lib/roof-drawing-save.server.ts):
 * the one save both the browser's saveRoofDrawing handler and the
 * server-side finisher tick run, so a drawing and its report can
 * never diverge between the two paths.
 */

const COMPANY_ID = "b54b9973-66bc-4cc9-aa33-5020d6f8a7e1";
const PROPERTY_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_PROPERTY_ID = "44444444-4444-4444-8444-444444444444";
const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const PARENT_ID = "22222222-2222-4222-8222-222222222222";

function makeGeometry() {
  return roofPreset("gable");
}

function makeDeps(overrides: Partial<RoofDrawingSaveDeps> = {}): {
  deps: RoofDrawingSaveDeps;
  calls: {
    inserted: Array<Record<string, unknown>>;
    updatedOrders: Array<Record<string, unknown>>;
    deletedDrawings: string[];
  };
} {
  const calls = {
    inserted: [] as Array<Record<string, unknown>>,
    updatedOrders: [] as Array<Record<string, unknown>>,
    deletedDrawings: [] as string[],
  };
  const deps: RoofDrawingSaveDeps = {
    getParent: async () => ({ revision: 2, property_id: PROPERTY_ID }),
    getReport: async () => ({ property_id: PROPERTY_ID }),
    insertDrawing: async (row) => {
      calls.inserted.push(row as unknown as Record<string, unknown>);
      return { id: "33333333-3333-4333-8333-333333333333" };
    },
    updateOrder: async (input) => {
      calls.updatedOrders.push(input as unknown as Record<string, unknown>);
      return true;
    },
    deleteDrawing: async (id) => {
      calls.deletedDrawings.push(id);
    },
    ...overrides,
  };
  return { deps, calls };
}

describe("saveReportDrawingRecord", () => {
  it("saves a first revision and links the report to it as received", async () => {
    const { deps, calls } = makeDeps();
    const { id } = await saveReportDrawingRecord(deps, {
      companyId: COMPANY_ID,
      propertyId: PROPERTY_ID,
      title: "Roof measurement report",
      geometry: makeGeometry(),
      parentId: null,
      media: [],
      reportId: ORDER_ID,
    });
    expect(id).toBe("33333333-3333-4333-8333-333333333333");
    expect(calls.inserted).toHaveLength(1);
    expect(calls.inserted[0]!["revision"]).toBe(1);
    expect(calls.inserted[0]!["parent_id"]).toBeNull();
    expect(calls.inserted[0]!["report_order_id"]).toBe(ORDER_ID);
    expect(calls.updatedOrders).toHaveLength(1);
    expect(calls.updatedOrders[0]!["drawing_id"]).toBe(id);
    // The preset is unverified, so the save leaves the order
    // "requested" — "received" only lands with the PDF attach.
    expect(calls.updatedOrders[0]!["status"]).toBe("requested");
    expect(calls.updatedOrders[0]!["company_id"]).toBe(COMPANY_ID);
  });

  it("saves the next revision off the parent and keeps the report linked", async () => {
    const { deps, calls } = makeDeps();
    const { id } = await saveReportDrawingRecord(deps, {
      companyId: COMPANY_ID,
      propertyId: PROPERTY_ID,
      title: "Roof measurement report",
      geometry: makeGeometry(),
      parentId: PARENT_ID,
      media: [],
      reportId: ORDER_ID,
    });
    expect(id).toBe("33333333-3333-4333-8333-333333333333");
    expect(calls.inserted[0]!["revision"]).toBe(3);
    expect(calls.inserted[0]!["parent_id"]).toBe(PARENT_ID);
  });

  it("refuses a parent from another property", async () => {
    const { deps } = makeDeps({
      getParent: async () => ({ revision: 2, property_id: OTHER_PROPERTY_ID }),
    });
    await expect(
      saveReportDrawingRecord(deps, {
        companyId: COMPANY_ID,
        propertyId: PROPERTY_ID,
        title: "Roof measurement report",
        geometry: makeGeometry(),
        parentId: PARENT_ID,
        media: [],
        reportId: ORDER_ID,
      }),
    ).rejects.toThrow("different property");
  });

  it("refuses a report from another property", async () => {
    const { deps } = makeDeps({
      getReport: async () => ({ property_id: OTHER_PROPERTY_ID }),
    });
    await expect(
      saveReportDrawingRecord(deps, {
        companyId: COMPANY_ID,
        propertyId: PROPERTY_ID,
        title: "Roof measurement report",
        geometry: makeGeometry(),
        parentId: null,
        media: [],
        reportId: ORDER_ID,
      }),
    ).rejects.toThrow("same property");
  });

  it("deletes the inserted drawing when the order update does not land", async () => {
    const { deps, calls } = makeDeps({ updateOrder: async () => false });
    await expect(
      saveReportDrawingRecord(deps, {
        companyId: COMPANY_ID,
        propertyId: PROPERTY_ID,
        title: "Roof measurement report",
        geometry: makeGeometry(),
        parentId: null,
        media: [],
        reportId: ORDER_ID,
      }),
    ).rejects.toThrow("Could not link the saved drawing to its roof report.");
    expect(calls.deletedDrawings).toEqual(["33333333-3333-4333-8333-333333333333"]);
  });

  it("lets a revision conflict through recognizably for the caller to stand down on", async () => {
    const { deps } = makeDeps({
      insertDrawing: async () => {
        throw new Error(
          'duplicate key value violates unique constraint "roof_drawings_parent_revision_unique" (code 23505)',
        );
      },
    });
    await expect(
      saveReportDrawingRecord(deps, {
        companyId: COMPANY_ID,
        propertyId: PROPERTY_ID,
        title: "Roof measurement report",
        geometry: makeGeometry(),
        parentId: PARENT_ID,
        media: [],
        reportId: ORDER_ID,
      }),
    ).rejects.toThrow("roof_drawings_parent_revision_unique");
  });
});
