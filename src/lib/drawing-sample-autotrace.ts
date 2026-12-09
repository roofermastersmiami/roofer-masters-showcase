/**
 * Auto trace for the sketch editor's Draw-sample mode: propose
 * straight line segments from the aerial image itself — a Sobel
 * edge map plus a Hough transform over the strongest straight
 * edges, the classic recipe for picking rooflines out of an
 * orthophoto. Everything here is pure and unit-tested on synthetic
 * imagery; the editor feeds it the current satellite viewport,
 * converts the returned pixel segments into drawing feet, and
 * lands them as ordinary sample strokes.
 *
 * Detection alone reads the WHOLE viewport, so its output is
 * always passed through anchorTraceToHouse (below) before a
 * single stroke lands: the trace identifies the one house the
 * job is about — from the job's own measurement footprint, or
 * from the geocoded address point when no measurement exists —
 * and proposes only that house's outline, its corners, and the
 * seams inside it. Lines belonging to neighbouring houses,
 * driveways, trees or shadows never reach the canvas.
 *
 * Auto trace PROPOSES, the roofer disposes: traced segments are
 * never trusted as-is (the UI labels them "check and adjust"), and
 * every one can be reclassed, undone, or deleted like any stroke.
 */
import type { SampleStrokePoint } from "./drawing-samples";

/** Minimal ImageData shape (structural — a canvas ImageData fits). */
export interface RgbImageData {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface TracedSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Supporting edge-pixel count (Hough votes). */
  score: number;
  /** Segment length in pixels. */
  lengthPx: number;
}

/** ITU-R 601 luma, one value per pixel. */
export function grayscaleValues(image: RgbImageData): Float32Array {
  const { data, width, height } = image;
  const gray = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const offset = i * 4;
    gray[i] = 0.299 * data[offset]! + 0.587 * data[offset + 1]! + 0.114 * data[offset + 2]!;
  }
  return gray;
}

/** Sobel gradient magnitude per pixel (borders read as 0). */
export function sobelEdgeMagnitude(
  gray: Float32Array,
  width: number,
  height: number,
): Float32Array {
  const magnitude = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const gx =
        -gray[i - width - 1]! -
        2 * gray[i - 1]! -
        gray[i + width - 1]! +
        gray[i - width + 1]! +
        2 * gray[i + 1]! +
        gray[i + width + 1]!;
      const gy =
        -gray[i - width - 1]! -
        2 * gray[i - width]! -
        gray[i - width + 1]! +
        gray[i + width - 1]! +
        2 * gray[i + width]! +
        gray[i + width + 1]!;
      magnitude[i] = Math.hypot(gx, gy);
    }
  }
  return magnitude;
}

export interface TraceOptions {
  /** Edge threshold as a fraction of the strongest edge (0–1). */
  edgeFraction?: number;
  /** Shortest segment worth proposing, in pixels. */
  minLengthPx?: number;
  /** Cap on returned segments. */
  maxSegments?: number;
}

interface HoughPeak {
  thetaDeg: number;
  rho: number;
  votes: number;
}

/**
 * Detect the strongest straight segments in an aerial image.
 * Returns segments in image pixel coordinates, longest first.
 */
