/**
 * Hand-drawn SAMPLE sketches for the sketch editor's "Draw sample"
 * mode: the roofer draws freehand or straight-segment strokes over
 * the aerial for one measurement, each stroke classified with the
 * service edge vocabulary — ridge / hip / valley / eave / rake /
 * step (step is a sample-only class here: measured drawings do not
 * store it per edge, but Fredy's reference sketches draw steps and
 * his samples must be able to).
 *
 * A sample is a SEPARATE artifact (migration 0118,
 * crm_drawing_samples). Strokes live in drawing feet, plan view
 * (x east, z south — the same frame as src/lib/roof-geometry.ts),
 * and saving one NEVER mutates the measured drawing or an owner
 * hand-edited sketch: samples sit beside the sketch, and the
 * editor's Done/save path never sees them.
 */
import { z } from "zod";
import type { RoofDrawing } from "@/lib/roof-geometry";

export const SAMPLE_EDGE_TYPES = ["ridge", "hip", "valley", "eave", "rake", "step"] as const;
export type SampleEdgeType = (typeof SAMPLE_EDGE_TYPES)[number];

/** Stroke colours: the measured drawing's palette for the five
 * stored classes (src/lib/sketch-editor.ts SKETCH_EDGE_STYLES), and
 * blue for Step — the colour Fredy's own reference sketches draw
 * their step transitions in. */
export const SAMPLE_EDGE_STYLES: Record<SampleEdgeType, { label: string; color: string }> = {
  ridge: { label: "Ridge", color: "#9333EA" },
  hip: { label: "Hip", color: "#B45309" },
  valley: { label: "Valley", color: "#EC4899" },
  eave: { label: "Eave", color: "#DC2626" },
  rake: { label: "Rake", color: "#6B7280" },
  step: { label: "Step", color: "#2563EB" },
};

/** Picker order — Fredy's own listing: ridge, hip, valley, eave,
 * rake, step. */
export const SAMPLE_EDGE_PICKER_ORDER: SampleEdgeType[] = [...SAMPLE_EDGE_TYPES];

export type SampleStrokeTool = "freehand" | "segment";

export interface SampleStrokePoint {
  x: number;
  z: number;
}

export interface SampleStroke {
  id: string;
  type: SampleEdgeType;
  tool: SampleStrokeTool;
  points: SampleStrokePoint[];
}

/** One saved sample as the client sees it. */
export interface DrawingSample {
  id: string;
  name: string;
  strokes: SampleStroke[];
  createdAt: string;
}

const COORD_LIMIT = 100_000;

export const sampleStrokePointSchema = z.object({
  x: z.number().finite().min(-COORD_LIMIT).max(COORD_LIMIT),
  z: z.number().finite().min(-COORD_LIMIT).max(COORD_LIMIT),
});

export const sampleStrokeSchema = z.object({
  id: z.string().min(1).max(100),
  type: z.enum(SAMPLE_EDGE_TYPES),
  tool: z.enum(["freehand", "segment"]),
  points: z.array(sampleStrokePointSchema).min(2).max(4000),
});

export const drawingSampleStrokesSchema = z.array(sampleStrokeSchema).max(500);

/** Save payload for one sample (server-function input). */
export const drawingSampleSaveInputSchema = z.object({
  property_id: z.string().uuid(),
  report_order_id: z.string().uuid().nullable().optional(),
  source_drawing_id: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(1).max(120),
  strokes: drawingSampleStrokesSchema.min(1),
});
export type DrawingSampleSaveInput = z.infer<typeof drawingSampleSaveInputSchema>;

/**
 * Tolerant read-back of a stored strokes payload (the round-trip
 * partner of drawingSampleStrokesSchema): a row written by any
 * client version parses stroke-by-stroke, dropping anything that no
 * longer validates instead of failing the whole sample — the same
 * posture as restoreRoofDrawingMedia.
 */
export function parseDrawingSampleStrokes(value: unknown): SampleStroke[] {
  if (!Array.isArray(value)) return [];
  const strokes: SampleStroke[] = [];
  for (const item of value) {
    const parsed = sampleStrokeSchema.safeParse(item);
    if (parsed.success) strokes.push(parsed.data);
  }
  return strokes;
}

/** Plan-view length of one stroke in feet (sum of segment lengths). */
export function strokeLengthFt(stroke: SampleStroke): number {
  let total = 0;
  for (let i = 1; i < stroke.points.length; i++) {
    const a = stroke.points[i - 1]!;
    const b = stroke.points[i]!;
    total += Math.hypot(b.x - a.x, b.z - a.z);
  }
  return total;
}

export function sampleTotalLengthFt(strokes: SampleStroke[]): number {
  return strokes.reduce((sum, stroke) => sum + strokeLengthFt(stroke), 0);
}

/**
 * Group move for a sample: translate EVERY stroke by the same plan
 * delta, as one rigid unit (Fredy, 2026-12-08 — the Draw sample
 * counterpart of sliding a whole misaligned drawing onto the
 * house). Lengths and angles are unchanged by construction; the
 * strokes stay a sample and never touch the measured drawing.
 */
