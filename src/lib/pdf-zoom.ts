/**
 * PDF viewer zoom steps, shared by the studio viewer (and usable by any
 * other in-app PDF viewer). One place owns the limits so the buttons,
 * Ctrl + scroll, and the Fit-width reset can never disagree: 50%–200%
 * in 25% steps, 100% = fit width.
 */
export const PDF_ZOOM_MIN = 0.5;
export const PDF_ZOOM_MAX = 2;
export const PDF_ZOOM_STEP = 0.25;
/** 100% — the page fills the viewer width. */
export const PDF_ZOOM_FIT = 1;

export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return PDF_ZOOM_FIT;
  return Math.min(PDF_ZOOM_MAX, Math.max(PDF_ZOOM_MIN, Math.round(value * 100) / 100));
}

export function zoomIn(value: number): number {
  return clampZoom(value + PDF_ZOOM_STEP);
}

export function zoomOut(value: number): number {
  return clampZoom(value - PDF_ZOOM_STEP);
}