export function detectTraceSegments(
  image: RgbImageData,
  options: TraceOptions = {},
): TracedSegment[] {
  const { width, height } = image;
  if (width < 8 || height < 8) return [];
  const edgeFraction = options.edgeFraction ?? 0.35;
  const minLengthPx = options.minLengthPx ?? 40;
  const maxSegments = options.maxSegments ?? 24;

  const magnitude = sobelEdgeMagnitude(grayscaleValues(image), width, height);
  let maxMagnitude = 0;
  for (const value of magnitude) if (value > maxMagnitude) maxMagnitude = value;
  if (maxMagnitude <= 0) return [];
  const threshold = maxMagnitude * edgeFraction;

  // Collect edge pixels (stride-sampled when the map is huge, so a
  // full-viewport capture stays fast enough to run on a phone).
  const edgePixels: Array<{ x: number; y: number }> = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (magnitude[y * width + x]! >= threshold) edgePixels.push({ x, y });
    }
  }
  if (edgePixels.length < minLengthPx) return [];
  const stride = Math.max(1, Math.ceil(edgePixels.length / 60_000));
  const sampled = edgePixels.filter((_, index) => index % stride === 0);

  // Hough accumulation: theta 0..179 in 1° steps, rho in 2px bins.
  const rhoBin = 2;
  const diag = Math.ceil(Math.hypot(width, height));
  const rhoCount = Math.ceil((2 * diag) / rhoBin) + 1;
  const accumulator = new Float32Array(180 * rhoCount);
  const cos = new Float64Array(180);
  const sin = new Float64Array(180);
  for (let t = 0; t < 180; t++) {
    const rad = (t * Math.PI) / 180;
    cos[t] = Math.cos(rad);
    sin[t] = Math.sin(rad);
  }
  for (const pixel of sampled) {
    for (let t = 0; t < 180; t++) {
      const rho = pixel.x * cos[t]! + pixel.y * sin[t]!;
      const bin = Math.round((rho + diag) / rhoBin);
      accumulator[t * rhoCount + bin]! += 1;
    }
  }

  // Peak picking with non-maximum suppression in (theta, rho).
  const cells: HoughPeak[] = [];
  for (let t = 0; t < 180; t++) {
    for (let b = 0; b < rhoCount; b++) {
      const votes = accumulator[t * rhoCount + b]!;
      if (votes >= minLengthPx * 0.55) {
        cells.push({ thetaDeg: t, rho: b * rhoBin - diag, votes });
      }
    }
  }
  cells.sort((a, b) => b.votes - a.votes);
  const peaks: HoughPeak[] = [];
  for (const cell of cells) {
    const suppressed = peaks.some((peak) => {
      const thetaGap = Math.min(
        Math.abs(peak.thetaDeg - cell.thetaDeg),
        180 - Math.abs(peak.thetaDeg - cell.thetaDeg),
      );
      return thetaGap <= 6 && Math.abs(peak.rho - cell.rho) <= 12;
    });
    if (!suppressed) {
      peaks.push(cell);
      if (peaks.length >= maxSegments * 2) break;
    }
  }

  // Materialise each peak as the span of its supporting edge
  // pixels — split into runs at real gaps first. A roofline that
  // happens to be collinear with a fence or driveway edge further
  // down the same line must not stretch into one long segment
  // reaching across the street: each unbroken run of supporting
  // pixels is its own candidate, and the longest run wins.
  const segments: TracedSegment[] = [];
  for (const peak of peaks) {
    const rad = (peak.thetaDeg * Math.PI) / 180;
    const nx = Math.cos(rad);
    const ny = Math.sin(rad);
    const dx = -ny;
    const dy = nx;
    const ts: number[] = [];
    for (const pixel of edgePixels) {
      if (Math.abs(pixel.x * nx + pixel.y * ny - peak.rho) > 3) continue;
      ts.push(pixel.x * dx + pixel.y * dy);
    }
    if (ts.length < minLengthPx * 0.5) continue;
    ts.sort((a, b) => a - b);
    const gapPx = 12;
    let runStart = 0;
    let best: { minT: number; maxT: number; support: number } | null = null;
    for (let i = 1; i <= ts.length; i++) {
      if (i === ts.length || ts[i]! - ts[i - 1]! > gapPx) {
        const minT = ts[runStart]!;
        const maxT = ts[i - 1]!;
        const support = i - runStart;
        if (!best || maxT - minT > best.maxT - best.minT) best = { minT, maxT, support };
        runStart = i;
      }
    }
    if (!best || best.support < minLengthPx * 0.5 || best.maxT - best.minT < minLengthPx) continue;
    const cx = peak.rho * nx;
    const cy = peak.rho * ny;
    segments.push({
      x1: cx + best.minT * dx,
      y1: cy + best.minT * dy,
      x2: cx + best.maxT * dx,
      y2: cy + best.maxT * dy,
      score: best.support,
      lengthPx: best.maxT - best.minT,
    });
    if (segments.length >= maxSegments) break;
  }
  return segments.sort((a, b) => b.lengthPx - a.lengthPx);
}