export function translateSampleStrokes(
  strokes: SampleStroke[],
  dx: number,
  dz: number,
): SampleStroke[] {
  if (dx === 0 && dz === 0) return strokes;
  return strokes.map((stroke) => ({
    ...stroke,
    points: stroke.points.map((point) => ({ x: point.x + dx, z: point.z + dz })),
  }));
}

/** Plan bounds covering every stroke point, or null when empty. */
export function sampleBounds(
  strokes: SampleStroke[],
): { minX: number; maxX: number; minZ: number; maxZ: number } | null {
  let bounds: { minX: number; maxX: number; minZ: number; maxZ: number } | null = null;
  for (const stroke of strokes) {
    for (const point of stroke.points) {
      if (!bounds) {
        bounds = { minX: point.x, maxX: point.x, minZ: point.z, maxZ: point.z };
      } else {
        bounds.minX = Math.min(bounds.minX, point.x);
        bounds.maxX = Math.max(bounds.maxX, point.x);
        bounds.minZ = Math.min(bounds.minZ, point.z);
        bounds.maxZ = Math.max(bounds.maxZ, point.z);
      }
    }
  }
  return bounds;
}

/**
 * Thin a freehand capture: keep the first point, then a point only
 * when it moved at least `minDistanceFt` from the last kept point,
 * and always keep the final point — so a finger stroke stores as a
 * smooth polyline, not thousands of jitter samples.
 */
export function simplifyFreehandPoints(
  points: SampleStrokePoint[],
  minDistanceFt: number,
): SampleStrokePoint[] {
  if (points.length <= 2 || minDistanceFt <= 0) return [...points];
  const kept: SampleStrokePoint[] = [points[0]!];
  for (let i = 1; i < points.length - 1; i++) {
    const last = kept[kept.length - 1]!;
    const point = points[i]!;
    if (Math.hypot(point.x - last.x, point.z - last.z) >= minDistanceFt) kept.push(point);
  }
  kept.push(points[points.length - 1]!);
  return kept;
}

/** Default sample name: "Sample — Dec 8, 2026, 7:45 AM". */
export function defaultSampleName(date: Date): string {
  const formatted = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
  return `Sample — ${formatted}`;
}

/**
 * The measured drawing's outer boundary as plan polylines: edges
 * used by exactly one facet (shared edges are used twice). Used by
 * Auto trace as its outline fallback when the image analysis finds
 * no confident boundary of its own, and unit-tested against the
 * two-gable fixture. Segments that cannot be chained (a vertex key
 * mismatch) come back as their own two-point polylines — still
 * perfectly drawable strokes.
 */
export function outerBoundaryPolylines(drawing: RoofDrawing): SampleStrokePoint[][] {
  const keyOf = (x: number, z: number) => `${Math.round(x * 1000)},${Math.round(z * 1000)}`;
  type Segment = { a: SampleStrokePoint; b: SampleStrokePoint };
  const usage = new Map<string, number>();
  const segments: Segment[] = [];
  for (const plane of drawing.planes) {
    for (let i = 0; i < plane.points.length; i++) {
      const p = plane.points[i]!;
      const q = plane.points[(i + 1) % plane.points.length]!;
      const a = { x: p.x, z: p.z };
      const b = { x: q.x, z: q.z };
      const key = [keyOf(a.x, a.z), keyOf(b.x, b.z)].sort().join("|");
      usage.set(key, (usage.get(key) ?? 0) + 1);
      segments.push({ a, b });
    }
  }
  const boundary = segments.filter((segment) => {
    const key = [keyOf(segment.a.x, segment.a.z), keyOf(segment.b.x, segment.b.z)].sort().join("|");
    return usage.get(key) === 1;
  });
  // Chain boundary segments into polylines by shared endpoints.
  const byEndpoint = new Map<string, Segment[]>();
  for (const segment of boundary) {
    for (const point of [segment.a, segment.b]) {
      const key = keyOf(point.x, point.z);
      const list = byEndpoint.get(key) ?? [];
      list.push(segment);
      byEndpoint.set(key, list);
    }
  }
  const used = new Set<Segment>();
  const polylines: SampleStrokePoint[][] = [];
  for (const start of boundary) {
    if (used.has(start)) continue;
    used.add(start);
    const line: SampleStrokePoint[] = [start.a, start.b];
    // Grow from the tail, then from the head, until neither end
    // has an unused neighbour segment.
    for (const fromTail of [true, false]) {
      for (;;) {
        const end = fromTail ? line[line.length - 1]! : line[0]!;
        const neighbours = byEndpoint.get(keyOf(end.x, end.z)) ?? [];
        const next = neighbours.find((segment) => !used.has(segment));
        if (!next) break;
        used.add(next);
        const other = keyOf(next.a.x, next.a.z) === keyOf(end.x, end.z) ? next.b : next.a;
        if (fromTail) line.push(other);
        else line.unshift(other);
      }
    }
    polylines.push(line);
  }
  return polylines;
}
