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

/** A ground point's position inside the square photo window, as
 * fractions of the window's side (0..1 across, origin top-left,
 * y growing south). Uses the same flat-earth constants as the
 * imagery export itself (report-aerial.server exportBbox), so a
 * point lands where the fetch centred it. */
export function photoFractionForLatLon(
  center: { latitude: number; longitude: number },
  halfExtentMeters: number,
  point: { latitude: number; longitude: number },
): { x: number; y: number } {
  const eastMeters =
    (point.longitude - center.longitude) * 111320 * Math.cos((center.latitude * Math.PI) / 180);
  const northMeters = (point.latitude - center.latitude) * 110540;
  return {
    x: 0.5 + eastMeters / (2 * halfExtentMeters),
    y: 0.5 - northMeters / (2 * halfExtentMeters),
  };
}

/** A rectangle inside the photo window, in the same fractions:
 * centre point plus width/height as fractions of the window side. */
export type PhotoFractionRect = {
  centerX: number;
  centerY: number;
  width: number;
  height: number;
};

/** How much of the frame the house should fill on open: Fredy
 * zooms the locate map until only the house is on screen, so the
 * workspace photo opens framed the same way — the house large in
 * the frame with a small margin of context, not the whole
 * cover-sized window. */
export const PHOTO_HOUSE_FILL = 0.85;

/**
 * The photo's home framing: the scale/offset the view opens with
 * (and Fit returns to) so the house fills the frame, centred on
 * the house. The photo content is a square of side
 * min(containerWidth, containerHeight) centred in the pane
 * (object-contain), so a fraction-space point sits that fraction
 * across the content square. Without a house rectangle or a
 * measured container the framing is the fitted whole photo —
 * exactly the view's original behaviour.
 */
export function initialPhotoFraming(args: {
  containerWidth: number;
  containerHeight: number;
  house: PhotoFractionRect | null;
}): { scale: number; offset: { x: number; y: number } } {
  const fitted = { scale: MIN_PHOTO_SCALE, offset: { x: 0, y: 0 } };
  const { containerWidth, containerHeight, house } = args;
  if (!house || !(containerWidth > 0) || !(containerHeight > 0)) return fitted;
  const content = Math.min(containerWidth, containerHeight);
  const houseWidthPx = house.width * content;
  const houseHeightPx = house.height * content;
  if (!(houseWidthPx > 0) || !(houseHeightPx > 0)) return fitted;
  const scale = clampPhotoScale(
    Math.min(
      (containerWidth * PHOTO_HOUSE_FILL) / houseWidthPx,
      (containerHeight * PHOTO_HOUSE_FILL) / houseHeightPx,
    ),
  );
  if (scale <= MIN_PHOTO_SCALE) return fitted;
  // The house centre's layout position relative to the pane centre
  // is (fraction - 0.5) * content on each axis; the offset that
  // centres it under the transform is -scale * that distance. The
  // +0 keeps a centred axis at +0 rather than the -0 the negation
  // produces.
  const offset = clampPhotoOffset(
    {
      x: -scale * (house.centerX - 0.5) * content + 0,
      y: -scale * (house.centerY - 0.5) * content + 0,
    },
    scale,
  );
  return { scale, offset };
}

/**
 * Where a photo point (in window fractions) lands on screen under
 * the view's transform — the pin marker's placement. The layout
 * position is inside the centred object-contain content square;
 * the transform then scales about the pane centre and translates
 * by the pan offset (the same formula pinchPhotoOffset inverts).
 */
export function photoPointScreenPosition(args: {
  containerWidth: number;
  containerHeight: number;
  scale: number;
  offset: { x: number; y: number };
  fraction: { x: number; y: number };
}): { x: number; y: number } {
  const { containerWidth, containerHeight, scale, offset, fraction } = args;
  const content = Math.min(containerWidth, containerHeight);
  const layoutX = (containerWidth - content) / 2 + fraction.x * content;
  const layoutY = (containerHeight - content) / 2 + fraction.y * content;
  return {
    x: containerWidth / 2 + scale * (layoutX - containerWidth / 2) + offset.x,
    y: containerHeight / 2 + scale * (layoutY - containerHeight / 2) + offset.y,
  };
}
