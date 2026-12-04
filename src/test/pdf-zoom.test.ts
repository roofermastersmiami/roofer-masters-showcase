import { describe, expect, it } from "vitest";
import {
  clampZoom,
  PDF_ZOOM_FIT,
  PDF_ZOOM_MAX,
  PDF_ZOOM_MIN,
  touchDistance,
  zoomForPinch,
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

describe("pinch zoom", () => {
  it("scales the starting zoom by the pinch distance ratio", () => {
    expect(zoomForPinch(1, 100, 150)).toBe(1.5);
    expect(zoomForPinch(1, 100, 50)).toBe(0.5);
    expect(zoomForPinch(1.5, 200, 100)).toBe(0.75);
  });

  it("snaps to the shared 25% step grid", () => {
    expect(zoomForPinch(1, 100, 110)).toBe(1);
    expect(zoomForPinch(1, 100, 120)).toBe(1.25);
    expect(zoomForPinch(1, 100, 80)).toBe(0.75);
  });

  it("clamps at the same limits as the buttons", () => {
    expect(zoomForPinch(1, 100, 400)).toBe(PDF_ZOOM_MAX);
    expect(zoomForPinch(1, 100, 10)).toBe(PDF_ZOOM_MIN);
  });

  it("keeps the starting zoom for degenerate distances", () => {
    expect(zoomForPinch(1.25, 0, 100)).toBe(1.25);
    expect(zoomForPinch(1.25, 100, 0)).toBe(1.25);
  });

  it("measures the distance between two touches", () => {
    expect(touchDistance({ clientX: 0, clientY: 0 }, { clientX: 3, clientY: 4 })).toBe(5);
    expect(touchDistance({ clientX: 10, clientY: 10 }, { clientX: 10, clientY: 10 })).toBe(0);
  });
});