/* ------------------------------------------------------------------ */
/* House anchoring (Fredy, 2026-12-08): raw detection reads the      */
/* whole viewport, so unfiltered it "draws lines everywhere" — the   */
/* neighbour's roof, the driveway, the pool deck all propose         */
/* strokes. Auto trace must work on THE house the job is about: the  */
/* caller supplies that house's footprint in image pixels (from the  */
/* job's own measurement) or, when no measurement exists yet, the    */
/* geocoded address point, and every proposed line is anchored to    */
/* that one house — its outline, its corners, and the seams inside   */
/* it. Segments that belong to anything else in the frame are        */
/* dropped, never drawn.                                             */
/* ------------------------------------------------------------------ */

/** A point in image pixel coordinates. */
export interface PxPoint {
  x: number;
  y: number;
}

function segmentEndpoints(segment: TracedSegment): [PxPoint, PxPoint] {
  return [
    { x: segment.x1, y: segment.y1 },
    { x: segment.x2, y: segment.y2 },
  ];
}

function segmentMidpoint(segment: TracedSegment): PxPoint {
  return { x: (segment.x1 + segment.x2) / 2, y: (segment.y1 + segment.y2) / 2 };
}

/** Distance from a point to one segment (px). */
export function distanceToSegmentPx(point: PxPoint, a: PxPoint, b: PxPoint): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const lengthSq = vx * vx + vy * vy;
  const t =
    lengthSq === 0
      ? 0
      : Math.min(1, Math.max(0, ((point.x - a.x) * vx + (point.y - a.y) * vy) / lengthSq));
  return Math.hypot(point.x - (a.x + t * vx), point.y - (a.y + t * vy));
}

/** Ray-casting point-in-polygon; the ring is treated as closed. */
export function pointInPolygonPx(point: PxPoint, polygon: PxPoint[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

/** Distance from a point to the polygon's boundary (0 when the
 * point sits exactly on an edge). */
export function distanceToPolygonBoundaryPx(point: PxPoint, polygon: PxPoint[]): number {
  let best = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    const distance = distanceToSegmentPx(point, a, b);
    if (distance < best) best = distance;
  }
  return best;
}

/** True when the point is inside the polygon or within `marginPx`
 * of its boundary — the working definition of "on this house". */
export function pointOnHousePx(point: PxPoint, polygon: PxPoint[], marginPx: number): boolean {
  return (
    pointInPolygonPx(point, polygon) || distanceToPolygonBoundaryPx(point, polygon) <= marginPx
  );
}

/** Andrew's monotone chain convex hull, counter-clockwise, with no
 * repeated closing point. Collinear points on hull edges are kept
 * out (only true corners survive). */
export function convexHullPx(points: PxPoint[]): PxPoint[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const unique: PxPoint[] = [];
  for (const point of sorted) {
    const last = unique[unique.length - 1];
    if (!last || last.x !== point.x || last.y !== point.y) unique.push(point);
  }
  if (unique.length < 3) return unique;
  const cross = (o: PxPoint, a: PxPoint, b: PxPoint) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: PxPoint[] = [];
  for (const point of unique) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2]!, lower[lower.length - 1]!, point) <= 0
    ) {
      lower.pop();
    }
    lower.push(point);
  }
  const upper: PxPoint[] = [];
  for (let i = unique.length - 1; i >= 0; i--) {
    const point = unique[i]!;
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2]!, upper[upper.length - 1]!, point) <= 0
    ) {
      upper.pop();
    }
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/** Intersection of two segments' infinite lines, or null when they
 * are (near-)parallel. */
function lineIntersectionPx(a: TracedSegment, b: TracedSegment): PxPoint | null {
  const d1x = a.x2 - a.x1;
  const d1y = a.y2 - a.y1;
  const d2x = b.x2 - b.x1;
  const d2y = b.y2 - b.y1;
  const denominator = d1x * d2y - d1y * d2x;
  if (Math.abs(denominator) < 1e-9) return null;
  const t = ((b.x1 - a.x1) * d2y - (b.y1 - a.y1) * d2x) / denominator;
  return { x: a.x1 + t * d1x, y: a.y1 + t * d1y };
}

