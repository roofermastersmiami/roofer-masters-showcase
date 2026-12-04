/**
 * House-photo zoom math, shared by the aerial photo view's toolbar
 * buttons, its pinned on-photo controls and its two-finger pinch.
 * One place owns the limits so every driver agrees: scale runs from
 * 1 (fitted) to 5, and the buttons step by ×1.3.
 */
export const MIN_PHOTO_SCALE = 1;
export const MAX_PHOTO_SCALE = 5;
export const PHOTO_ZOOM_STEP = 1.3;

/** How far the photo may be dragged from centre, per unit of scale. */
export const PHOTO_PAN_LIMIT_PER_SCALE = 240;

export function clampPhotoScale(scale: number): number {
  if (!Number.isFinite(scale)) return MIN_PHOTO_SCALE;
  return Math.min(MAX_PHOTO_SCALE, Math.max(MIN_PHOTO_SCALE, scale));
}

/** One button step in or out — the toolbar's original behaviour. */
export function stepPhotoScale(scale: number, direction: "in" | "out"): number {
  return clampPhotoScale(direction === "in" ? scale * PHOTO_ZOOM_STEP : scale / PHOTO_ZOOM_STEP);
}

/**
 * Scale for a two-finger pinch: the gesture's distance ratio applied
 * to the scale the pinch started at. Continuous (unlike the PDF
 * viewer's stepped zoom in pdf-zoom.ts) because the photo is a plain
 * transformed image — no re-render cost per value. Degenerate
 * distances (a finger barely down) keep the starting scale.
 */
export function pinchPhotoScale(
  startScale: number,
  startDistance: number,
  distance: number,
): number {
  if (!(startDistance > 0) || !(distance > 0)) return clampPhotoScale(startScale);
  return clampPhotoScale(startScale * (distance / startDistance));
}

/** Distance between two pointer points in the {x, y} frame the
 * pointer handlers track. (pdf-zoom's touchDistance serves Touch
 * objects with clientX/clientY instead.) */
export function pointDistance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** The pan clamp the drag handler has always applied. */
export function clampPhotoOffset(
  offset: { x: number; y: number },
  scale: number,
): { x: number; y: number } {
  const limit = PHOTO_PAN_LIMIT_PER_SCALE * scale;
  return {
    x: Math.max(-limit, Math.min(limit, offset.x)),
    y: Math.max(-limit, Math.min(limit, offset.y)),
  };
}

/**
 * Offset for a pinch frame. The photo renders as
 * `translate(offset) scale(scale)` with the transform origin at the
 * photo's centre, so a photo point q lands at
 * origin + scale * (q - origin) + offset. Solving for the offset
 * that puts the point that sat under the pinch's starting midpoint
 * under the current midpoint at the new scale:
 *
 *   offset = (midpoint - origin) - ratio * ((startMidpoint - origin) - startOffset)
 *
 * with ratio = nextScale / startScale. All points are in the photo
 * container's pixel frame. At scale 1 the photo is fitted and
 * centred, so the offset is always zero there — the same invariant
 * the button zoom and Fit keep.
 */
export function pinchPhotoOffset(args: {
  startOffset: { x: number; y: number };
  startScale: number;
  nextScale: number;
  startMidpoint: { x: number; y: number };
  midpoint: { x: number; y: number };
  origin: { x: number; y: number };
}): { x: number; y: number } {
  const { startOffset, startScale, nextScale, startMidpoint, midpoint, origin } = args;
  if (!(startScale > 0) || nextScale <= MIN_PHOTO_SCALE) return { x: 0, y: 0 };
  const ratio = nextScale / startScale;
  return clampPhotoOffset(
    {
      x: midpoint.x - origin.x - ratio * (startMidpoint.x - origin.x - startOffset.x),
      y: midpoint.y - origin.y - ratio * (startMidpoint.y - origin.y - startOffset.y),
    },
    nextScale,
  );
}
