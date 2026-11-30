import { describe, expect, it } from "vitest";
import { isReportPdfStale, reportPdfDrawingId, reportPdfFileName } from "@/lib/roof-report-pdf";

const DRAWING_ID = "2436f615-adbe-4043-b866-9ebb7d84a886";
const OTHER_DRAWING_ID = "79c0cce9-b510-4a9b-849a-7574f18adf92";
const ORDER_ID = "cb73ab94-3a43-46e9-8065-1b0dccd230d9";

describe("reportPdfFileName", () => {
  it("versions the PDF to the drawing it was built from, on a unique path", () => {
    const first = reportPdfFileName(DRAWING_ID);
    const second = reportPdfFileName(DRAWING_ID);
    expect(first.startsWith(`${DRAWING_ID}-`)).toBe(true);
    expect(first.endsWith(".pdf")).toBe(true);
    // Same drawing, different upload: the random suffix keeps every
    // revision on its own object path.
    expect(first).not.toBe(second);
  });

  it("falls back to a bare-uuid name when no drawing id is known", () => {
    const name = reportPdfFileName(null);
    expect(name).toMatch(/^[0-9a-f-]{36}\.pdf$/);
    expect(reportPdfDrawingId(`roof-report/${ORDER_ID}/${name}`)).toBeNull();
  });
});

describe("reportPdfDrawingId", () => {
  it("reads the drawing id back from a versioned file name", () => {
    expect(
      reportPdfDrawingId(
        `roof-report/${ORDER_ID}/${DRAWING_ID}-5d93bc68-25df-4dfd-a5ee-bfc546701982.pdf`,
      ),
    ).toBe(DRAWING_ID);
  });

  it("returns null for a legacy bare-uuid file name (unversioned PDF)", () => {
    expect(
      reportPdfDrawingId(`roof-report/${ORDER_ID}/5d93bc68-25df-4dfd-a5ee-bfc546701982.pdf`),
    ).toBeNull();
  });

  it("returns null when there is no file", () => {
    expect(reportPdfDrawingId(null)).toBeNull();
    expect(reportPdfDrawingId(undefined)).toBeNull();
    expect(reportPdfDrawingId("")).toBeNull();
  });
});

describe("isReportPdfStale", () => {
  it("is current when the on-file PDF was built from the current drawing", () => {
    expect(
      isReportPdfStale({
        file_path: `roof-report/${ORDER_ID}/${DRAWING_ID}-5d93bc68-25df-4dfd-a5ee-bfc546701982.pdf`,
        drawing_id: DRAWING_ID,
      }),
    ).toBe(false);
  });

  it("is stale when the on-file PDF was built from an older drawing", () => {
    expect(
      isReportPdfStale({
        file_path: `roof-report/${ORDER_ID}/${OTHER_DRAWING_ID}-5d93bc68-25df-4dfd-a5ee-bfc546701982.pdf`,
        drawing_id: DRAWING_ID,
      }),
    ).toBe(true);
  });

  it("is stale for a legacy unversioned PDF — it regenerates once from the current drawing", () => {
    expect(
      isReportPdfStale({
        file_path: `roof-report/${ORDER_ID}/5d93bc68-25df-4dfd-a5ee-bfc546701982.pdf`,
        drawing_id: DRAWING_ID,
      }),
    ).toBe(true);
  });

  it("is not stale when there is no PDF yet, or no drawing yet", () => {
    expect(isReportPdfStale({ file_path: null, drawing_id: DRAWING_ID })).toBe(false);
    expect(
      isReportPdfStale({
        file_path: `roof-report/${ORDER_ID}/${DRAWING_ID}-5d93bc68-25df-4dfd-a5ee-bfc546701982.pdf`,
        drawing_id: null,
      }),
    ).toBe(false);
  });
});