export interface HouseAnchor {
  /** The job house's footprint rings in image px (from the job's
   * own measurement), largest first. When present this is the
   * anchor: nothing outside these rings is proposed. */
  footprintsPx?: PxPoint[][];
  /** The geocoded address point in image px — the anchor when no
   * measurement footprint exists. */
  addressPx?: PxPoint | null;
  /** How far around the address point to look for the house when
   * there is no footprint (px). */
  radiusPx?: number;
  /** Tolerance (px) for "on the house": segments this close to the
   * footprint still count as the house's own lines. */
  marginPx?: number;
  /** Tolerance (px) for snapping a corner onto detected geometry. */
  cornerSnapPx?: number;
}

export interface AnchoredTrace {
  /** Segments lying on the house's boundary. */
  outline: TracedSegment[];
  /** Segments inside the house (its seams). */
  interior: TracedSegment[];
  /** The house's corners, in ring order — from the footprint when
   * one exists (each vertex refined onto detected geometry when a
   * candidate is near), otherwise the hull of the kept segments
   * around the address point. */
  corners: PxPoint[];
  /** The ring the corners belong to (the footprint used, or the
   * derived hull), for callers that draw corner-to-corner. */
  ring: PxPoint[];
}

/**
 * Refine one footprint vertex onto the detected geometry near it:
 * the nearest boundary-segment endpoint or pair-intersection
 * within `snapPx` wins; with no candidate the surveyed vertex
 * stands — the measurement's corner is never dragged onto a
 * neighbour's line.
 */
