import type { EdgeType, Point, RoofDrawing, RoofPlane } from "./roof-geometry";

/**
 * Render-time collinear run merging (Phase 5i, deliverable D).
 *
 * A drawing reaches the renderers as one ring of short segments per
 * facet: the detection service's boundary-graph surgery and the
 * converter's own cleanup break straight features into pieces, and a
 * shared seam is stored once per facet. Rendered as-is, one straight
 * eave/ridge/valley shows up as several strokes with several length
 * labels — the "too many lines" Fredy reported (2026-11-30).
 *
 * This module groups those pieces back into runs — ONE line per
 * feature — for display only. The underlying drawing is never
 * mutated: the pieces, their vertices and their classifications stay
 * exactly as converted, so areas, edge totals and Edit Sketch
 * selection are untouched. A run is only ever a straight,
 * same-class, contiguous chain:
 *
 * - same edge class throughout: a class change on a straight line is
 *   a real feature boundary (measured on the validation houses: a
 *   62 ft straight line that is eave on one half and valley on the
 *   other, a 34 ft eave/valley run on Francisco). Merging across it
 *   would mislabel the takeoff, so it stays two lines.
 * - straight by the same gates the converter's data cleanup uses
 *   (turn <= 2.5 degrees, every joint within 0.04 ft of the run's
 *   chord): a staircase seam (Francisco's 3~4 hip, 17 steps) is not
 *   collinear and is deliberately NOT merged here — it needs the
 *   service-side straightening phase, not a render trick.
 * - contiguous: segment endpoints meet within 0.15 ft (the
 *   converter's snap tolerance).
 *
 * A run's length is the SUM of its pieces' 3D lengths, so the
 * lengths printed on the measurements diagram still add up to the
 * same totals — only the number of labels drops.
 */

export type LineRun = {
  /** Run endpoints in drawing coordinates (plan x/z, elevation y). */
  a: Point;
  b: Point;
  /** The class every piece of the run carries. */
  type: EdgeType;
  /** Sum of the pieces' 3D lengths in feet. */
  lengthFt: number;
  /** How many stored segments this run stands for. */
  segments: number;
  /** Plane ids contributing a piece (shared seams list two). */
  facets: string[];
};

export type LineSegment = {
  a: Point;
  b: Point;
  type: EdgeType;
  lengthFt: number;
  facets: string[];
};

const RUN_MAX_TURN_DEG = 2.5;
const RUN_MAX_CHORD_DEV_FT = 0.04;
const RUN_ENDPOINT_TOL_FT = 0.15;
/** Same endpoint keying as the PDF's label dedup (0.1 ft rounding). */
const keyOf = (p: Point) => `${p.x.toFixed(1)},${p.z.toFixed(1)}`;

const planLength = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.z - a.z);
const length3d = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);

/** Stored segments of one plane's ring, in ring order. */
export function planeSegments(plane: RoofPlane): LineSegment[] {
  const out: LineSegment[] = [];
  plane.points.forEach((p, i) => {
    const b = plane.points[(i + 1) % plane.points.length];
    if (!b) return;
    out.push({
      a: p,
      b,
      type: plane.edges[i] ?? "other",
      lengthFt: length3d(p, b),
      facets: [plane.id],
    });
  });
  return out;
}

/**
 * Collapse shared edges: a seam stored once per facet becomes one
 * segment. On a class disagreement between the two sides, prefer a
 * real class over "other" (the converter's reconciliation already
 * unifies exact endpoint matches; this is display-only).
 */
export function dedupeSegments(segments: LineSegment[]): LineSegment[] {
  const kept = new Map<string, LineSegment>();
  for (const s of segments) {
    const k = [keyOf(s.a), keyOf(s.b)].sort().join("|");
    const prev = kept.get(k);
    if (!prev) {
      kept.set(k, { ...s, facets: [...s.facets] });
      continue;
    }
    for (const f of s.facets) if (!prev.facets.includes(f)) prev.facets.push(f);
    if (prev.type === "other" && s.type !== "other") prev.type = s.type;
  }
  return [...kept.values()];
}

