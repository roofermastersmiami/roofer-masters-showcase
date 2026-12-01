import { describe, expect, it } from "vitest";
import {
  clampZoom,
  PDF_ZOOM_FIT,
  PDF_ZOOM_MAX,
  PDF_ZOOM_MIN,
  zoomIn,
  zoomOut,
} from "@/lib/pdf-zoom";

describe("pdf zoom steps", () => {
  it("steps 25% at a time from fit width", () => {
    expect(zoomIn(PDF_ZOOM_FIT)).toBe(1.25);
    expect(zoomOut(PDF_ZOOM_FIT)).toBe(0.75);
    expect(zoomIn(zoomIn(PDF_ZOOM_FIT))).toBe(1.5);
  });

  it("clamps at 50% and 200%", () => {
    expect(zoomOut(PDF_ZOOM_MIN)).toBe(PDF_ZOOM_MIN);
    expect(zoomIn(PDF_ZOOM_MAX)).toBe(PDF_ZOOM_MAX);
    expect(clampZoom(0.1)).toBe(PDF_ZOOM_MIN);
    expect(clampZoom(3)).toBe(PDF_ZOOM_MAX);
    expect(clampZoom(1.234)).toBe(1.23);
  });

  it("falls back to fit width for non-finite values", () => {
    expect(clampZoom(Number.NaN)).toBe(PDF_ZOOM_FIT);
    expect(clampZoom(Number.POSITIVE_INFINITY)).toBe(PDF_ZOOM_FIT);
  });
});