function refineCorner(vertex: PxPoint, boundary: TracedSegment[], snapPx: number): PxPoint {
  let best: PxPoint | null = null;
  let bestDistance = snapPx;
  const consider = (candidate: PxPoint | null) => {
    if (!candidate) return;
    const distance = Math.hypot(candidate.x - vertex.x, candidate.y - vertex.y);
    if (distance <= bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  };
  for (const segment of boundary) {
    for (const endpoint of segmentEndpoints(segment)) consider(endpoint);
  }
  for (let i = 0; i < boundary.length; i++) {
    for (let j = i + 1; j < boundary.length; j++) {
      consider(lineIntersectionPx(boundary[i]!, boundary[j]!));
    }
  }
  return best ?? vertex;
}

/**
 * Anchor raw detected segments to the one house the job is about.
 * Pure and deterministic — the editor feeds it the viewport
 * detection plus the job's footprint / address point, and draws
 * ONLY what comes back.
 */
export function anchorTraceToHouse(segments: TracedSegment[], anchor: HouseAnchor): AnchoredTrace {
  const marginPx = anchor.marginPx ?? 10;
  const cornerSnapPx = anchor.cornerSnapPx ?? 18;
  const footprints = (anchor.footprintsPx ?? []).filter((ring) => ring.length >= 3);

  if (footprints.length) {
    const onHouse = (point: PxPoint) =>
      footprints.some((ring) => pointOnHousePx(point, ring, marginPx));
    const onBoundary = (segment: TracedSegment) => {
      const [a, b] = segmentEndpoints(segment);
      return footprints.some(
        (ring) =>
          distanceToPolygonBoundaryPx(a, ring) <= marginPx &&
          distanceToPolygonBoundaryPx(b, ring) <= marginPx &&
          distanceToPolygonBoundaryPx(segmentMidpoint(segment), ring) <= marginPx,
      );
    };
    const outline: TracedSegment[] = [];
    const interior: TracedSegment[] = [];
    for (const segment of segments) {
      const [a, b] = segmentEndpoints(segment);
      if (onBoundary(segment)) outline.push(segment);
      else if (onHouse(a) && onHouse(b)) interior.push(segment);
      // Anything else belongs to another house, the driveway, the
      // trees — it is dropped, not drawn.
    }
    // Corners come from the LARGEST footprint (the main house):
    // its vertices, refined onto detected boundary geometry.
    const ring = footprints.reduce((largest, candidate) =>
      polygonAreaPx(candidate) > polygonAreaPx(largest) ? candidate : largest,
    );
    const corners = ring.map((vertex) => refineCorner(vertex, outline, cornerSnapPx));
    return { outline, interior, corners, ring: corners };
  }

  if (anchor.addressPx) {
    const center = anchor.addressPx;
    const radiusPx = anchor.radiusPx ?? 250;
    const kept = segments.filter(
      (segment) =>
        Math.hypot(segmentMidpoint(segment).x - center.x, segmentMidpoint(segment).y - center.y) <=
        radiusPx,
    );
    if (!kept.length) return { outline: [], interior: [], corners: [], ring: [] };
    const endpoints = kept.flatMap((segment) => segmentEndpoints(segment));
    const hull = convexHullPx([...endpoints, center]);
    if (hull.length < 3) return { outline: [], interior: kept, corners: [], ring: [] };
    const outline: TracedSegment[] = [];
    const interior: TracedSegment[] = [];
    for (const segment of kept) {
      const [a, b] = segmentEndpoints(segment);
      // A seam that merely ENDS on the boundary (a ridge meeting
      // the eave) is interior: the outline test also requires the
      // segment's midpoint to hug the boundary, like the
      // footprint path above.
      if (
        distanceToPolygonBoundaryPx(a, hull) <= marginPx &&
        distanceToPolygonBoundaryPx(b, hull) <= marginPx &&
        distanceToPolygonBoundaryPx(segmentMidpoint(segment), hull) <= marginPx
      ) {
        outline.push(segment);
      } else {
        interior.push(segment);
      }
    }
    // Corners: each hull vertex snapped to the nearest kept
    // segment endpoint — a corner is where the house's own lines
    // end, not an abstract hull point floating off the roof.
    const snapped = hull.map((vertex) => {
      let best = vertex;
      let bestDistance = cornerSnapPx;
      for (const endpoint of endpoints) {
        const distance = Math.hypot(endpoint.x - vertex.x, endpoint.y - vertex.y);
        if (distance <= bestDistance) {
          best = endpoint;
          bestDistance = distance;
        }
      }
      return best;
    });
    // Noisy endpoints put several near-identical vertices around
    // one true corner; collapse each cluster to a single corner
    // so the drawn outline turns once per corner, not four times.
    const corners: PxPoint[] = [];
    for (const corner of snapped) {
      const last = corners[corners.length - 1];
      if (last && Math.hypot(corner.x - last.x, corner.y - last.y) <= cornerSnapPx) continue;
      corners.push(corner);
    }
    if (corners.length > 1) {
      const first = corners[0]!;
      const last = corners[corners.length - 1]!;
      if (Math.hypot(first.x - last.x, first.y - last.y) <= cornerSnapPx) corners.pop();
    }
    // A seam endpoint sitting on the hull edge (a ridge meeting
    // the eave) becomes a phantom corner a pixel or two off the
    // straight wall line. Drop any corner that barely deviates
    // from the line between its neighbours — true corners deviate
    // by the width of the house, phantom ones by a few pixels.
    for (let guard = 0; guard < corners.length && corners.length > 3; guard++) {
      const index = corners.findIndex((corner, i) => {
        const prev = corners[(i - 1 + corners.length) % corners.length]!;
        const next = corners[(i + 1) % corners.length]!;
        return distanceToSegmentPx(corner, prev, next) <= cornerSnapPx * 0.75;
      });
      if (index === -1) break;
      corners.splice(index, 1);
    }
    return { outline, interior, corners, ring: corners };
  }

  return { outline: [], interior: [], corners: [], ring: [] };
}

/** Signed ring area (px²) — used to pick the main house's ring. */
export function polygonAreaPx(ring: PxPoint[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

/** Shortest distance from a plan point to any of the polylines. */
export function distanceToPolylines(
  point: SampleStrokePoint,
  polylines: SampleStrokePoint[][],
): number {
  let best = Infinity;
  for (const line of polylines) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!;
      const b = line[i]!;
      const vx = b.x - a.x;
      const vz = b.z - a.z;
      const lengthSq = vx * vx + vz * vz;
      const t =
        lengthSq === 0
          ? 0
          : Math.min(1, Math.max(0, ((point.x - a.x) * vx + (point.z - a.z) * vz) / lengthSq));
      const distance = Math.hypot(point.x - (a.x + t * vx), point.z - (a.z + t * vz));
      if (distance < best) best = distance;
    }
  }
  return best;
}
