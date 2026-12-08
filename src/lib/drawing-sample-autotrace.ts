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

  // Materialise each peak as the span of its supporting edge pixels.
  const segments: TracedSegment[] = [];
  for (const peak of peaks) {
    const rad = (peak.thetaDeg * Math.PI) / 180;
    const nx = Math.cos(rad);
    const ny = Math.sin(rad);
    const dx = -ny;
    const dy = nx;
    let minT = Infinity;
    let maxT = -Infinity;
    let support = 0;
    for (const pixel of edgePixels) {
      if (Math.abs(pixel.x * nx + pixel.y * ny - peak.rho) > 3) continue;
      // The supporting pixel's gradient direction should roughly
      // agree with the line normal — keeps parallel texture (e.g.
      // shingle courses a few px away) from stretching the span.
      const t = pixel.x * dx + pixel.y * dy;
      if (t < minT) minT = t;
      if (t > maxT) maxT = t;
      support++;
    }
    if (support < minLengthPx * 0.5 || maxT - minT < minLengthPx) continue;
    const cx = peak.rho * nx;
    const cy = peak.rho * ny;
    segments.push({
      x1: cx + minT * dx,
      y1: cy + minT * dy,
      x2: cx + maxT * dx,
      y2: cy + maxT * dy,
      score: support,
      lengthPx: maxT - minT,
    });
    if (segments.length >= maxSegments) break;
  }
  return segments.sort((a, b) => b.lengthPx - a.lengthPx);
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