/** Merge segments into maximal straight same-class runs. */
export function mergeLineRuns(segments: LineSegment[]): LineRun[] {
  const deduped = dedupeSegments(segments);
  const used = new Array<boolean>(deduped.length).fill(false);
  const runs: LineRun[] = [];

  const oriented = (s: LineSegment, flip: boolean): LineSegment =>
    flip ? { ...s, a: s.b, b: s.a } : s;

  const joinsRun = (run: LineSegment[], cand: LineSegment, atEnd: boolean): LineSegment | null => {
    if (cand.type !== run[0]!.type) return null;
    const last = atEnd ? run[run.length - 1]! : run[0]!;
    const joint = atEnd ? last.b : last.a;
    // Orient the candidate so it starts at the joint.
    const dStart = planLength(joint, cand.a);
    const dEnd = planLength(joint, cand.b);
    if (Math.min(dStart, dEnd) > RUN_ENDPOINT_TOL_FT) return null;
    const c = oriented(cand, dEnd < dStart);
    const d1x = last.b.x - last.a.x;
    const d1z = last.b.z - last.a.z;
    const d2x = c.b.x - c.a.x;
    const d2z = c.b.z - c.a.z;
    const cross = d1x * d2z - d1z * d2x;
    const dot = d1x * d2x + d1z * d2z;
    if (dot <= 0) return null;
    const angleDeg = (Math.atan2(Math.abs(cross), dot) * 180) / Math.PI;
    if (angleDeg > RUN_MAX_TURN_DEG) return null;
    // The joint must sit on the run's chord, end to end.
    const from = atEnd ? run[0]!.a : c.b;
    const to = atEnd ? c.b : run[run.length - 1]!.b;
    const chord = planLength(from, to);
    if (chord < 1e-9) return null;
    const dev =
      Math.abs((to.x - from.x) * (from.z - joint.z) - (from.x - joint.x) * (to.z - from.z)) / chord;
    if (dev > RUN_MAX_CHORD_DEV_FT) return null;
    return c;
  };

  for (let i = 0; i < deduped.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const run: LineSegment[] = [deduped[i]!];
    for (;;) {
      let next = -1;
      let nextSeg: LineSegment | null = null;
      for (let j = 0; j < deduped.length; j++) {
        if (used[j]) continue;
        const c = joinsRun(run, deduped[j]!, true);
        if (c) {
          next = j;
          nextSeg = c;
          break;
        }
      }
      if (next < 0 || !nextSeg) break;
      used[next] = true;
      run.push(nextSeg);
    }
    for (;;) {
      let next = -1;
      let nextSeg: LineSegment | null = null;
      for (let j = 0; j < deduped.length; j++) {
        if (used[j]) continue;
        const c = joinsRun(run, deduped[j]!, false);
        if (c) {
          next = j;
          nextSeg = c;
          break;
        }
      }
      if (next < 0 || !nextSeg) break;
      used[next] = true;
      run.unshift(nextSeg);
    }
    const facets: string[] = [];
    for (const s of run) for (const f of s.facets) if (!facets.includes(f)) facets.push(f);
    runs.push({
      a: run[0]!.a,
      b: run[run.length - 1]!.b,
      type: run[0]!.type,
      lengthFt: run.reduce((sum, s) => sum + s.lengthFt, 0),
      segments: run.length,
      facets,
    });
  }
  return runs;
}

/** Runs for a whole drawing (cross-facet: a feature split across two
 * facets' rings merges into one line and one label). */
export function drawingLineRuns(drawing: RoofDrawing): LineRun[] {
  return mergeLineRuns(drawing.planes.flatMap((p) => planeSegments(p)));
}

/** Runs for one plane's ring only (within-ring: what the 3D sketch
 * view draws per facet). */
export function planeLineRuns(plane: RoofPlane): LineRun[] {
  return mergeLineRuns(planeSegments(plane));
}
