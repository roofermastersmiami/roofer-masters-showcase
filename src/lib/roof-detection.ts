import { z } from "zod";
import polygonClipping from "polygon-clipping";
import {
  measureDrawing,
  planeInfo,
  type EdgeType,
  type RoofDrawing,
  type RoofPlane,
} from "@/lib/roof-geometry";
import { MEASUREMENT_PIPELINE_VERSION } from "@/lib/report-refresh";

const facetSchema = z.object({
  id: z.string().min(1),
  point_count: z.number().int().positive(),
  pitch_degrees: z.number().finite().min(0).max(90),
  fit_rmse_m: z.number().finite().nonnegative().optional(),
  pitch_rise_per_12: z.number().finite().min(0).max(1000),
  azimuth_degrees: z.number().finite().min(0).lt(360),
  area_sqft: z.number().finite().positive(),
  squares: z.number().finite().positive(),
  boundary_latlon: z
    .array(
      z.tuple([
        z.number().finite().min(-90).max(90),
        z.number().finite().min(-180).max(180),
        z.number().finite(),
      ]),
    )
    .min(4)
    .max(200),
  plane_model: z
    .object({
      z_equals_ax_plus_by_plus_c: z.tuple([
        z.number().finite(),
        z.number().finite(),
        z.number().finite(),
      ]),
    })
    .optional(),
  // Phase 5d: a curved facet's descriptor. For a cone the service
  // ships the fitted centre, the cone's constant slope, the support
  // radius (radius_m — the claim disc, metres past the rim) and,
  // when its rim redraw ran, rim_radius_m: the radius of the circle
  // the turret's edge actually sits on. The facet's boundary ring is
  // the cone's tiling REGION, not that circle — it can carry claim
  // fragments metres outside the rim and chords dipping toward the
  // centre — so the converter redraws a cone facet's drawing
  // polygon from this descriptor (see the consolidation step).
  curved: z
    .object({
      kind: z.string().min(1),
      centre_lat: z.number().finite().min(-90).max(90).optional(),
      centre_lon: z.number().finite().min(-180).max(180).optional(),
      slope: z.number().finite().nonnegative().optional(),
      radius_m: z.number().finite().positive().optional(),
      rim_radius_m: z.number().finite().positive().optional(),
    })
    .optional(),
  // Phase 5j: the service's own classification of each ring
  // segment (segment k runs from boundary vertex k to k+1),
  // measured on the emitted rings with the service's geometric
  // seam classifier. When present, the converter stamps these
  // onto the drawing instead of re-deriving classes from the
  // projected geometry. "cover_junction" is the service's class
  // for a near-flat section dying into a slope (a patio cover
  // tie-in); the drawing taxonomy has no such type, so the
  // converter maps it to "pitch_change" — the service's totals
  // keep it separate.
  edge_classes: z
    .array(
      z.enum([
        "ridge",
        "hip",
        "valley",
        "eave",
        "rake",
        "step",
        "wall",
        "pitch_change",
        "cover_junction",
        "other",
      ]),
    )
    .min(3)
    .max(200)
    .optional(),
});

const footprintSchema = z.object({
  source: z.string(),
  area_sqft: z.number().finite().positive(),
  address_point_inside_footprint: z.boolean().optional(),
  address_to_footprint_distance_m: z.number().finite().nonnegative().optional(),
  // Echoed by the service when the run was steered by a user-confirmed
  // pin: the pin is the operator's verification of the building, so the
  // geocode-distance warning must not fire for those runs.
  point_hint: z
    .object({
      lat: z.number().finite().min(-90).max(90),
      lon: z.number().finite().min(-180).max(180),
      source: z.literal("user_pin"),
    })
    .optional(),
  polygon_geojson: z.object({
    type: z.literal("Polygon"),
    coordinates: z.array(z.array(z.tuple([z.number().finite(), z.number().finite()]))),
  }),
});

const lidarSchema = z.object({
  source: z.string(),
  stac_items: z.number().int().nonnegative().optional(),
  tiles_used: z.number().int().nonnegative().optional(),
  tile_ids_used: z.array(z.string().min(1)).optional(),
  building_class_points: z.number().int().nonnegative().optional(),
  raw_building_class_points: z.number().int().nonnegative().optional(),
  duplicate_points_removed: z.number().int().nonnegative().optional(),
  // The eave correction: the shipped outline re-measured by the
  // service against the point-supported roof edge, chain by
  // chain (see _eave_corrected_outline in the service). Present
  // only when a correction was supported; the converter trims
  // the drawing's tiling to it below. [lat, lon] pairs, closed.
  drawing_outline_latlon: z
    .array(z.tuple([z.number().finite(), z.number().finite()]))
    .optional(),
});

const roofSchema = z.object({
  facet_count: z.number().int().nonnegative(),
  area_sqft: z.number().finite().positive().nullable(),
  total_squares: z.number().finite().positive().nullable(),
  dominant_pitch_rise_per_12: z.number().finite().nonnegative().nullable(),
  facets: z.array(facetSchema),
  edge_lengths_lf: z
    .object({
      ridge: z.number().finite().nonnegative(),
      hip: z.number().finite().nonnegative(),
      valley: z.number().finite().nonnegative(),
      eave: z.number().finite().nonnegative(),
      rake: z.number().finite().nonnegative(),
      pitch_change: z.number().finite().nonnegative(),
      // Phase 5j: seams where a near-flat section dies into a
      // slope (patio-cover tie-ins), separated from pitch_change
      // by the service's drainage classifier. Absent on payloads
      // from before 5j.
      cover_junction: z.number().finite().nonnegative().optional(),
    })
    .nullable(),
  // True when every facet ring is the service's exact outline
  // partition (see services/roof-detection _drawing_partition):
  // the converter then skips its snap/trim surgery, which exists
  // for legacy hull responses and introduces micro-defects into
  // already exact tilings.
  drawing_ready: z.boolean().optional(),
});

/** One building on the analysed property: the main house or a
 * detached structure (garage, shed, guest house) the service
 * identified and measured separately in multi-structure mode
 * (`include_outbuilding`). Each entry mirrors the top-level
 * footprint/roof shape so it converts to a drawing with the same
 * converter; the top-level response always describes the main
 * structure. */
export const roofStructureSchema = z.object({
  role: z.enum(["main", "detached"]),
  label: z.string().min(1).max(80),
  candidate_id: z.string().min(1).max(128).nullable(),
  status: z.enum(["lidar_facets", "footprint_only"]),
  provider: z.string().nullable().optional(),
  selection_basis: z.array(z.string().max(300)).max(8).optional(),
  distance_to_main_m: z.number().finite().nonnegative(),
  location: z.object({
    lat: z.number().finite().min(-90).max(90),
    lon: z.number().finite().min(-180).max(180),
  }),
  footprint: footprintSchema,
  lidar: lidarSchema.optional(),
  roof: roofSchema,
});

export type RoofStructure = z.infer<typeof roofStructureSchema>;

export const roofDetectionResponseSchema = z.object({
  status: z.enum(["lidar_facets", "footprint_only"]),
  verification: z.literal("unverified_public_data"),
  matched_address: z.string(),
  location: z.object({
    lat: z.number().finite().min(-90).max(90),
    lon: z.number().finite().min(-180).max(180),
  }),
  footprint: footprintSchema,
  lidar: lidarSchema.optional(),
  roof: roofSchema,
  // Present only in multi-structure mode; the first entry is the
  // main structure and mirrors the top-level footprint/roof.
  structures: z.array(roofStructureSchema).min(1).max(9).optional(),
  fallback: z.object({
    available: z.boolean(),
    mode: z.string().nullable(),
    footprint_area_sqft: z.number().finite().positive(),
    message: z.string().nullable(),
  }),
  disclaimer: z.string(),
});

export type RoofDetectionResponse = z.infer<typeof roofDetectionResponseSchema>;

/** Envelope of the asynchronous analyze jobs API (POST /v1/roof/analyze/jobs,
 * GET /v1/roof/analyze/jobs/{id}). A cold-cache analysis can outlast the
 * hosting tier's request window, so the service runs it as a job: submission
 * answers 202 immediately and polling reports progress. A completed job's
 * `result` is the exact payload the synchronous endpoint returns, validated
 * by the same schema above. A failed job carries the pipeline's own
 * rejection (`error_status` / `error_detail`, e.g. a building-candidate
 * list) so every existing flow keeps working. A job lost to a service
 * restart answers 404 instead of an envelope — job state is in-memory —
 * and the caller resubmits automatically.
 */
export const roofAnalysisJobSchema = z.object({
  job_id: z.string().min(1),
  status: z.enum(["queued", "running", "complete", "failed"]),
  stage: z.string().nullable().optional(),
  detail: z.string().nullable().optional(),
  download_fraction: z.number().min(0).max(1).nullable().optional(),
  elapsed_seconds: z.number().nonnegative().optional(),
  result: roofDetectionResponseSchema.optional(),
  error: z.string().nullable().optional(),
  error_status: z.number().int().nullable().optional(),
  error_detail: z.unknown().optional(),
});

export type RoofAnalysisJob = z.infer<typeof roofAnalysisJobSchema>;

type PlanVertex = { x: number; z: number; elevation: number };

const planDistance = (a: { x: number; z: number }, b: { x: number; z: number }) =>
  Math.hypot(a.x - b.x, a.z - b.z);

/* ---------------- Drawing cleanup: micro-segment merging ----------------
 * The facet rings the service emits follow fine-grained LiDAR hull
 * points, so a straight 40 ft eave arrives as a dozen ~3 ft fragments
 * with a vertex (and a length label) on every fragment. The workspace
 * scenes render facet polygons and hide this, but Edit Sketch exposes
 * the raw segments and the sketch reads as scribble instead of a
 * roof. This pass removes the vertices that carry no shape:
 *
 * - collinear points along a straight run (direction change ≤ 2.5°
 *   and the point within ~0.5 in of the straight line), when the two
 *   adjoining segments carry the same edge classification;
 * - sliver vertices whose incoming segment is ≤ 0.02 ft (a duplicate
 *   in all but name);
 * - spike tips: out-and-back jogs whose return point lands within
 *   0.1 ft of the departure point with near-equal arms ≤ 3 ft — the
 *   residue of hull boundaries crossing themselves.
 *
 * Removal is decided per PHYSICAL vertex, not per facet: a vertex on
 * a shared seam is removed from every facet that carries it, or from
 * none, so the segmentation of a seam stays identical on both sides
 * and measureDrawing's endpoint pairing (0.05 ft, plan) keeps
 * matching — merged totals therefore hold by construction, and the
 * pass validates them anyway (below). A vertex that is a true corner
 * in ANY facet that carries it (a T-junction corner, a hip foot) is
 * never removed. Deviation is capped at ~0.5 in, so the outline still
 * tiles the same facet polygons; this is cosmetic cleanup of
 * collinear points, not polygon re-shaping. The service payload and
 * its numbers are untouched.
 *
 * The pass is defensive like the consolidation stage above it: any
 * plane whose cleaned ring fails validation (simplicity, minimum
 * segment length, area drift) keeps its original ring, with the
 * clusters it participates in excluded from removal everywhere; if
 * the drawing-level edge totals move beyond tolerance the whole
 * cleanup is abandoned and the uncleaned planes are returned.
 */
const CLEANUP_CLUSTER_TOL_FT = 0.05;
const CLEANUP_COLLINEAR_ANGLE_DEG = 2.5;
const CLEANUP_COLLINEAR_DEV_FT = 0.04;
const CLEANUP_DEGENERATE_FT = 0.02;
const CLEANUP_SPIKE_RETURN_FT = 0.1;
const CLEANUP_SPIKE_ARM_FT = 3;
const CLEANUP_MIN_SEGMENT_FT = 0.011;

type CleanupVerdict =
  | { removable: false }
  | { removable: true; kind: "collinear" | "degenerate" | "spike"; phantomFt: number };

function cleanupLocalVerdict(
  points: { x: number; z: number }[],
  edges: EdgeType[],
  index: number,
): CleanupVerdict {
  const n = points.length;
  if (n <= 3) return { removable: false };
  const prev = points[(index - 1 + n) % n]!;
  const vertex = points[index]!;
  const next = points[(index + 1) % n]!;
  const typeIn = edges[(index - 1 + n) % n];
  const typeOut = edges[index];
  // The merged segment takes the run's first classification, so a
  // vertex at a classification change is a real drawing feature.
  if (!typeIn || !typeOut || typeIn !== typeOut) return { removable: false };
  const dIn = planDistance(prev, vertex);
  const dOut = planDistance(vertex, next);
  const dSkip = planDistance(prev, next);
  if (dSkip < CLEANUP_MIN_SEGMENT_FT) return { removable: false };
  // Sliver: the segment ending at this vertex is a duplicate in all
  // but name; dropping the vertex merges it away.
  if (dIn <= CLEANUP_DEGENERATE_FT && dOut >= 0.05)
    return { removable: true, kind: "degenerate", phantomFt: 0 };
  // Spike: the boundary runs out and comes straight back, landing
  // within a few inches of where it left. The two arms are phantom
  // length — they are the one totals change this pass allows itself,
  // accounted as `phantomFt` and checked in validation.
  if (
    dSkip <= CLEANUP_SPIKE_RETURN_FT &&
    dIn >= 0.1 &&
    dOut >= 0.1 &&
    Math.max(dIn, dOut) <= CLEANUP_SPIKE_ARM_FT &&
    Math.abs(dIn - dOut) <= CLEANUP_SPIKE_RETURN_FT
  ) {
    const dot =
      (vertex.x - prev.x) * (next.x - vertex.x) + (vertex.z - prev.z) * (next.z - vertex.z);
    if (dot < 0) return { removable: true, kind: "spike", phantomFt: dIn + dOut - dSkip };
  }
  // Collinear: the vertex sits on the straight line between its
  // neighbours (small angle AND sub-inch perpendicular deviation,
  // projecting onto the segment rather than past its ends).
  if (dIn >= 0.05 && dOut >= 0.05) {
    const ux = vertex.x - prev.x;
    const uz = vertex.z - prev.z;
    const wx = next.x - vertex.x;
    const wz = next.z - vertex.z;
    const cross = ux * wz - uz * wx;
    const dot = ux * wx + uz * wz;
    const angleDeg = (Math.atan2(Math.abs(cross), dot) * 180) / Math.PI;
    if (angleDeg <= CLEANUP_COLLINEAR_ANGLE_DEG && dot > 0) {
      const { distance, t } = pointToSegmentDistance(vertex, prev, next);
      if (distance <= CLEANUP_COLLINEAR_DEV_FT && t >= -0.05 && t <= 1.05)
        return { removable: true, kind: "collinear", phantomFt: 0 };
    }
  }
  return { removable: false };
}

function ringIsSimple(points: { x: number; z: number }[]): boolean {
  const n = points.length;
  const orient = (
    p: { x: number; z: number },
    q: { x: number; z: number },
    r: { x: number; z: number },
  ) => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  const crosses = (
    a: { x: number; z: number },
    b: { x: number; z: number },
    c: { x: number; z: number },
    d: { x: number; z: number },
  ) => orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      if (crosses(points[i]!, points[(i + 1) % n]!, points[j]!, points[(j + 1) % n]!)) return false;
    }
  return true;
}

function planRingArea(points: { x: number; z: number }[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    area += a.x * b.z - b.x * a.z;
  }
  return Math.abs(area) / 2;
}

function cleanedPlaneIsValid(original: RoofPlane, cleaned: RoofPlane): boolean {
  if (cleaned.points.length < 3) return false;
  if (cleaned.edges.length !== cleaned.points.length) return false;
  for (let i = 0; i < cleaned.points.length; i++) {
    const a = cleaned.points[i]!;
    const b = cleaned.points[(i + 1) % cleaned.points.length]!;
    if (Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 0.01) return false;
  }
  if (!ringIsSimple(cleaned.points)) return false;
  const before = planRingArea(original.points);
  const after = planRingArea(cleaned.points);
  if (Math.abs(after - before) > Math.max(0.005 * before, 0.25)) return false;
  return true;
}

/** One cleanup pass over the drawing's planes. Returns the cleaned
 * planes and the per-class phantom length removed by spike cleanup
 * (the allowance the totals validation grants). */
function cleanupPass(planes: RoofPlane[]): {
  planes: RoofPlane[];
  spikeAllowance: Partial<Record<EdgeType, number>>;
} {
  // Cluster vertex occurrences across planes by plan position: one
  // physical vertex, one removal decision. Diameter-capped like the
  // converter's snap so a chain of near vertices along a seam cannot
  // collapse into one cluster.
  type Occurrence = { plane: number; index: number };
  const occurrences: Occurrence[] = [];
  planes.forEach((plane, planeIndex) =>
    plane.points.forEach((_, pointIndex) =>
      occurrences.push({ plane: planeIndex, index: pointIndex }),
    ),
  );
  const parent = occurrences.map((_, index) => index);
  const members = new Map<number, number[]>(occurrences.map((_, index) => [index, [index]]));
  const findRoot = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root]!;
    let current = index;
    while (parent[current] !== root) {
      const next = parent[current]!;
      parent[current] = root;
      current = next;
    }
    return root;
  };
  const positionOf = (occurrenceIndex: number) => {
    const occurrence = occurrences[occurrenceIndex]!;
    return planes[occurrence.plane]!.points[occurrence.index]!;
  };
  const pairs: { distance: number; a: number; b: number }[] = [];
  for (let a = 0; a < occurrences.length; a++)
    for (let b = a + 1; b < occurrences.length; b++) {
      if (occurrences[a]!.plane === occurrences[b]!.plane) continue;
      const distance = planDistance(positionOf(a), positionOf(b));
      if (distance <= CLEANUP_CLUSTER_TOL_FT) pairs.push({ distance, a, b });
    }
  pairs.sort((left, right) => left.distance - right.distance);
  for (const { a, b } of pairs) {
    const rootA = findRoot(a);
    const rootB = findRoot(b);
    if (rootA === rootB) continue;
    const membersA = members.get(rootA) ?? [a];
    const membersB = members.get(rootB) ?? [b];
    let withinCap = true;
    for (const memberA of membersA)
      for (const memberB of membersB)
        if (planDistance(positionOf(memberA), positionOf(memberB)) > CLEANUP_CLUSTER_TOL_FT * 2) {
          withinCap = false;
          break;
        }
    if (!withinCap) continue;
    parent[rootA] = rootB;
    members.set(rootB, [...membersA, ...membersB]);
    members.delete(rootA);
  }
  const clusterOf = new Map<string, number>();
  const clusters = new Map<number, Occurrence[]>();
  occurrences.forEach((occurrence, index) => {
    const root = findRoot(index);
    clusterOf.set(`${occurrence.plane}:${occurrence.index}`, root);
    clusters.set(root, [...(clusters.get(root) ?? []), occurrence]);
  });

  // A cluster is removable only when EVERY occurrence is locally
  // removable — a corner in any one facet vetoes removal everywhere.
  const removable = new Set<number>();
  const spikeByCluster = new Map<number, { type: EdgeType; phantomFt: number }>();
  for (const [root, clusterOccurrences] of clusters) {
    const planesSeen = new Set<number>();
    let vetoed = false;
    let spikeType: EdgeType | null = null;
    let spikePhantomFt = 0;
    for (const occurrence of clusterOccurrences) {
      if (planesSeen.has(occurrence.plane)) {
        // The same physical vertex twice in one ring (a self-touch):
        // removal bookkeeping cannot stay consistent — keep it.
        vetoed = true;
        break;
      }
      planesSeen.add(occurrence.plane);
      const plane = planes[occurrence.plane]!;
      const verdict = cleanupLocalVerdict(plane.points, plane.edges, occurrence.index);
      if (!verdict.removable) {
        vetoed = true;
        break;
      }
      if (verdict.kind === "spike") {
        spikeType = plane.edges[occurrence.index]!;
        spikePhantomFt = Math.max(spikePhantomFt, verdict.phantomFt);
      }
    }
    if (vetoed || clusterOccurrences.length === 0) continue;
    // Removing must leave every touched plane with a real ring.
    const removalCounts = new Map<number, number>();
    for (const occurrence of clusterOccurrences)
      removalCounts.set(occurrence.plane, (removalCounts.get(occurrence.plane) ?? 0) + 1);
    let tooMany = false;
    for (const [planeIndex, count] of removalCounts)
      if (planes[planeIndex]!.points.length - count < 3) tooMany = true;
    if (tooMany) continue;
    removable.add(root);
    if (spikeType) spikeByCluster.set(root, { type: spikeType, phantomFt: spikePhantomFt });
  }
  if (removable.size === 0) return { planes, spikeAllowance: {} };
  const allowanceFor = (applied: Set<number>) => {
    const allowance: Partial<Record<EdgeType, number>> = {};
    for (const root of applied) {
      const spike = spikeByCluster.get(root);
      if (spike) allowance[spike.type] = (allowance[spike.type] ?? 0) + spike.phantomFt;
    }
    return allowance;
  };

  const applyRemoval = (excluded: Set<number>): RoofPlane[] =>
    planes.map((plane, planeIndex) => {
      const keptIndices = plane.points
        .map((_, pointIndex) => pointIndex)
        .filter((pointIndex) => {
          const root = clusterOf.get(`${planeIndex}:${pointIndex}`);
          return root === undefined || !removable.has(root) || excluded.has(root);
        });
      if (keptIndices.length === plane.points.length) return plane;
      return {
        ...plane,
        points: keptIndices.map((pointIndex) => plane.points[pointIndex]!),
        // A kept vertex's outgoing segment now runs to the next kept
        // vertex; its classification is the run's first segment's,
        // which every removed vertex along the run agreed with.
        edges: keptIndices.map((pointIndex) => plane.edges[pointIndex]!),
      };
    });

  // Per-plane validation with cluster exclusion: a plane whose
  // cleaned ring fails keeps its original ring, and every cluster it
  // participates in is excluded from removal in ALL planes (a seam
  // vertex is removed everywhere or nowhere).
  const excluded = new Set<number>();
  for (let attempt = 0; attempt <= planes.length; attempt++) {
    const cleaned = applyRemoval(excluded);
    const failedPlanes = cleaned
      .map((plane, index) => ({ plane, index }))
      .filter(({ plane, index }) => !cleanedPlaneIsValid(planes[index]!, plane));
    if (failedPlanes.length === 0) {
      const applied = new Set([...removable].filter((root) => !excluded.has(root)));
      if (applied.size === 0) return { planes, spikeAllowance: {} };
      return { planes: cleaned, spikeAllowance: allowanceFor(applied) };
    }
    let grew = false;
    for (const { index } of failedPlanes)
      for (const [root, clusterOccurrences] of clusters)
        if (!excluded.has(root) && clusterOccurrences.some((o) => o.plane === index)) {
          excluded.add(root);
          grew = true;
        }
    if (!grew) return { planes, spikeAllowance: {} };
  }
  return { planes, spikeAllowance: {} };
}

/**
 * Merge the micro-segments of a freshly converted drawing into clean
 * roof edges (see the cleanup notes above). Cosmetic only: returns
 * the input planes unchanged whenever the cleanup cannot prove it
 * preserved the drawing — per-class edge totals within 0.5% (plus the
 * accounted phantom length of removed spikes) and, when the drawing
 * measures cleanly, a full measureDrawing run that still succeeds.
 */
export function simplifyDetectedDrawingPlanes(planes: RoofPlane[]): RoofPlane[] {
  try {
    if (planes.length === 0) return planes;
    let current = planes;
    const spikeAllowance: Partial<Record<EdgeType, number>> = {};
    for (let pass = 0; pass < 6; pass++) {
      const result = cleanupPass(current);
      if (result.planes === current) break;
      current = result.planes;
      for (const [type, phantom] of Object.entries(result.spikeAllowance))
        spikeAllowance[type as EdgeType] = (spikeAllowance[type as EdgeType] ?? 0) + (phantom ?? 0);
    }
    if (current === planes) return planes;
    // Drawing-level proof: measure both versions the way reports do.
    const shim = (candidate: RoofPlane[]): RoofDrawing => ({
      planes: candidate,
      penetrations: [],
      waste: 10,
      roof_type: "Metal Roof",
      notes: "",
      condition: "",
      verified: false,
    });
    let before: ReturnType<typeof measureDrawing> | null = null;
    let after: ReturnType<typeof measureDrawing> | null = null;
    try {
      before = measureDrawing(shim(planes));
    } catch {
      before = null;
    }
    try {
      after = measureDrawing(shim(current));
    } catch {
      after = null;
    }
    if (before && !after) return planes;
    if (before && after) {
      for (const type of Object.keys(before.edges) as EdgeType[]) {
        const tolerance = Math.max(0.005 * before.edges[type], 0.05) + (spikeAllowance[type] ?? 0);
        if (Math.abs(after.edges[type] - before.edges[type]) > tolerance) return planes;
      }
      if (Math.abs(after.area - before.area) > Math.max(0.005 * before.area, 0.25)) return planes;
    }
    return current;
  } catch {
    return planes;
  }
}

function pointToSegmentDistance(
  point: { x: number; z: number },
  a: { x: number; z: number },
  b: { x: number; z: number },
): { distance: number; t: number } {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lengthSq = dx * dx + dz * dz;
  const t =
    lengthSq <= 1e-12
      ? 0
      : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.z - a.z) * dz) / lengthSq));
  return {
    distance: Math.hypot(point.x - (a.x + t * dx), point.z - (a.z + t * dz)),
    t,
  };
}

/** Douglas-Peucker simplification of an open chain, endpoints pinned. */
const FEET_PER_METER = 1 / 0.3048;
const METERS_PER_LAT_DEGREE = 110540;
const METERS_PER_LON_DEGREE = 111320;

/** Convert validated LiDAR facets into the CRM's local-feet roof drawing model.
 * Boundary vertices shared by two facets are snapped to a common position so
 * shared edges are counted once, and every edge is classified from the facet
 * geometry (shared-boundary chord test for ridge/hip/valley, downslope
 * alignment for eave/rake) — the same topology the detection service uses for
 * its edge totals. Classifications are preliminary like the facets themselves:
 * the drawing stays unverified until the estimator reviews it.
 */
export function detectedFacetsToDrawing(
  raw: unknown,
  roofType: RoofDrawing["roof_type"],
): RoofDrawing {
  const result = roofDetectionResponseSchema.parse(raw);
  if (result.status !== "lidar_facets" || result.roof.facets.length === 0) {
    throw new Error(
      "This address has no supported LiDAR roof facets. Trace the roof and enter pitch manually.",
    );
  }
  const drawingReady = result.roof.drawing_ready === true;
  const originLat = result.location.lat;
  const originLon = result.location.lon;
  const longitudeScale = METERS_PER_LON_DEGREE * Math.cos((originLat * Math.PI) / 180);
  const projected = result.roof.facets.map((facet) => {
    if (facet.plane_model) {
      const [a, b] = facet.plane_model.z_equals_ax_plus_by_plus_c;
      const modelPitchDegrees = (Math.atan(Math.hypot(a, b)) * 180) / Math.PI;
      const pitchDifference = Math.abs(modelPitchDegrees - facet.pitch_degrees);
      if (pitchDifference > 1.5) {
        throw new Error(
          `Facet ${facet.id} has inconsistent elevation and pitch data (${pitchDifference.toFixed(1)}° difference). Retry detection or review manually.`,
        );
      }
      const modelPitchRise = Math.hypot(a, b) * 12;
      if (Math.abs(modelPitchRise - facet.pitch_rise_per_12) > 0.35) {
        throw new Error(
          `Facet ${facet.id} has inconsistent pitch values. Retry detection or review manually.`,
        );
      }
    }
    const points = facet.boundary_latlon.slice(0, -1).map(([lat, lon, elevationMeters]) => ({
      x: (lon - originLon) * longitudeScale * FEET_PER_METER,
      z: (originLat - lat) * METERS_PER_LAT_DEGREE * FEET_PER_METER,
      elevation: elevationMeters * FEET_PER_METER,
    }));
    if (points.length < 3) throw new Error(`Facet ${facet.id} has too few unique boundary points.`);
    const unique = new Set(points.map((point) => `${point.x.toFixed(2)}:${point.z.toFixed(2)}`));
    if (unique.size !== points.length)
      throw new Error(`Facet ${facet.id} contains duplicate boundary points.`);
    return { facet, points, elevations: points.map((point) => point.elevation) };
  });
  // Work in local feet: (x, z) is the ground plan, elevation is height.
  type LocalPoint = { x: number; z: number; elevation: number };
  const facetsPoints: LocalPoint[][] = projected.map(({ points }) =>
    points.map((point) => ({ x: point.x, z: point.z, elevation: point.elevation })),
  );

  // Snap boundary vertices from different facets that describe the same
  // physical corner so shared edges share endpoints and are counted
  // once. The detection service already conflates true junction
  // vertices to exact coincidence before emission, so what remains for
  // this snap is emission round-trip noise (centimetres). The
  // tolerance is therefore small: at the previous 1.0 ft, seam vertices
  // the two facets placed independently along a shared edge — a hull
  // vertex of one facet sitting near a chord endpoint of the other —
  // were pulled to common centroids all along the seam, braiding the
  // two boundaries around each other and enclosing whole regions
  // between them (Maria's largest facet lost 90 sf to the resulting
  // plan-overlap trim). Vertices are clustered across facets and each
  // cluster moves to its centroid in a single pass: the previous
  // pairwise midpoint walk was order-dependent — a vertex near two
  // corners of a neighbouring facet was pulled twice, to two different
  // midpoints, which could fold a dense ring onto itself. Clusters are
  // diameter-capped (two clusters merge only when every cross pair
  // stays within the tolerance, pairs considered closest-first): plain
  // transitive clustering chains along a shared seam whose vertices sit
  // within reach of each other and collapses the seam onto one point.
  const SNAP_TOLERANCE_FT = 0.15;
  // Drawing-ready (partition) geometry is already conflated and
  // tiled exactly; snapping it again only folds small facets and
  // shifts shared vertices into their neighbours.
  if (!drawingReady) {
    const vertexRefs: { facet: number; index: number }[] = [];
    facetsPoints.forEach((points, facet) =>
      points.forEach((_, index) => vertexRefs.push({ facet, index })),
    );
    const clusterParent = vertexRefs.map((_, index) => index);
    const clusterMembers = new Map<number, number[]>(
      vertexRefs.map((_, index) => [index, [index]]),
    );
    const findCluster = (index: number): number => {
      let root = index;
      while (clusterParent[root] !== root) root = clusterParent[root] ?? root;
      let current = index;
      while (clusterParent[current] !== root) {
        const next = clusterParent[current] ?? root;
        clusterParent[current] = root;
        current = next;
      }
      return root;
    };
    const pointOf = (refIndex: number) => {
      const ref = vertexRefs[refIndex];
      return ref ? facetsPoints[ref.facet]?.[ref.index] : undefined;
    };
    const snapPairs: { distance: number; a: number; b: number }[] = [];
    for (let a = 0; a < vertexRefs.length; a++)
      for (let b = a + 1; b < vertexRefs.length; b++) {
        const refA = vertexRefs[a];
        const refB = vertexRefs[b];
        if (!refA || !refB || refA.facet === refB.facet) continue;
        const p = pointOf(a);
        const q = pointOf(b);
        if (!p || !q) continue;
        const distance = Math.hypot(p.x - q.x, p.z - q.z);
        if (distance <= SNAP_TOLERANCE_FT) snapPairs.push({ distance, a, b });
      }
    snapPairs.sort((left, right) => left.distance - right.distance);
    for (const { a, b } of snapPairs) {
      const rootA = findCluster(a);
      const rootB = findCluster(b);
      if (rootA === rootB) continue;
      const membersA = clusterMembers.get(rootA) ?? [a];
      const membersB = clusterMembers.get(rootB) ?? [b];
      let withinCap = true;
      for (const memberA of membersA) {
        const p = pointOf(memberA);
        if (!p) continue;
        for (const memberB of membersB) {
          const q = pointOf(memberB);
          if (!q) continue;
          if (Math.hypot(p.x - q.x, p.z - q.z) > SNAP_TOLERANCE_FT) {
            withinCap = false;
            break;
          }
        }
        if (!withinCap) break;
      }
      if (!withinCap) continue;
      clusterParent[rootA] = rootB;
      clusterMembers.set(rootB, [...membersA, ...membersB]);
      clusterMembers.delete(rootA);
    }
    const clusters = new Map<number, { facet: number; index: number }[]>();
    vertexRefs.forEach((ref, index) => {
      const root = findCluster(index);
      const members = clusters.get(root) ?? [];
      members.push(ref);
      clusters.set(root, members);
    });
    for (const members of clusters.values()) {
      if (members.length < 2) continue;
      let centroidX = 0;
      let centroidZ = 0;
      for (const member of members) {
        const point = facetsPoints[member.facet]?.[member.index];
        if (!point) continue;
        centroidX += point.x;
        centroidZ += point.z;
      }
      centroidX /= members.length;
      centroidZ /= members.length;
      for (const member of members) {
        const point = facetsPoints[member.facet]?.[member.index];
        if (!point) continue;
        point.x = centroidX;
        point.z = centroidZ;
      }
    }
  }
  // Snapping can collapse consecutive vertices; drop those duplicates,
  // including a closing vertex that now duplicates the ring's first.
  for (let i = 0; i < facetsPoints.length; i++) {
    const points = facetsPoints[i] ?? [];
    const deduped: LocalPoint[] = [];
    for (const point of points) {
      const previous = deduped[deduped.length - 1];
      if (!previous || Math.hypot(point.x - previous.x, point.z - previous.z) > 0.01)
        deduped.push(point);
    }
    if (deduped.length > 1) {
      const first = deduped[0];
      const last = deduped[deduped.length - 1];
      if (first && last && Math.hypot(first.x - last.x, first.z - last.z) <= 0.01) deduped.pop();
    }
    if (deduped.length < 3)
      throw new Error(`Facet ${projected[i]?.facet.id ?? i} has too few unique boundary points.`);
    facetsPoints[i] = deduped;
  }

  // The service emits drawing-ready geometry: facet rings are an
  // exact partition of the roof outline with straight shared seams
  // (see services/roof-detection). The converter therefore does NOT
  // restyle rings — an earlier chain-rebuilding cleanup stage could
  // scramble small facets whose vertices are all junctions (Miramar
  // facet-7 came out self-crossing), and with partition geometry it
  // has nothing left to fix. The snap + dedupe above and the
  // plan-trim below remain as safety nets for legacy responses.

  // Least-squares plane per facet: elevation = a*x + b*z + c.
  const fitPlane = (points: LocalPoint[]) => {
    const n = points.length;
    let sx = 0,
      sz = 0,
      sy = 0,
      sxx = 0,
      szz = 0,
      sxz = 0,
      sxy = 0,
      szy = 0;
    for (const p of points) {
      sx += p.x;
      sz += p.z;
      sy += p.elevation;
      sxx += p.x * p.x;
      szz += p.z * p.z;
      sxz += p.x * p.z;
      sxy += p.x * p.elevation;
      szy += p.z * p.elevation;
    }
    const det = sxx * (szz * n - sz * sz) - sxz * (sxz * n - sz * sx) + sx * (sxz * sz - szz * sx);
    if (Math.abs(det) < 1e-9) return null;
    const a =
      (sxy * (szz * n - sz * sz) - sxz * (szy * n - sz * sy) + sx * (szy * sz - szz * sy)) / det;
    const b =
      (sxx * (szy * n - sz * sy) - sxy * (sxz * n - sz * sx) + sx * (sxz * sy - szy * sx)) / det;
    const c =
      (sxx * (szz * sy - szy * sz) - sxz * (sxz * sy - szy * sx) + sxy * (sxz * sz - szz * sx)) /
      det;
    return { a, b, c };
  };
  const facetPlanes = facetsPoints.map((points) => fitPlane(points));
  const planeElevation = (index: number, x: number, z: number) => {
    const plane = facetPlanes[index];
    return plane ? plane.a * x + plane.b * z + plane.c : null;
  };
  // --- Drawing consolidation (rendering only) ---
  // The fitted facets and every service-reported number are untouched;
  // this only restyles how the facets are DRAWN, and it runs before
  // plane fitting / edge classification so the consolidated facets are
  // classified as the single faces they are.
  // 1) Coplanar fragments: the service's outline partition can split
  //    one fitted plane's region into several polygons (Miramar's
  //    5.64/12 plane shipped as facets 5, 6 and 7 carrying identical
  //    plane models). The seams between fragments of one plane are
  //    not roof edges — drawn, they scribble across a single face and
  //    the fragments render as slivers and wedges. Merge facets that
  //    share a boundary and whose refit planes agree (normals within
  //    2°, elevations within 0.3 ft at the shared seam) into one
  //    drawing polygon.
  // 2) Tiling gaps: the partition can leave small unfilled parts of
  //    the footprint outline (Miramar: 10 sf in 4 parts, Annel:
  //    7.5 sf) that read as holes in the sketch. Assign each part to
  //    the facet it borders most, for the drawing only.
  // Consolidation is cosmetic, so any failure keeps the original
  // facets: it must never break a measurement.
  try {
    type Ring = [number, number][];
    const closedRing = (points: LocalPoint[]): Ring => {
      const ring = points.map((p) => [p.x, p.z] as [number, number]);
      const first = ring[0];
      return first ? [...ring, first] : ring;
    };
    const ringAreaAbs = (ring: Ring) => {
      let area = 0;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!;
        const b = ring[(i + 1) % ring.length]!;
        area += a[0] * b[1] - b[0] * a[1];
      }
      return Math.abs(area) / 2;
    };
    // Overlap of segment a-b with segment c-d when the two are
    // collinear within tolerance, else null.
    const collinearOverlap = (
      a: Ring[number],
      b: Ring[number],
      c: Ring[number],
      d: Ring[number],
    ) => {
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const length = Math.hypot(dx, dz);
      if (length <= 1e-9) return null;
      const ux = dx / length;
      const uz = dz / length;
      if (Math.abs((c[0] - a[0]) * uz - (c[1] - a[1]) * ux) > 0.06) return null;
      if (Math.abs((d[0] - a[0]) * uz - (d[1] - a[1]) * ux) > 0.06) return null;
      const tc = (c[0] - a[0]) * ux + (c[1] - a[1]) * uz;
      const td = (d[0] - a[0]) * ux + (d[1] - a[1]) * uz;
      const lo = Math.max(0, Math.min(tc, td));
      const hi = Math.min(length, Math.max(tc, td));
      if (hi - lo <= 0.05) return null;
      return {
        length: hi - lo,
        mid: { x: a[0] + ux * ((lo + hi) / 2), z: a[1] + uz * ((lo + hi) / 2) },
      };
    };
    const sharedBoundary = (ringA: Ring, ringB: Ring) => {
      let total = 0;
      let longest: { length: number; mid: { x: number; z: number } } | null = null;
      for (let i = 0; i < ringA.length - 1; i++)
        for (let j = 0; j < ringB.length - 1; j++) {
          const overlap = collinearOverlap(ringA[i]!, ringA[i + 1]!, ringB[j]!, ringB[j + 1]!);
          if (!overlap) continue;
          total += overlap.length;
          if (!longest || overlap.length > longest.length) longest = overlap;
        }
      return { total, longest };
    };
    const elevationLookup = new Map<string, number>();
    for (const points of facetsPoints)
      for (const p of points)
        elevationLookup.set(`${Math.round(p.x * 50)}:${Math.round(p.z * 50)}`, p.elevation);
    const elevationAt = (x: number, z: number, facetIndex: number) => {
      const exact = elevationLookup.get(`${Math.round(x * 50)}:${Math.round(z * 50)}`);
      if (exact !== undefined) return exact;
      let best: number | null = null;
      let bestDist = 0.15;
      for (const points of facetsPoints)
        for (const p of points) {
          const dist = Math.hypot(p.x - x, p.z - z);
          if (dist < bestDist) {
            bestDist = dist;
            best = p.elevation;
          }
        }
      return best ?? planeElevation(facetIndex, x, z) ?? 0;
    };
    const dedupeRing = (points: LocalPoint[]) => {
      const deduped: LocalPoint[] = [];
      for (const point of points) {
        const previous = deduped[deduped.length - 1];
        if (!previous || Math.hypot(point.x - previous.x, point.z - previous.z) > 0.01)
          deduped.push(point);
      }
      if (deduped.length > 1) {
        const first = deduped[0]!;
        const last = deduped[deduped.length - 1]!;
        if (Math.hypot(first.x - last.x, first.z - last.z) <= 0.01) deduped.pop();
      }
      return deduped;
    };

    const rings = facetsPoints.map((points) => closedRing(points));
    const parent = facetsPoints.map((_, index) => index);
    const findRoot = (index: number): number => {
      let root = index;
      while (parent[root] !== root) root = parent[root]!;
      return root;
    };
    for (let i = 0; i < rings.length; i++)
      for (let j = i + 1; j < rings.length; j++) {
        // A curved facet is never merged into a plane: its refit
        // "plane" is the flat average of a round ring, which can
        // sit within 2° of a genuinely flat neighbour (Miramar's
        // facet-8) and would swallow the turret's disc whole.
        if (projected[i]?.facet.curved || projected[j]?.facet.curved) continue;
        const planeI = facetPlanes[i];
        const planeJ = facetPlanes[j];
        if (!planeI || !planeJ) continue;
        const shared = sharedBoundary(rings[i]!, rings[j]!);
        if (shared.total < 1 || !shared.longest) continue;
        const normI = Math.hypot(planeI.a, planeI.b, 1);
        const normJ = Math.hypot(planeJ.a, planeJ.b, 1);
        const cos = (planeI.a * planeJ.a + planeI.b * planeJ.b + 1) / (normI * normJ);
        const angleDeg = (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI;
        if (angleDeg > 2) continue;
        const { mid } = shared.longest;
        const elevI = planeI.a * mid.x + planeI.b * mid.z + planeI.c;
        const elevJ = planeJ.a * mid.x + planeJ.b * mid.z + planeJ.c;
        if (Math.abs(elevI - elevJ) > 0.3) continue;
        const rootI = findRoot(i);
        const rootJ = findRoot(j);
        if (rootI !== rootJ) parent[rootI] = rootJ;
      }
    const groups = new Map<number, number[]>();
    facetsPoints.forEach((_, index) => {
      const root = findRoot(index);
      groups.set(root, [...(groups.get(root) ?? []), index]);
    });

    type ConsolidatedFacet = { descriptor: number; points: LocalPoint[] };
    const consolidated: ConsolidatedFacet[] = [];
    for (const members of groups.values()) {
      if (members.length === 1) {
        consolidated.push({ descriptor: members[0]!, points: facetsPoints[members[0]!]! });
        continue;
      }
      const polys = members.map((member) => [rings[member]!] as Ring[]);
      const merged = polygonClipping.union(polys[0]!, ...polys.slice(1));
      const onlyPoly = merged.length === 1 ? merged[0] : undefined;
      const outer = onlyPoly && onlyPoly.length === 1 ? onlyPoly[0] : undefined;
      const memberArea = members.reduce((sum, member) => sum + ringAreaAbs(rings[member]!), 0);
      const representative = members.reduce(
        (best, member) => (ringAreaAbs(rings[member]!) > ringAreaAbs(rings[best]!) ? member : best),
        members[0]!,
      );
      const points =
        outer && outer.length >= 4
          ? dedupeRing(
              outer
                .slice(0, -1)
                .map(([x, z]) => ({ x, z, elevation: elevationAt(x, z, representative) })),
            )
          : [];
      if (
        points.length < 3 ||
        Math.abs(ringAreaAbs(closedRing(points)) - memberArea) > Math.max(1, memberArea * 0.02)
      ) {
        // The union did not reproduce the fragments' territory
        // (multi-part or holed result): keep the fragments as drawn.
        for (const member of members)
          consolidated.push({ descriptor: member, points: facetsPoints[member]! });
        continue;
      }
      consolidated.push({ descriptor: representative, points });
    }

    // measureDrawing pairs shared segments by their endpoints and
    // rejects a segment carried by more than two planes. A gap part
    // can carry a spur that runs along an existing seam between two
    // other facets (Annel's 6.9 sf notch did exactly this): filling
    // it hands that seam a third owner once the T-junction split
    // aligns the endpoints. Endpoint matching alone cannot see it
    // before the split, so ownership is sampled along each segment:
    // a seam LENGTH is triple-owned when interior samples sit on
    // three facets' boundaries at once (junction POINTS where three
    // facets meet are legitimate and are skipped).
    const boundaryFacetsAt = (point: { x: number; z: number }, ringsNow: Ring[]) => {
      const owners = new Set<number>();
      ringsNow.forEach((ring, index) => {
        for (let s = 0; s < ring.length - 1; s++) {
          const a = { x: ring[s]![0], z: ring[s]![1] };
          const b = { x: ring[s + 1]![0], z: ring[s + 1]![1] };
          if (pointToSegmentDistance(point, a, b).distance <= 0.06) {
            owners.add(index);
            break;
          }
        }
      });
      return owners;
    };
    const segmentTripleOwned = (
      a: Ring[number],
      b: Ring[number],
      selfIndex: number,
      ringsNow: Ring[],
    ) => {
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < 0.5) return false;
      const steps = Math.max(2, Math.ceil(length / 0.25));
      let run = 0;
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        const point = { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t };
        let nearVertex = false;
        for (const ring of ringsNow)
          for (const vertex of ring)
            if (Math.hypot(vertex[0] - point.x, vertex[1] - point.z) <= 0.12) {
              nearVertex = true;
              break;
            }
        if (nearVertex) {
          run = 0;
          continue;
        }
        const owners = boundaryFacetsAt(point, ringsNow);
        owners.delete(selfIndex);
        if (owners.size >= 2) {
          run++;
          if (run >= 2) return true;
        } else run = 0;
      }
      return false;
    };
    const hasTripleSharedEdge = (ringsNow: Ring[]) =>
      ringsNow.some((ring, index) => {
        for (let s = 0; s < ring.length - 1; s++)
          if (segmentTripleOwned(ring[s]!, ring[s + 1]!, index, ringsNow)) return true;
        return false;
      });
    const fillCreatesTripleEdge = (filled: Ring, targetIndex: number, ringsNow: Ring[]) => {
      const candidate = ringsNow.map((ring, index) => (index === targetIndex ? filled : ring));
      for (let s = 0; s < filled.length - 1; s++)
        if (segmentTripleOwned(filled[s]!, filled[s + 1]!, targetIndex, candidate)) return true;
      return false;
    };
    // W7: the service's own partition can already carry a
    // sampling-triple — a sliver face whose edge runs within the
    // 0.06 ft sampling tolerance of the seam between two other faces
    // (2875 NW 4th St: the 29.9 sf sliver's edge runs 0.03 ft off
    // the facet-1/facet-2 seam). That is the partition's legitimate
    // geometry, not something consolidation created, and throwing
    // here discards the whole consolidation (gap fill, folds) for a
    // drawing that converts and measures fine. Only reject a triple
    // edge consolidation itself introduced: compare against the
    // input rings.
    const baselineTripleSharedEdge = hasTripleSharedEdge(rings);
    if (
      !baselineTripleSharedEdge &&
      hasTripleSharedEdge(consolidated.map((entry) => closedRing(entry.points)))
    )
      throw new Error("Consolidation produced a triple-shared edge");

    // Tiling gaps inside the footprint outline.
    const outlineCoords = result.footprint.polygon_geojson.coordinates[0] ?? [];
    const outlineRing: Ring = outlineCoords.map(([lon, lat]) => [
      (lon - originLon) * longitudeScale * FEET_PER_METER,
      (originLat - lat) * METERS_PER_LAT_DEGREE * FEET_PER_METER,
    ]);
    if (outlineRing.length >= 4) {
      const currentRings = consolidated.map((entry) => closedRing(entry.points));
      const gaps = polygonClipping.difference(
        [outlineRing],
        currentRings.map((ring) => [ring]),
      );
      for (const part of gaps) {
        if (part.length !== 1) continue;
        const outer = part[0]!;
        const gapArea = ringAreaAbs(outer);
        if (gapArea < 0.5 || gapArea > 30) continue;
        // Almost every difference part is a hairline strip where
        // the facet union runs a few centimetres inside the outline
        // (Annel's 6.9 sf part has a 206 ft perimeter; Maria's
        // 10.2 sf part 185 ft): sub-visible at report scale, and
        // unioning one hands its owner a degenerate double-sided
        // ring. Only a genuinely open part — mean width
        // 2·area/perimeter of at least 0.6 ft, like Miramar's
        // 7.4 sf corner notch at 1.18 ft — is a hole worth filling.
        let perimeter = 0;
        for (let s = 0; s < outer.length - 1; s++)
          perimeter += Math.hypot(outer[s + 1]![0] - outer[s]![0], outer[s + 1]![1] - outer[s]![1]);
        if (perimeter <= 0 || (2 * gapArea) / perimeter < 0.6) continue;
        // Try the facets the part borders, longest shared border
        // first. The longest-border facet is not always a legal
        // owner: a part whose spur runs along the seam between two
        // other facets can only be filled into one of those two
        // (anyone else would give the seam a third owner).
        const candidates = currentRings
          .map((ring, index) => ({ index, shared: sharedBoundary(outer, ring).total }))
          .filter((candidate) => candidate.shared >= 0.5)
          .sort((a, b) => b.shared - a.shared);
        for (const { index: bestIndex } of candidates) {
          const target = consolidated[bestIndex]!;
          const unioned = polygonClipping.union([currentRings[bestIndex]!], [outer]);
          const onlyPoly = unioned.length === 1 ? unioned[0] : undefined;
          const onlyRing = onlyPoly && onlyPoly.length === 1 ? onlyPoly[0] : undefined;
          if (!onlyRing || onlyRing.length < 4) continue;
          const filled = dedupeRing(
            onlyRing
              .slice(0, -1)
              .map(([x, z]) => ({ x, z, elevation: elevationAt(x, z, target.descriptor) })),
          );
          if (filled.length < 3) continue;
          const expected = ringAreaAbs(currentRings[bestIndex]!) + gapArea;
          if (Math.abs(ringAreaAbs(closedRing(filled)) - expected) > Math.max(1, expected * 0.02))
            continue;
          if (fillCreatesTripleEdge(closedRing(filled), bestIndex, currentRings)) continue;
          target.points = filled;
          currentRings[bestIndex] = closedRing(filled);
          break;
        }
      }
    }

    // 3) Sliver folds: narrow fingers and notches a facet's ring makes
    // against one neighbour. The outline partition can assign a long
    // tapering strip of one face to the facet across the seam
    // (Miramar: a 54 sf finger of facet-1 inside facet-3, 18 ft long
    // and at most ~3.5 ft wide, bounded on both sides by facet-3 —
    // drawn, its two valley seams read as a thin pink spike inside
    // the bottom face), leave a facet with a narrow notch whose tip
    // vertex draws as a tail sticking out of the west edge (Miramar
    // facet-3's 3.2 sf notch, 1.8 ft at the base, facing facet-1
    // across the chord), or strand a thin flap of one facet along
    // the eave against another (Miramar: 2.1 sf of facet-1 against
    // facet-4). None of these are roof features a report should
    // draw; each is folded into the facet it protrudes into (or, for
    // a notch, absorbed by its owner across the seam it faces).
    // A chord between two of a facet's own vertices splits its ring
    // into two sub-rings; the smaller part is a fold candidate only
    // when it is small (1.5–60 sf, at most 12% of the facet), thin
    // (mean width 2·area/perimeter at most 2.3 ft) and elongated
    // (outer chain at least 2.5× the chord), AND its allegiance is
    // unambiguous from what borders it:
    // - protrusion: the outer chain borders ONE other facet along
    //   at least 85% of its length (every other facet at most 5%)
    //   and the chord borders almost nothing — the part is that
    //   facet's territory in all but assignment;
    // - flap: like a protrusion but the chain runs partly along the
    //   outline, so the one bordering facet needs only 40% (still
    //   unique), and the part must be very thin (mean width at most
    //   0.6 ft) and tiny (at most 5 sf);
    // - notch: the part lies OUTSIDE its owner (the sub-ring's
    //   signed area opposes the ring's), its outer chain borders
    //   nothing (at least 85% open) and the chord it would close
    //   along borders ONE other facet at least 85% — the owner
    //   absorbs it and the chord becomes a clean shared seam.
    // Calibrated against all five validation houses: the three
    // Miramar defects above are the only parts that qualify. Annel's
    // facet corners (mixed borders, mean width above 1.2 ft),
    // Maria's facet-5 strip (69% single border — under the 85%
    // protrusion bar — and 7.3 sf, over the 5 sf flap cap), and the
    // lobes every hip facet legitimately owns at its corners all
    // fail at least one test. Folds are
    // drawing-only, one at a time with a fresh scan after each, and
    // every fold is reverted if it breaks the tiling invariants.
    const signedRingArea = (ring: Ring) => {
      let area = 0;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]!;
        const b = ring[(i + 1) % ring.length]!;
        area += a[0] * b[1] - b[0] * a[1];
      }
      return area / 2;
    };
    const segmentsCross = (a: Ring[number], b: Ring[number], c: Ring[number], d: Ring[number]) => {
      const orient = (p: Ring[number], q: Ring[number], r: Ring[number]) =>
        (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
      return orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0;
    };
    const openRingSimple = (ring: Ring) => {
      const n = ring.length;
      for (let i = 0; i < n; i++)
        for (let j = i + 1; j < n; j++) {
          if (j === i + 1 || (i === 0 && j === n - 1)) continue;
          if (segmentsCross(ring[i]!, ring[(i + 1) % n]!, ring[j]!, ring[(j + 1) % n]!))
            return false;
        }
      return true;
    };
    // Bordered length of a chain (consecutive point pairs, no
    // closing edge) against every other facet's ring, sampled: a
    // sample counts for the facet whose edge passes within 0.08 ft —
    // the same order as the seam offsets the partition leaves
    // between two rings tracing one seam (the 0.04 ft lens along
    // Miramar's facet-1/facet-3 seam must still read as bordered).
    const chainBorder = (chain: Ring, selfIndex: number, ringsNow: Ring[]) => {
      const shares = new Map<number, number>();
      let unbordered = 0;
      let total = 0;
      for (let e = 0; e < chain.length - 1; e++) {
        const a = chain[e]!;
        const b = chain[e + 1]!;
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (length < 1e-9) continue;
        const steps = Math.max(1, Math.ceil(length / 0.25));
        for (let s = 0; s < steps; s++) {
          const t = (s + 0.5) / steps;
          const px = a[0] + (b[0] - a[0]) * t;
          const pz = a[1] + (b[1] - a[1]) * t;
          total += length / steps;
          let bestDist = Infinity;
          let bestFacet = -1;
          ringsNow.forEach((ring, facetIndex) => {
            if (facetIndex === selfIndex) return;
            for (let j = 0; j < ring.length - 1; j++) {
              const c = ring[j]!;
              const d = ring[j + 1]!;
              const dx = d[0] - c[0];
              const dz = d[1] - c[1];
              const lenSq = dx * dx + dz * dz;
              let u = lenSq === 0 ? 0 : ((px - c[0]) * dx + (pz - c[1]) * dz) / lenSq;
              u = Math.max(0, Math.min(1, u));
              const dist = Math.hypot(px - (c[0] + u * dx), pz - (c[1] + u * dz));
              if (dist < bestDist) {
                bestDist = dist;
                bestFacet = facetIndex;
              }
            }
          });
          if (bestFacet >= 0 && bestDist <= 0.08)
            shares.set(bestFacet, (shares.get(bestFacet) ?? 0) + length / steps);
          else unbordered += length / steps;
        }
      }
      return { shares, unbordered, total };
    };

    type FoldCandidate = {
      facet: number;
      recipient: number; // -1: notch absorbed by its owner
      ownerPoints: LocalPoint[];
      sliverClosed: Ring;
      sliverArea: number;
      chordLength: number;
    };
    const findFold = (ringsNow: Ring[]): FoldCandidate | null => {
      let best: FoldCandidate | null = null;
      consolidated.forEach((entry, facetIndex) => {
        const pts = entry.points;
        const n = pts.length;
        if (n < 4) return;
        const ring: Ring = pts.map((p) => [p.x, p.z] as [number, number]);
        const totalSigned = signedRingArea(ring);
        const totalArea = Math.abs(totalSigned);
        if (totalArea < 1e-6) return;
        for (let a = 0; a < n; a++)
          for (let b = a + 2; b < n; b++) {
            if (a === 0 && b === n - 1) continue;
            const sub1 = pts.slice(a, b + 1);
            const sub2 = [...pts.slice(b), ...pts.slice(0, a + 1)];
            if (sub1.length < 3 || sub2.length < 3) continue;
            const ring1: Ring = sub1.map((p) => [p.x, p.z] as [number, number]);
            const ring2: Ring = sub2.map((p) => [p.x, p.z] as [number, number]);
            if (!openRingSimple(ring1) || !openRingSimple(ring2)) continue;
            const signed1 = signedRingArea(ring1);
            const signed2 = signedRingArea(ring2);
            // The two sub-rings share the chord in opposite
            // directions, so their signed areas must sum to the
            // ring's; a chord that leaves the polygon breaks this.
            if (Math.abs(signed1 + signed2 - totalSigned) > Math.max(0.5, totalArea * 0.02))
              continue;
            const smallIsFirst = Math.abs(signed1) <= Math.abs(signed2);
            const smallPts = smallIsFirst ? sub1 : sub2;
            const largePts = smallIsFirst ? sub2 : sub1;
            const smallRing = smallIsFirst ? ring1 : ring2;
            const smallSigned = smallIsFirst ? signed1 : signed2;
            const sliverArea = Math.abs(smallSigned);
            if (sliverArea < 1.5 || sliverArea > 60 || sliverArea > totalArea * 0.12) continue;
            let perimeter = 0;
            for (let s = 0; s < smallRing.length; s++) {
              const p = smallRing[s]!;
              const q = smallRing[(s + 1) % smallRing.length]!;
              perimeter += Math.hypot(q[0] - p[0], q[1] - p[1]);
            }
            const chordLength = Math.hypot(pts[a]!.x - pts[b]!.x, pts[a]!.z - pts[b]!.z);
            const chainLength = perimeter - chordLength;
            if (chordLength < 1e-6 || chainLength < 2.5 * chordLength) continue;
            if (perimeter <= 0 || (2 * sliverArea) / perimeter > 2.3) continue;
            const notch = Math.sign(smallSigned) !== Math.sign(totalSigned);
            const outer = chainBorder(smallRing, facetIndex, ringsNow);
            const chord = chainBorder([ring[a]!, ring[b]!], facetIndex, ringsNow);
            const chordBordered = chord.total - chord.unbordered;
            const ranked = [...outer.shares.entries()].sort((x, y) => y[1] - x[1]);
            const topFacet = ranked[0]?.[0] ?? -1;
            const topShare = outer.total > 0 ? (ranked[0]?.[1] ?? 0) / outer.total : 0;
            const secondShare = outer.total > 0 ? (ranked[1]?.[1] ?? 0) / outer.total : 0;
            let recipient = -2;
            if (notch) {
              const chordTop = [...chord.shares.entries()].sort((x, y) => y[1] - x[1])[0];
              if (
                outer.total > 0 &&
                outer.unbordered / outer.total >= 0.85 &&
                chordTop &&
                chord.total > 0 &&
                chordTop[1] / chord.total >= 0.85
              )
                recipient = -1;
            } else if (
              topShare >= 0.85 &&
              secondShare <= 0.05 &&
              chordBordered <= 0.15 * Math.max(chord.total, 1e-9)
            )
              recipient = topFacet;
            else if (
              topShare >= 0.4 &&
              secondShare <= 0.05 &&
              chordBordered <= 0.15 * Math.max(chord.total, 1e-9) &&
              (2 * sliverArea) / perimeter <= 0.6 &&
              sliverArea <= 5
            )
              recipient = topFacet;
            if (recipient === -2 || recipient === facetIndex) continue;
            if (
              best &&
              (sliverArea < best.sliverArea ||
                (sliverArea === best.sliverArea && chordLength >= best.chordLength))
            )
              continue;
            best = {
              facet: facetIndex,
              recipient,
              ownerPoints: largePts,
              sliverClosed: [...smallRing, smallRing[0]!],
              sliverArea,
              chordLength,
            };
          }
      });
      return best;
    };
    for (let foldCount = 0; foldCount < 6; foldCount++) {
      const ringsNow = consolidated.map((entry) => closedRing(entry.points));
      const candidate = findFold(ringsNow);
      if (!candidate) break;
      const snapshot = consolidated.map((entry) => entry.points);
      const owner = consolidated[candidate.facet]!;
      owner.points = candidate.ownerPoints;
      let applied = owner.points.length >= 3;
      if (applied && candidate.recipient >= 0) {
        const recipient = consolidated[candidate.recipient]!;
        const recipientRing = closedRing(recipient.points);
        let unioned = polygonClipping.union([recipientRing], [candidate.sliverClosed]);
        if (unioned.length !== 1) {
          // A flap can run a hairline away from the facet it borders
          // (the two traces of the seam offset by a few hundredths
          // of a foot), leaving the union disjoint. Snap the
          // sliver's vertices onto the recipient's trace where they
          // lie within 0.12 ft of it and retry once; the snap moves
          // drawing points by less than the seam offset the service
          // itself leaves between facets.
          const snapped: Ring = candidate.sliverClosed.slice(0, -1).map(([x, z]) => {
            let bestDist = Infinity;
            let bestPoint: [number, number] = [x, z];
            for (let j = 0; j < recipientRing.length - 1; j++) {
              const c = recipientRing[j]!;
              const d = recipientRing[j + 1]!;
              const dx = d[0] - c[0];
              const dz = d[1] - c[1];
              const lenSq = dx * dx + dz * dz;
              let u = lenSq === 0 ? 0 : ((x - c[0]) * dx + (z - c[1]) * dz) / lenSq;
              u = Math.max(0, Math.min(1, u));
              const px = c[0] + u * dx;
              const pz = c[1] + u * dz;
              const dist = Math.hypot(x - px, z - pz);
              if (dist < bestDist) {
                bestDist = dist;
                bestPoint = [px, pz];
              }
            }
            return bestDist <= 0.12 ? bestPoint : ([x, z] as [number, number]);
          });
          snapped.push(snapped[0]!);
          const retry = polygonClipping.union([recipientRing], [snapped]);
          if (retry.length === 1) unioned = retry;
        }
        const expected = ringAreaAbs(recipientRing) + candidate.sliverArea;
        const onlyPoly = unioned.length === 1 ? unioned[0] : undefined;
        // The union can keep the sub-visible seam lens between the
        // two rings as a pinhole inner ring (Miramar's wedge fold:
        // 0.5 sf where the two traces of one seam diverge by ~0.04
        // ft). The recipient's new ring is the outer ring, which
        // absorbs the lens — the same hairline the renderer's
        // underlay hides. A union with a real hole (beyond the area
        // tolerance) is not a legal fold and is rejected below.
        let onlyRing: Ring | undefined;
        if (onlyPoly && onlyPoly.length >= 1) {
          const byArea = [...onlyPoly].sort((x, y) => ringAreaAbs(y) - ringAreaAbs(x));
          const holeArea = byArea.slice(1).reduce((sum, ring) => sum + ringAreaAbs(ring), 0);
          if (holeArea <= Math.max(1, expected * 0.02)) onlyRing = byArea[0];
        }
        const filled =
          onlyRing && onlyRing.length >= 4
            ? dedupeRing(
                onlyRing.slice(0, -1).map(([x, z]) => ({
                  x,
                  z,
                  // The recipient's new ring must lie on the
                  // recipient's OWN fitted plane: the global
                  // elevation lookup hands the gained vertices the
                  // donor facet's elevations, and the refit after
                  // consolidation would tilt the recipient's plane
                  // toward the donor's (Miramar's 2 sf flap dragged
                  // facet-4 from 4.27/12 to 3.93/12). The re-level
                  // step puts every vertex on the refit plane
                  // anyway, so on-plane elevations change nothing
                  // else about the drawing.
                  elevation:
                    planeElevation(recipient.descriptor, x, z) ??
                    elevationAt(x, z, recipient.descriptor),
                })),
              )
            : [];
        if (
          filled.length < 3 ||
          Math.abs(ringAreaAbs(closedRing(filled)) - expected) > Math.max(1, expected * 0.02)
        )
          applied = false;
        else recipient.points = filled;
      }
      if (applied) {
        const ownerArea = ringAreaAbs(closedRing(owner.points));
        const facetArea = ringAreaAbs(ringsNow[candidate.facet]!);
        const expectedOwner =
          candidate.recipient >= 0
            ? facetArea - candidate.sliverArea
            : facetArea + candidate.sliverArea;
        if (Math.abs(ownerArea - expectedOwner) > Math.max(1, expectedOwner * 0.02))
          applied = false;
      }
      if (applied && hasTripleSharedEdge(consolidated.map((entry) => closedRing(entry.points))))
        applied = false;
      if (!applied) {
        consolidated.forEach((entry, index) => {
          entry.points = snapshot[index]!;
        });
        break;
      }
    }

    // W7: same baseline rule as the post-merge check above — a
    // sampling-triple the input rings already carried is the
    // service's geometry, not a fold's doing; the per-fold check
    // already reverts any fold that creates one.
    if (
      !baselineTripleSharedEdge &&
      hasTripleSharedEdge(consolidated.map((entry) => closedRing(entry.points)))
    )
      throw new Error("Consolidation produced a triple-shared edge");

    const consolidatedPoints = consolidated.map((entry) => entry.points);
    const consolidatedProjected = consolidated.map((entry) => projected[entry.descriptor]!);
    facetsPoints.length = 0;
    facetsPoints.push(...consolidatedPoints);
    projected.length = 0;
    projected.push(...consolidatedProjected);
    facetPlanes.length = 0;
    facetsPoints.forEach((points) => facetPlanes.push(fitPlane(points)));
  } catch {
    // Consolidation is cosmetic; the unconsolidated facets still
    // convert and measure correctly.
  }

  // --- Curved cone facets: redraw the turret as its rim circle ---
  // The service's ring for a cone facet is its tiling REGION — the
  // territory the cone's label won in the DSM labelling — not the
  // turret. On Miramar 3062 the shipped facet-11 ring runs from
  // r=1.2 m (a chord dipping toward the centre) to r=5.3 m (a claim
  // fragment east of the turret, over the main slope) around a
  // fitted rim of r=2.33 m: drawn as-is the turret's circle never
  // appears, the fragment reads as a phantom triangle on the main
  // roof, and the planar facet whose territory overlaps the disc
  // (facet-10) draws as a rectangle floating on the cone. The
  // measurement is not in the ring — the service credits the cone
  // its true curved area from the descriptor — so the DRAWING is
  // re-tiled here, after consolidation (whose calibrated folds must
  // see the geometry they were tuned on), inside the tiling union:
  // the cone facet becomes the rim disc (a 64-gon; at turret radii
  // its chords sit millimetres off the true circle, so the sketch
  // reads as a circle — the drawing model has no arc primitive),
  // neighbours give up the disc territory they held, and the cone's
  // old territory outside the disc goes to the neighbours it
  // borders, longest border first (the service's remainder rule).
  // Any step that cannot keep the tiling exact abandons the redraw
  // for that cone and keeps the service's ring as shipped.
  for (let ci = 0; ci < facetsPoints.length; ci++) {
    const curved = projected[ci]?.facet.curved;
    if (!curved || curved.kind !== "cone") continue;
    if (curved.centre_lat === undefined || curved.centre_lon === undefined) continue;
    const rimM = curved.rim_radius_m;
    if (!rimM || rimM < 0.5) continue;
    const snapshot = facetsPoints.map((points) => points.map((p) => ({ ...p })));
    const restore = () => {
      facetsPoints.length = 0;
      facetsPoints.push(...snapshot);
    };
    try {
      type RingFt = [number, number][];
      const closedOf = (points: LocalPoint[]): RingFt => {
        const ring = points.map((p) => [p.x, p.z] as [number, number]);
        const first = ring[0];
        return first ? [...ring, first] : ring;
      };
      const areaOf = (ring: RingFt) => {
        let area = 0;
        for (let i = 0; i < ring.length - 1; i++) {
          const a = ring[i]!;
          const b = ring[i + 1]!;
          area += a[0] * b[1] - b[0] * a[1];
        }
        return Math.abs(area) / 2;
      };
      // Length of chain (open ring) that runs along target's border,
      // sampled — the border test the fold pass uses, restated for
      // this scope.
      const borderLength = (chain: RingFt, target: RingFt) => {
        let bordered = 0;
        for (let e = 0; e < chain.length - 1; e++) {
          const a = chain[e]!;
          const b = chain[e + 1]!;
          const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
          if (length < 1e-9) continue;
          const steps = Math.max(1, Math.ceil(length / 0.25));
          for (let s = 0; s < steps; s++) {
            const t = (s + 0.5) / steps;
            const px = a[0] + (b[0] - a[0]) * t;
            const pz = a[1] + (b[1] - a[1]) * t;
            let best = Infinity;
            for (let j = 0; j < target.length - 1; j++) {
              const c = target[j]!;
              const d = target[j + 1]!;
              const dx = d[0] - c[0];
              const dz = d[1] - c[1];
              const lenSq = dx * dx + dz * dz;
              let u = lenSq === 0 ? 0 : ((px - c[0]) * dx + (pz - c[1]) * dz) / lenSq;
              u = Math.max(0, Math.min(1, u));
              best = Math.min(best, Math.hypot(px - (c[0] + u * dx), pz - (c[1] + u * dz)));
            }
            if (best <= 0.08) bordered += length / steps;
          }
        }
        return bordered;
      };
      const centre = {
        x: (curved.centre_lon - originLon) * longitudeScale * FEET_PER_METER,
        z: (originLat - curved.centre_lat) * METERS_PER_LAT_DEGREE * FEET_PER_METER,
      };
      const rimFt = rimM * FEET_PER_METER;
      const slope = curved.slope ?? 0;
      const own = facetsPoints[ci]!;
      // The cone's surface from its own emitted vertices:
      // elevation = apex - slope * r, apex by least squares.
      let apex = 0;
      for (const p of own) apex += p.elevation + slope * Math.hypot(p.x - centre.x, p.z - centre.z);
      apex = own.length ? apex / own.length : 0;
      const coneElevation = (x: number, z: number) =>
        apex - slope * Math.hypot(x - centre.x, z - centre.z);
      const DISC_SEGMENTS = 64;
      const disc: RingFt = [];
      for (let k = 0; k < DISC_SEGMENTS; k++) {
        const t = (k / DISC_SEGMENTS) * Math.PI * 2;
        disc.push([centre.x + rimFt * Math.cos(t), centre.z + rimFt * Math.sin(t)]);
      }
      disc.push(disc[0]!);
      const discArea = Math.PI * rimFt * rimFt;
      const currentRings = facetsPoints.map((points) => closedOf(points));
      const areaBefore = currentRings.reduce((sum, ring) => sum + areaOf(ring), 0);
      const unionAll = polygonClipping.union(
        [currentRings[0]!],
        ...currentRings.slice(1).map((ring) => [ring]),
      );
      const clipped = polygonClipping.intersection([disc], unionAll);
      let coneRing: RingFt | null = null;
      let coneRingArea = 0;
      for (const poly of clipped) {
        const outer = poly[0];
        if (!outer) continue;
        const holeArea = poly.slice(1).reduce((sum, ring) => sum + areaOf(ring), 0);
        const outerArea = areaOf(outer);
        if (holeArea > Math.max(1, outerArea * 0.02)) continue;
        if (outerArea > coneRingArea) {
          coneRing = outer;
          coneRingArea = outerArea;
        }
      }
      if (!coneRing || coneRingArea < 0.6 * discArea) {
        restore();
        continue;
      }
      // Neighbours give up the disc territory they held.
      let aborted = false;
      const newRings: (RingFt | null)[] = currentRings.map((ring, j) => {
        if (j === ci) return coneRing;
        const diff = polygonClipping.difference([ring], [[coneRing!]]);
        if (diff.length === 0) return null; // fully inside the disc: not ours to erase
        let largest: RingFt | null = null;
        let largestArea = 0;
        let keptArea = 0;
        for (const poly of diff) {
          const outer = poly[0];
          if (!outer) continue;
          const holeArea = poly.slice(1).reduce((sum, r) => sum + areaOf(r), 0);
          if (holeArea > Math.max(1, areaOf(outer) * 0.02)) return null;
          keptArea += areaOf(outer);
          if (areaOf(outer) > largestArea) {
            largestArea = areaOf(outer);
            largest = outer;
          }
        }
        if (!largest) return null;
        // A neighbour split into real parts by the disc is not a
        // redraw this step can prove; abandon the cone instead.
        if (keptArea - largestArea > Math.max(1, areaOf(ring) * 0.02)) return null;
        return largest;
      });
      if (newRings.some((ring) => ring === null)) {
        restore();
        continue;
      }
      // The cone's old territory outside the disc (the claim
      // fragment) goes to the neighbours it borders.
      const wedge = polygonClipping.difference([currentRings[ci]!], [[coneRing]]);
      for (const part of wedge) {
        const outer = part[0];
        if (!outer) continue;
        const holeArea = part.slice(1).reduce((sum, r) => sum + areaOf(r), 0);
        const partArea = areaOf(outer);
        if (partArea < 0.05) continue; // hairline residue of the boolean ops
        if (holeArea > Math.max(1, partArea * 0.02)) {
          aborted = true;
          break;
        }
        const candidates = newRings
          .map((ring, j) => ({
            j,
            shared: j === ci || !ring ? 0 : borderLength(outer, ring),
          }))
          .filter((candidate) => candidate.shared >= 0.5)
          .sort((a, b) => b.shared - a.shared);
        let placed = false;
        for (const { j } of candidates) {
          const target = newRings[j]!;
          const unioned = polygonClipping.union([target], [outer]);
          if (unioned.length !== 1) continue;
          const onlyPoly = unioned[0]!;
          const onlyRing = onlyPoly.length === 1 ? onlyPoly[0] : undefined;
          if (!onlyRing) continue;
          const expected = areaOf(target) + partArea;
          if (Math.abs(areaOf(onlyRing) - expected) > Math.max(1, expected * 0.02)) continue;
          newRings[j] = onlyRing;
          placed = true;
          break;
        }
        if (!placed) {
          aborted = true;
          break;
        }
      }
      if (aborted) {
        restore();
        continue;
      }
      const changed: number[] = [];
      for (let j = 0; j < newRings.length; j++) {
        const ring = newRings[j]!;
        if (ring === currentRings[j]) continue;
        const deduped: LocalPoint[] = [];
        for (const [x, z] of ring.slice(0, -1)) {
          const previous = deduped[deduped.length - 1];
          if (previous && Math.hypot(x - previous.x, z - previous.z) <= 0.01) continue;
          deduped.push({
            x,
            z,
            elevation: j === ci ? coneElevation(x, z) : (planeElevation(j, x, z) ?? 0),
          });
        }
        if (
          deduped.length > 1 &&
          Math.hypot(
            deduped[0]!.x - deduped[deduped.length - 1]!.x,
            deduped[0]!.z - deduped[deduped.length - 1]!.z,
          ) <= 0.01
        )
          deduped.pop();
        if (deduped.length < 3) {
          aborted = true;
          break;
        }
        facetsPoints[j] = deduped;
        changed.push(j);
      }
      if (aborted || changed.length === 0) {
        restore();
        continue;
      }
      const areaAfter = facetsPoints.reduce((sum, points) => sum + areaOf(closedOf(points)), 0);
      if (Math.abs(areaAfter - areaBefore) > Math.max(2, areaBefore * 0.015)) {
        restore();
        continue;
      }
      for (const j of changed) facetPlanes[j] = fitPlane(facetsPoints[j]!);
    } catch {
      restore();
    }
  }

  // --- Eave correction: trim the tiling to the outline the
  // service re-measured against the point-supported roof edge ---
  // The shipped outline is an area-matched uniform offset of the
  // footprint: right on average, wrong chain by chain — on
  // Miramar 3062 the north chain hangs ~1 m past the last
  // on-plane point toward the trees and the facet-2 west chain
  // ~1.1 m across the pool enclosure, while other chains stop
  // short of the surface they border. When the service emits its
  // correction (lidar.drawing_outline_latlon, computed from the
  // point cloud on the shipped tiling — the measurement pipeline
  // itself is never re-run on it, its arbitration is calibrated
  // on the uncorrected outline), the drawing is trimmed to it:
  // every facet keeps its plane and its interior seams; only the
  // boundary strip between the two outlines is cut away (or the
  // facet extended to it). Any inconsistency — an outline whose
  // area disagrees grossly with the tiling's, a facet that would
  // vanish or lose most of its ground — abandons the trim and
  // keeps the shipped tiling whole.
  const correctedOutlineLatLon = result.lidar?.drawing_outline_latlon;
  if (correctedOutlineLatLon && correctedOutlineLatLon.length >= 4) {
    try {
      type RingFt = [number, number][];
      const areaOf = (ring: RingFt) => {
        let area = 0;
        for (let i = 0; i < ring.length - 1; i++) {
          const a = ring[i]!;
          const b = ring[i + 1]!;
          area += a[0] * b[1] - b[0] * a[1];
        }
        return Math.abs(area) / 2;
      };
      const closedOf = (points: LocalPoint[]): RingFt => {
        const ring = points.map((p) => [p.x, p.z] as [number, number]);
        const first = ring[0];
        return first ? [...ring, first] : ring;
      };
      const outlineRing: RingFt = correctedOutlineLatLon.map(([lat, lon]) => [
        (lon - originLon) * longitudeScale * FEET_PER_METER,
        (originLat - lat) * METERS_PER_LAT_DEGREE * FEET_PER_METER,
      ]);
      const oFirst = outlineRing[0]!;
      const oLast = outlineRing[outlineRing.length - 1]!;
      if (oFirst[0] !== oLast[0] || oFirst[1] !== oLast[1]) outlineRing.push(oFirst);
      const outlineArea = areaOf(outlineRing);
      const currentRings = facetsPoints.map((points) => closedOf(points));
      const tilingArea = currentRings.reduce((sum, ring) => sum + areaOf(ring), 0);
      if (outlineArea > 0 && Math.abs(outlineArea - tilingArea) <= 0.12 * tilingArea) {
        let aborted = false;
        const trimmedPoints: LocalPoint[][] = [];
        const trimChanged: boolean[] = [];
        for (let j = 0; j < facetsPoints.length && !aborted; j++) {
          const ring = currentRings[j]!;
          const ringArea = areaOf(ring);
          const parts = polygonClipping.intersection([ring], [[outlineRing]]);
          if (parts.length === 0) {
            aborted = true;
            break;
          }
          let best: RingFt | null = null;
          let bestArea = 0;
          for (const part of parts) {
            if (part.length !== 1) {
              aborted = true;
              break;
            }
            const partArea = areaOf(part[0]!);
            if (partArea > bestArea) {
              bestArea = partArea;
              best = part[0]!;
            }
          }
          if (aborted || !best) {
            aborted = true;
            break;
          }
          if (bestArea < 0.4 * ringArea && ringArea >= 25) {
            aborted = true;
            break;
          }
          const deduped: LocalPoint[] = [];
          for (const [x, z] of best.slice(0, -1)) {
            const previous = deduped[deduped.length - 1];
            if (previous && Math.hypot(x - previous.x, z - previous.z) <= 0.01) continue;
            deduped.push({ x, z, elevation: planeElevation(j, x, z) ?? 0 });
          }
          if (
            deduped.length > 1 &&
            Math.hypot(
              deduped[0]!.x - deduped[deduped.length - 1]!.x,
              deduped[0]!.z - deduped[deduped.length - 1]!.z,
            ) <= 0.01
          )
            deduped.pop();
          if (deduped.length < 3) {
            aborted = true;
            break;
          }
          trimmedPoints.push(deduped);
          trimChanged.push(
            Math.abs(bestArea - ringArea) > 0.05 || best.length !== ring.length,
          );
        }
        if (!aborted && trimmedPoints.length === facetsPoints.length) {
          for (let j = 0; j < facetsPoints.length; j++) {
            if (trimChanged[j]) {
              facetsPoints[j] = trimmedPoints[j]!;
              facetPlanes[j] = fitPlane(facetsPoints[j]!);
            }
          }
        }
      }
    } catch {
      // Keep the shipped tiling whole.
    }
  }

  // Re-level every vertex on its facet's fitted plane at its (snapped)
  // position, so vertices stay exactly coplanar after snapping.
  const leveledElevations: number[][] = facetsPoints.map((points, index) =>
    points.map((point) => planeElevation(index, point.x, point.z) ?? point.elevation),
  );

  // Even with junction vertices conflated at the service, a facet's
  // edge can still cross a neighbour's by a sliver in this frame, and
  // measureDrawing rejects plan overlaps above 0.1 sf. Enforce the
  // invariant here, in the frame it is checked in: largest facet
  // first, each later facet's ring is trimmed against the rings
  // already accepted when they overlap by more than a sliver. The
  // trim never amputates: when a subtraction would split the facet
  // and discard real territory (a neighbour's boundary weaving across
  // a narrow neck of this facet), it falls back to subtracting only
  // the overlap region itself, and if that would amputate too, the
  // ring is left as it is rather than silently losing area.
  // A facet the trim cannot save is dropped, not left overlapping:
  // when the ground it still keeps outside the accepted rings is a
  // sliver (under 25 sq ft, or under 35% of the facet — the service's
  // own duplicate rule from its fitter), the facet is a duplicate of
  // the larger facet that already claims its ground, and keeping it
  // would fail the whole drawing. Miramar shipped exactly this: a
  // drawing_ready payload whose facet-7 ring lies entirely inside
  // facet-1 (558.7 sq ft), so no subtraction can keep any of it.
  // Drawing-ready geometry enters this pass only when it still needs
  // it: its overlaps in this frame are normally already under the
  // service's repair threshold, and trimming exact tilings is what
  // produced junction spikes — so an exact tiling never enters the
  // loop at all, and a tiling with a real overlap is repaired
  // instead of failing the measurement.
  {
    const ringOf = (points: LocalPoint[]) => {
      const ring = points.map((p) => [p.x, p.z] as [number, number]);
      const first = ring[0];
      return first ? [...ring, first] : ring;
    };
    const ringArea = (r: [number, number][]) => {
      let area = 0;
      for (let i = 0; i < r.length; i++) {
        const a = r[i]!;
        const b = r[(i + 1) % r.length]!;
        area += a[0] * b[1] - b[0] * a[1];
      }
      return Math.abs(area) / 2;
    };
    const overlapArea = (a: [number, number][], b: [number, number][]) =>
      polygonClipping
        .intersection([[a]], [[b]])
        .reduce((sum: number, poly: [number, number][][]) => sum + ringArea(poly[0] ?? []), 0);
    const needsTrim =
      !drawingReady ||
      facetsPoints.some((points, index) =>
        facetsPoints.some(
          (other, otherIndex) =>
            otherIndex > index && overlapArea(ringOf(points), ringOf(other)) > 0.1,
        ),
      );
    if (needsTrim) {
      const order = facetsPoints
        .map((points, index) => ({ index, area: ringArea(ringOf(points)) }))
        .sort((a, b) => b.area - a.area);
      const acceptedRings: [number, number][][] = [];
      const dropped: number[] = [];
      for (const { index } of order) {
        const points = facetsPoints[index] ?? [];
        let ring = ringOf(points);
        const originalArea = ringArea(ring);
        let changed = false;
        for (const accepted of acceptedRings) {
          const intersection: [number, number][][][] = polygonClipping.intersection(
            [[ring]],
            [[accepted]],
          );
          const overlap = intersection.reduce(
            (sum: number, poly: [number, number][][]) => sum + ringArea(poly[0] ?? []),
            0,
          );
          if (overlap <= 0.08) continue;
          // Choose a trimmed ring from a difference result, or nothing
          // when keeping only its largest piece would discard more than
          // a sliver of the facet.
          const chooseTrim = (parts: [number, number][][][]) => {
            let largest: [number, number][] | undefined;
            let largestArea = 0;
            let totalArea = 0;
            for (const part of parts) {
              const outer = part[0];
              if (!outer) continue;
              const area = ringArea(outer);
              totalArea += area;
              if (area > largestArea) {
                largestArea = area;
                largest = outer;
              }
            }
            if (!largest || totalArea - largestArea > 0.02 * originalArea) return undefined;
            return largest;
          };
          let trimmed = chooseTrim(polygonClipping.difference([[ring]], [[accepted]]));
          if (!trimmed) trimmed = chooseTrim(polygonClipping.difference([[ring]], intersection));
          if (!trimmed) continue;
          ring = trimmed;
          changed = true;
        }
        // The trim could not remove every overlap: measure the ground
        // the final ring still shares with the accepted rings. When
        // what is left outside them is a duplicate sliver, drop the
        // facet — its territory already belongs to a larger facet —
        // instead of shipping a drawing measureDrawing must reject.
        const remainingOverlap = acceptedRings.reduce(
          (sum, accepted) => sum + overlapArea(ring, accepted),
          0,
        );
        const remainder = ringArea(ring) - remainingOverlap;
        if (remainingOverlap > 0.1 && (remainder < 25 || remainder < 0.35 * originalArea)) {
          dropped.push(index);
          console.warn(
            `Dropping ${projected[index]?.facet.id ?? `facet ${index}`} from the drawing: ` +
              `only ${remainder.toFixed(1)} sq ft of its ${originalArea.toFixed(1)} sq ft ` +
              `lies outside larger facets.`,
          );
          continue;
        }
        acceptedRings.push(ring);
        if (changed) {
          const trimmed = ring.slice(0, -1).map(([x, z]) => ({
            x,
            z,
            elevation: planeElevation(index, x, z) ?? 0,
          }));
          if (trimmed.length >= 3) {
            facetsPoints[index] = trimmed;
            leveledElevations[index] = trimmed.map((point) => point.elevation);
          }
        }
      }
      // Remove dropped facets from every parallel array so the
      // T-junction, classification and plane-building steps below
      // keep one index per facet.
      for (const index of [...dropped].sort((a, b) => b - a)) {
        facetsPoints.splice(index, 1);
        projected.splice(index, 1);
        leveledElevations.splice(index, 1);
        facetPlanes.splice(index, 1);
      }
    }
  }

  // Split rings at T-junctions. A tiling has them wherever a small
  // facet's corner lands in the middle of a neighbour's long seam:
  // one side carries the corner as a vertex, the other side runs
  // straight past it. measureDrawing pairs shared segments by their
  // endpoints, so an unsplit seam cannot pair — it is counted twice
  // (once per side) and classified independently per side, which
  // doubled Miramar's drawing-side hip/valley totals. Inserting the
  // corner vertex into the straight side gives both sides the same
  // segmentation; classification and reconciliation below then see
  // matched pairs.
  {
    const T_TOLERANCE_FT = 0.05;
    const planDistance = (a: PlanVertex, b: PlanVertex) => Math.hypot(a.x - b.x, a.z - b.z);
    for (let i = 0; i < facetsPoints.length; i++) {
      const ring = facetsPoints[i]!;
      const elevations = leveledElevations[i]!;
      const rebuilt: PlanVertex[] = [];
      const rebuiltElevations: number[] = [];
      for (let s = 0; s < ring.length; s++) {
        const a = ring[s]!;
        const b = ring[(s + 1) % ring.length]!;
        rebuilt.push(a);
        rebuiltElevations.push(elevations[s]!);
        const hits: { t: number; point: PlanVertex; elevation: number }[] = [];
        for (let j = 0; j < facetsPoints.length; j++) {
          if (j === i) continue;
          const other = facetsPoints[j]!;
          for (let k = 0; k < other.length; k++) {
            const v = other[k]!;
            if (planDistance(v, a) <= T_TOLERANCE_FT || planDistance(v, b) <= T_TOLERANCE_FT)
              continue;
            // A neighbour vertex landing within 0.1 ft of ANY of the
            // host ring's own vertices is the same physical junction
            // the host already carries (partition corners can smear
            // over ~0.07 ft): inserting it would saw the host's
            // corner into a self-crossing zigzag (Miramar facet-5).
            // The seam still pairs in measureDrawing — the existing
            // corner is within its plan tolerance of the neighbour's.
            if (ring.some((w) => planDistance(v, w) <= 0.1)) continue;
            const dx = b.x - a.x;
            const dz = b.z - a.z;
            const lengthSq = dx * dx + dz * dz;
            if (lengthSq <= 1e-12) continue;
            const t = ((v.x - a.x) * dx + (v.z - a.z) * dz) / lengthSq;
            if (t <= 0 || t >= 1) continue;
            const px = a.x + t * dx;
            const pz = a.z + t * dz;
            if (Math.hypot(v.x - px, v.z - pz) > T_TOLERANCE_FT) continue;
            if (ring.some((w) => Math.hypot(px - w.x, pz - w.z) <= 0.1)) continue;
            // Insert the neighbour vertex's PROJECTION onto the host
            // segment, not the vertex itself: the vertex can sit up
            // to the tolerance off the segment, and inserting it
            // verbatim would bend the host edge into a thin wedge
            // overlapping the neighbour (measureDrawing rejects plan
            // overlaps over 0.1 sf). The projection keeps the host
            // ring exactly on its own geometry; the residual
            // endpoint mismatch against the neighbour's copy stays
            // within the plan matching tolerance. The elevation is
            // the HOST facet's plane at the projected point
            // (measureDrawing checks planarity to 0.02 ft; the two
            // planes disagree by centimetres at a junction, which is
            // exactly why shared-segment matching is done in plan).
            hits.push({
              t,
              point: { x: px, z: pz, elevation: 0 },
              elevation: planeElevation(i, px, pz) ?? v.elevation,
            });
          }
        }
        hits.sort((h1, h2) => h1.t - h2.t);
        // W7: never manufacture a triple-owned seam. A split is safe
        // only when every piece it creates has at most one owner
        // besides the host: the neighbour facet already owns the
        // piece through its edge into the split vertex, so a second
        // other facet carrying the same piece would hand it three
        // owners and measureDrawing must reject the drawing. That
        // is exactly what happened at 2875 NW 4th St: a sliver
        // face's corner sits 0.03 ft off the seam between two other
        // faces, and the sliver's own edge already runs along that
        // seam — splitting the seam at the corner's projection
        // aligned the endpoints and created the triple. Walk the
        // splits in order and keep only the ones whose piece stays
        // singly owned, then drop trailing splits while the closing
        // piece is triple-owned; the host edge keeps the safe splits
        // and stays whole where it would triple. A vertex on a seam
        // shared by exactly the host and its own facet still splits
        // as before (one other owner per piece).
        const splitOwners = (from: { x: number; z: number }, to: { x: number; z: number }) => {
          const owners = new Set<number>();
          for (let k = 0; k < facetsPoints.length; k++) {
            if (k === i) continue;
            const otherRing = facetsPoints[k]!;
            for (let m = 0; m < otherRing.length; m++) {
              const c = otherRing[m]!;
              const d = otherRing[(m + 1) % otherRing.length]!;
              const matches =
                (Math.hypot(from.x - c.x, from.z - c.z) <= T_TOLERANCE_FT &&
                  Math.hypot(to.x - d.x, to.z - d.z) <= T_TOLERANCE_FT) ||
                (Math.hypot(from.x - d.x, from.z - d.z) <= T_TOLERANCE_FT &&
                  Math.hypot(to.x - c.x, to.z - c.z) <= T_TOLERANCE_FT);
              if (matches) {
                owners.add(k);
                break;
              }
            }
          }
          return owners;
        };
        const safeHits: typeof hits = [];
        for (const hit of hits) {
          const prev = safeHits.length ? safeHits[safeHits.length - 1]!.point : a;
          if (planDistance(hit.point, prev) <= T_TOLERANCE_FT) continue;
          if (splitOwners(prev, hit.point).size >= 2) continue;
          safeHits.push(hit);
        }
        while (safeHits.length) {
          const last = safeHits[safeHits.length - 1]!.point;
          if (splitOwners(last, b).size < 2) break;
          safeHits.pop();
        }
        for (const hit of safeHits) {
          const last = rebuilt[rebuilt.length - 1]!;
          if (planDistance(hit.point, last) <= T_TOLERANCE_FT) continue;
          rebuilt.push({
            x: hit.point.x,
            z: hit.point.z,
            elevation: hit.elevation,
          });
          rebuiltElevations.push(hit.elevation);
        }
      }
      if (rebuilt.length > ring.length) {
        facetsPoints[i] = rebuilt;
        leveledElevations[i] = rebuiltElevations;
      }
    }
  }

  // Repair hairline spikes that hand a seam a third owner. The
  // service's tiling can carry a facet ring whose boundary dips to
  // the seam between two other facets and back — a spike whose tip
  // edge coincides exactly with that seam (2875 NW 4th St,
  // 2026-12-04: facet-1's ring runs out along the facet-2/facet-3
  // ridge and returns, a 0.2 sq ft excursion). Endpoint matching
  // then counts three distinct owners for the seam and
  // measureDrawing must reject the whole drawing, even though the
  // seam's genuine owners are exactly two: the pair whose interiors
  // lie on opposite sides of it. The third owner's claim is the
  // spike — its ring enters and leaves the seam from its own side —
  // so the repair cuts the spike's two seam vertices out of that
  // ring, joining its neighbours with the chord they already nearly
  // share. Guards keep the repair honest: an opposite-side pair
  // must exist, the intruder's side must duplicate another owner's
  // side, the removed excursion must be a hairline (at most 1 sq ft
  // — the genuine owners' excursions at 2875 measure 5+ sq ft), and
  // the cut ring must stay simple with at least three vertices.
  // Anything larger or stranger is left in place for
  // measureDrawing to reject loudly, exactly as before.
  {
    const SPIKE_TOLERANCE_FT = 0.05; // measureDrawing's plan endpoint tolerance
    const MAX_SPIKE_AREA_SQ_FT = 1;
    const spikeDistance = (a: LocalPoint, b: LocalPoint) => Math.hypot(a.x - b.x, a.z - b.z);
    const spikeSamePoint = (a: LocalPoint, b: LocalPoint) =>
      spikeDistance(a, b) <= SPIKE_TOLERANCE_FT;
    const spikeSameSegment = (a: LocalPoint, b: LocalPoint, c: LocalPoint, d: LocalPoint) =>
      (spikeSamePoint(a, c) && spikeSamePoint(b, d)) ||
      (spikeSamePoint(a, d) && spikeSamePoint(b, c));
    const spikeQuadArea = (quad: LocalPoint[]) => {
      let sum = 0;
      for (let i = 0; i < quad.length; i++) {
        const a = quad[i]!;
        const b = quad[(i + 1) % quad.length]!;
        sum += a.x * b.z - b.x * a.z;
      }
      return Math.abs(sum) / 2;
    };
    for (let pass = 0; pass < 8; pass++) {
      type SpikeOwner = { facet: number; index: number };
      const spikeSegments: { a: LocalPoint; b: LocalPoint; owners: SpikeOwner[] }[] = [];
      facetsPoints.forEach((points, facet) => {
        for (let i = 0; i < points.length; i++) {
          const a = points[i]!;
          const b = points[(i + 1) % points.length]!;
          if (spikeDistance(a, b) < 0.01) continue;
          const found = spikeSegments.find((s) => spikeSameSegment(a, b, s.a, s.b));
          if (found) {
            if (!found.owners.some((owner) => owner.facet === facet))
              found.owners.push({ facet, index: i });
          } else {
            spikeSegments.push({ a, b, owners: [{ facet, index: i }] });
          }
        }
      });
      const triple = spikeSegments.find((s) => s.owners.length >= 3);
      if (!triple) break;
      const sideOf = (facet: number) => {
        const points = facetsPoints[facet]!;
        const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
        const cz = points.reduce((sum, p) => sum + p.z, 0) / points.length;
        return (
          (triple.b.x - triple.a.x) * (cz - triple.a.z) -
          (triple.b.z - triple.a.z) * (cx - triple.a.x)
        );
      };
      const owners = triple.owners.map((owner) => ({ ...owner, side: sideOf(owner.facet) }));
      const hasPositive = owners.some((owner) => owner.side > 0);
      const hasNegative = owners.some((owner) => owner.side < 0);
      if (!hasPositive || !hasNegative) break;
      let repaired = false;
      for (const owner of owners) {
        // The intruder duplicates another owner's side; a side held
        // by exactly one owner is a genuine boundary claim.
        const sideSign = Math.sign(owner.side);
        if (sideSign === 0) continue;
        if (
          !owners.some((other) => other.facet !== owner.facet && Math.sign(other.side) === sideSign)
        )
          continue;
        const points = facetsPoints[owner.facet]!;
        const n = points.length;
        if (n < 5) continue; // cutting two vertices must leave a real ring
        const i = owner.index;
        const j = (i + 1) % n;
        const prev = points[(i - 1 + n) % n]!;
        const next = points[(i + 2) % n]!;
        if (spikeQuadArea([prev, points[i]!, points[j]!, next]) > MAX_SPIKE_AREA_SQ_FT) continue;
        const kept = points.filter((_, index) => index !== i && index !== j);
        if (kept.length < 3 || !ringIsSimple(kept)) continue;
        facetsPoints[owner.facet] = kept;
        leveledElevations[owner.facet] = (leveledElevations[owner.facet] ?? []).filter(
          (_, index) => index !== i && index !== j,
        );
        repaired = true;
        break;
      }
      if (!repaired) break;
    }
  }
  const minElevation = Math.min(...leveledElevations.flat());

  // --- Edge classification (mirrors the detection service's topology) ---
  const ADJACENCY_FT = 2.46; // 0.75 m buffer, same as the service
  type Pt2 = { x: number; z: number };
  const polygons: Pt2[][] = facetsPoints.map((points) => points.map((p) => ({ x: p.x, z: p.z })));
  const pointInPolygon = (pt: Pt2, poly: Pt2[]) => {
    let inside = false;
    for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
      const pa = poly[a] ?? { x: 0, z: 0 };
      const pb = poly[b] ?? { x: 0, z: 0 };
      if (
        pa.z > pt.z !== pb.z > pt.z &&
        pt.x < ((pb.x - pa.x) * (pt.z - pa.z)) / (pb.z - pa.z) + pa.x
      )
        inside = !inside;
    }
    return inside;
  };
  const distanceToPolygon = (pt: Pt2, poly: Pt2[]) => {
    if (pointInPolygon(pt, poly)) return 0;
    let best = Infinity;
    for (let a = 0; a < poly.length; a++) {
      const pa = poly[a] ?? { x: 0, z: 0 };
      const pb = poly[(a + 1) % poly.length] ?? pa;
      const dx = pb.x - pa.x;
      const dz = pb.z - pa.z;
      const lengthSq = dx * dx + dz * dz;
      const t =
        lengthSq <= 1e-12
          ? 0
          : Math.max(0, Math.min(1, ((pt.x - pa.x) * dx + (pt.z - pa.z) * dz) / lengthSq));
      best = Math.min(best, Math.hypot(pt.x - (pa.x + t * dx), pt.z - (pa.z + t * dz)));
    }
    return best;
  };
  const sharedFraction = (p: Pt2, q: Pt2, poly: Pt2[]) => {
    const length = Math.hypot(q.x - p.x, q.z - p.z);
    const steps = Math.max(2, Math.ceil(length / 0.5) + 1);
    let inside = 0;
    for (let s = 0; s < steps; s++) {
      const t = s / (steps - 1);
      const sample = { x: p.x + (q.x - p.x) * t, z: p.z + (q.z - p.z) * t };
      if (distanceToPolygon(sample, poly) <= ADJACENCY_FT) inside++;
    }
    return inside / steps;
  };
  const classifyShared = (i: number, j: number, mid: Pt2, segmentSlope: number): EdgeType => {
    const planeI = facetPlanes[i];
    const planeJ = facetPlanes[j];
    if (!planeI || !planeJ) return "other";
    if (Math.hypot(planeI.a, planeI.b) * 12 < 1 && Math.hypot(planeJ.a, planeJ.b) * 12 < 1)
      return "other"; // flat-to-flat seam: no ridge/valley evidence
    const sampleInto = (plane: { a: number; b: number; c: number }, poly: Pt2[]) => {
      const cx = poly.reduce((sum, p) => sum + p.x, 0) / poly.length;
      const cz = poly.reduce((sum, p) => sum + p.z, 0) / poly.length;
      const vx = cx - mid.x;
      const vz = cz - mid.z;
      const norm = Math.hypot(vx, vz);
      if (norm < 1e-6) return null;
      const sx = mid.x + (vx / norm) * 3;
      const sz = mid.z + (vz / norm) * 3;
      return plane.a * sx + plane.b * sz + plane.c;
    };
    const sampleI = sampleInto(planeI, polygons[i] ?? []);
    const sampleJ = sampleInto(planeJ, polygons[j] ?? []);
    if (sampleI === null || sampleJ === null) return "other";
    const chord = (sampleI + sampleJ) / 2;
    const edgeElevation =
      ((planeElevation(i, mid.x, mid.z) ?? 0) + (planeElevation(j, mid.x, mid.z) ?? 0)) / 2;
    if (edgeElevation > chord + 0.1) return segmentSlope <= 0.14 ? "ridge" : "hip";
    if (edgeElevation < chord - 0.1) return "valley";
    return "other";
  };

  // Phase 5j: when the service emitted its own per-segment
  // classes (measured on the emitted rings with the service's
  // geometric classifier), they are authoritative — stamp them
  // onto the drawing and let the geometric re-derivation below
  // skip those segments entirely. The service's cover_junction
  // has no drawing type; it draws as a pitch change (the
  // service's totals keep the class separate). A payload whose
  // classes do not align with its rings is ignored whole —
  // partial classes would leave the two sides of a seam
  // classified by different authorities.
  // Phase 5j: the service's own per-segment classes for the
  // emitted rings, matched onto the converter's segments
  // GEOMETRICALLY. Index matching is not safe here: the passes
  // above may split a ring at T-junctions (a sub-segment inherits
  // its parent segment's class), trim a ring, or merge coplanar
  // fragments — any of which renumbers segments. A converter
  // segment takes the class of the one service segment it lies
  // on; a facet where any segment matches nothing (or matches
  // ambiguously) falls back to the geometric derivation below
  // for the whole facet — exactly the pre-5j behaviour.
  // cover_junction has no drawing-taxonomy counterpart: the
  // drawing renders it as a pitch change, while the service
  // keeps its own total under service_edge_lengths_lf.
  const SERVICE_CLASS_TOLERANCE_FT = 0.1;
  const serviceEdgesByFacet: (EdgeType[] | null)[] = facetsPoints.map((points, i) => {
    const entry = projected[i];
    const classes = entry?.facet.edge_classes;
    const ring = entry?.points;
    if (!classes || !ring || classes.length !== ring.length) return null;
    const mapped: EdgeType[] = [];
    for (let k = 0; k < points.length; k++) {
      const p = points[k]!;
      const q = points[(k + 1) % points.length]!;
      if (Math.hypot(q.x - p.x, q.z - p.z) < 0.5) {
        // Micro-segments carry no class of their own (the
        // derivation loop below marks them "other" too).
        mapped.push("other");
        continue;
      }
      let matched: EdgeType | null = null;
      for (let s = 0; s < ring.length; s++) {
        const a = ring[s]!;
        const b = ring[(s + 1) % ring.length]!;
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const segLenSq = abx * abx + abz * abz;
        if (segLenSq <= 0) continue;
        // Both endpoints must hug the service segment's line and
        // fall between its endpoints: the converter segment lies
        // ON this service segment (a T-split sub-segment
        // qualifies; a chord spanning two service segments does
        // not).
        const onSegment = (pt: LocalPoint) => {
          const t = ((pt.x - a.x) * abx + (pt.z - a.z) * abz) / segLenSq;
          if (t < -0.02 || t > 1.02) return false;
          return (
            Math.hypot(pt.x - (a.x + t * abx), pt.z - (a.z + t * abz)) <= SERVICE_CLASS_TOLERANCE_FT
          );
        };
        if (onSegment(p) && onSegment(q)) {
          if (matched !== null) return null; // two service segments claim it
          const cls = classes[s]!;
          matched = cls === "cover_junction" ? "pitch_change" : cls;
        }
      }
      if (matched === null) return null;
      mapped.push(matched);
    }
    return mapped;
  });
  const edgesByFacet: EdgeType[][] = facetsPoints.map((points) =>
    points.map(() => "other" as EdgeType),
  );
  const assigned: boolean[][] = facetsPoints.map((points) => points.map(() => false));
  serviceEdgesByFacet.forEach((serviceEdges, i) => {
    if (!serviceEdges) return;
    const facetEdges = edgesByFacet[i];
    const facetAssigned = assigned[i];
    if (!facetEdges || !facetAssigned) return;
    serviceEdges.forEach((type, k) => {
      facetEdges[k] = type;
      facetAssigned[k] = true;
    });
  });
  for (let i = 0; i < facetsPoints.length; i++) {
    const points = facetsPoints[i] ?? [];
    for (let k = 0; k < points.length; k++) {
      if (assigned[i]?.[k]) continue;
      const p = points[k] ?? { x: 0, z: 0, elevation: 0 };
      const q = points[(k + 1) % points.length] ?? p;
      const length = Math.hypot(q.x - p.x, q.z - p.z);
      const mark = (type: EdgeType) => {
        const facetEdges = edgesByFacet[i];
        if (facetEdges) facetEdges[k] = type;
        const facetAssigned = assigned[i];
        if (facetAssigned) facetAssigned[k] = true;
      };
      if (length < 0.5) {
        mark("other");
        continue;
      }
      // Shared with another facet? (majority of the segment hugs its polygon)
      let bestFacet = -1;
      let bestFraction = 0;
      for (let j = 0; j < polygons.length; j++) {
        if (j === i) continue;
        const fraction = sharedFraction(p, q, polygons[j] ?? []);
        if (fraction > bestFraction) {
          bestFraction = fraction;
          bestFacet = j;
        }
      }
      if (bestFacet >= 0 && bestFraction >= 0.5) {
        const mid = { x: (p.x + q.x) / 2, z: (p.z + q.z) / 2 };
        const elevP = planeElevation(i, p.x, p.z) ?? p.elevation;
        const elevQ = planeElevation(i, q.x, q.z) ?? q.elevation;
        const segmentSlope = Math.abs(elevQ - elevP) / length;
        const type = classifyShared(i, bestFacet, mid, segmentSlope);
        mark(type);
        // Give the adjoining facet's matching segment the same type so the
        // shared edge is classified identically on both sides.
        const otherPoints = facetsPoints[bestFacet] ?? [];
        let bestSegment = -1;
        let bestScore = -1;
        for (let m = 0; m < otherPoints.length; m++) {
          if (assigned[bestFacet]?.[m]) continue;
          const op = otherPoints[m] ?? { x: 0, z: 0, elevation: 0 };
          const oq = otherPoints[(m + 1) % otherPoints.length] ?? op;
          const oMid = { x: (op.x + oq.x) / 2, z: (op.z + oq.z) / 2 };
          const midDistance = Math.hypot(oMid.x - mid.x, oMid.z - mid.z);
          if (midDistance > Math.max(2, length)) continue;
          const score = sharedFraction(op, oq, polygons[i] ?? []) - midDistance / 100;
          if (score > bestScore) {
            bestScore = score;
            bestSegment = m;
          }
        }
        const bestEdges = edgesByFacet[bestFacet];
        const bestAssigned = assigned[bestFacet];
        if (bestSegment >= 0 && bestEdges && bestAssigned) {
          bestEdges[bestSegment] = type;
          bestAssigned[bestSegment] = true;
        }
        continue;
      }
      // Perimeter: eaves run across the downslope, rakes run along it.
      const plane = facetPlanes[i];
      if (!plane) {
        mark("other");
        continue;
      }
      const gradient = Math.hypot(plane.a, plane.b);
      if (gradient * 12 < 0.25) {
        mark("eave");
        continue;
      }
      const alignment = Math.abs(
        ((q.x - p.x) / length) * (-plane.a / gradient) +
          ((q.z - p.z) / length) * (-plane.b / gradient),
      );
      mark(alignment < 0.5 ? "eave" : "rake");
    }
  }

  // Reconcile shared-edge classifications. measureDrawing matches a
  // shared segment across facets by its endpoints (0.05 ft, 3D) and
  // requires both sides to carry the same type, but the per-segment
  // classification above is not symmetric: the ridge/hip slope test
  // reads the classifying facet's own plane, and the type-propagation
  // heuristic can bind a neighbouring segment that was already
  // assigned. Miramar shipped a seam called hip from one side and
  // valley from the other; Francisco a seam called ridge from one side
  // and hip from the other. For every endpoint-matched pair that
  // disagrees, re-run the chord test once with symmetric inputs (the
  // steeper of the two planes' slopes along the segment) and give both
  // sides the result.
  {
    type SegRef = { facet: number; index: number };
    const segPoint = (ref: SegRef, end: 0 | 1) => {
      const points = facetsPoints[ref.facet] ?? [];
      const pointIndex = (ref.index + end) % points.length;
      const point = points[pointIndex];
      return point
        ? {
            x: point.x,
            z: point.z,
            y: leveledElevations[ref.facet]?.[pointIndex] ?? point.elevation,
          }
        : null;
    };
    // Plan distance: the two sides of a seam share (x, z) exactly but
    // their elevations sit on different fitted planes and disagree by
    // centimetres at junctions, so 3D matching would miss the pair —
    // the same reason measureDrawing matches segments in plan.
    const segDistance = (
      a: { x: number; y: number; z: number } | null,
      b: { x: number; y: number; z: number } | null,
    ) => (a && b ? Math.hypot(a.x - b.x, a.z - b.z) : Infinity);
    const refs: SegRef[] = [];
    facetsPoints.forEach((points, facet) =>
      points.forEach((_, index) => refs.push({ facet, index })),
    );
    for (let a = 0; a < refs.length; a++) {
      for (let b = a + 1; b < refs.length; b++) {
        const refA = refs[a]!;
        const refB = refs[b]!;
        if (refA.facet === refB.facet) continue;
        const typeA = edgesByFacet[refA.facet]?.[refA.index];
        const typeB = edgesByFacet[refB.facet]?.[refB.index];
        if (!typeA || !typeB || typeA === typeB) continue;
        const a0 = segPoint(refA, 0);
        const a1 = segPoint(refA, 1);
        const b0 = segPoint(refB, 0);
        const b1 = segPoint(refB, 1);
        const same =
          (segDistance(a0, b0) <= 0.05 && segDistance(a1, b1) <= 0.05) ||
          (segDistance(a0, b1) <= 0.05 && segDistance(a1, b0) <= 0.05);
        if (!same || !a0 || !a1) continue;
        const length = Math.hypot(a1.x - a0.x, a1.z - a0.z);
        if (length < 1e-6) continue;
        const slopeOf = (facet: number) =>
          Math.abs(
            (planeElevation(facet, a1.x, a1.z) ?? 0) - (planeElevation(facet, a0.x, a0.z) ?? 0),
          ) / length;
        const mid = { x: (a0.x + a1.x) / 2, z: (a0.z + a1.z) / 2 };
        let unified = classifyShared(
          refA.facet,
          refB.facet,
          mid,
          Math.max(slopeOf(refA.facet), slopeOf(refB.facet)),
        );
        if (unified === "other" && (typeA === "other") !== (typeB === "other"))
          unified = typeA === "other" ? typeB : typeA;
        if (edgesByFacet[refA.facet]) edgesByFacet[refA.facet]![refA.index] = unified;
        if (edgesByFacet[refB.facet]) edgesByFacet[refB.facet]![refB.index] = unified;
      }
    }
  }

  const planes: RoofPlane[] = projected.map(({ facet }, index) => ({
    id: `lidar-${facet.id}`,
    name: `LiDAR ${facet.id}`,
    points: (facetsPoints[index] ?? []).map((point, pointIndex) => ({
      x: point.x,
      z: point.z,
      y: Math.max(0, (leveledElevations[index]?.[pointIndex] ?? minElevation) - minElevation),
    })),
    edges: edgesByFacet[index] ?? [],
  }));
  // Cosmetic cleanup: merge the hull-point micro-segments into
  // clean roof edges so Edit Sketch shows a roof, not scribble.
  // Runs last, on the finished planes, and abandons itself
  // whenever it cannot prove the measurement is unchanged.
  const simplifiedPlanes = simplifyDetectedDrawingPlanes(planes);
  const drawing: RoofDrawing = {
    planes: simplifiedPlanes,
    penetrations: [],
    waste: 10,
    roof_type: roofType,
    // The service's edge totals are authoritative for reports.
    // Since 5j they are measured on the emitted rings with the
    // service's own seam classifier — the same classes stamped
    // onto the planes above — so the totals and the drawing
    // describe one geometry.
    ...(result.roof.edge_lengths_lf
      ? { service_edge_lengths_lf: result.roof.edge_lengths_lf }
      : {}),
    notes:
      "Preliminary roof facets from public USGS 3DEP LiDAR. Edge types (ridge, hip, valley, eave, rake) are classified from facet geometry and are estimates. Verify all facet boundaries, pitch, edge types, and material system before use.",
    condition: "",
    verified: false,
    accuracy: "public_lidar_estimate",
    // Provenance for the automatic-refresh sweep: this drawing is
    // the current measurement pipeline's output, and drawing_ready
    // records whether the service's planes covered the whole roof.
    // A not-ready drawing is deficient — the sweep re-measures the
    // report in the background until the pipeline can draw it
    // whole (see src/lib/report-refresh.ts).
    pipeline: {
      version: MEASUREMENT_PIPELINE_VERSION,
      origin: "auto_measurement" as const,
      drawing_ready: drawingReady,
    },
    geo_reference: {
      addressLatitude: originLat,
      addressLongitude: originLon,
      originLatitude: originLat,
      originLongitude: originLon,
    },
  };
  // Phase 5j assertion (benchmark P10): the converted drawing's
  // own measured area against the service's headline area. The
  // two used to diverge silently (2875: +7.9%); now every service
  // drawing carries the comparison, and a breach of the 1%
  // tolerance surfaces as a loud quality flag on the report
  // (auditRoofReport + the report's SERVICE TOTAL CHECK section)
  // instead of one number quietly replacing the other.
  const serviceArea = result.roof.area_sqft;
  if (serviceArea) {
    let convertedArea: number | null = null;
    try {
      convertedArea = measureDrawing(drawing).area;
    } catch {
      convertedArea = simplifiedPlanes.reduce((sum, p) => sum + planeInfo(p).area, 0);
    }
    if (convertedArea && convertedArea > 0) {
      const deltaPct = ((convertedArea - serviceArea) / serviceArea) * 100;
      drawing.service_area_check = {
        service_area_sqft: serviceArea,
        converted_area_sqft: Math.round(convertedArea * 10) / 10,
        delta_pct: Math.round(deltaPct * 100) / 100,
        within_tolerance: Math.abs(deltaPct) <= 1,
      };
    }
  }
  return drawing;
}

/** Convert ONE structure of a multi-structure response into a roof
 * drawing, through the exact same converter as the main structure.
 * The parent response's location stays the projection origin for
 * every structure, so all drawings of one property share a single
 * coordinate frame and can be displayed together (the "All
 * structures" view) with their true relative positions. Throws for
 * footprint-only structures, exactly like the main converter. */
export function structureToDrawing(
  response: RoofDetectionResponse,
  structure: RoofStructure,
  roofType: RoofDrawing["roof_type"],
): RoofDrawing {
  return detectedFacetsToDrawing(
    {
      status: structure.status,
      verification: response.verification,
      matched_address: response.matched_address,
      location: response.location,
      footprint: structure.footprint,
      ...(structure.lidar ? { lidar: structure.lidar } : {}),
      roof: structure.roof,
      fallback: {
        available: structure.status !== "lidar_facets",
        mode: response.fallback.mode,
        footprint_area_sqft: structure.footprint.area_sqft,
        message: response.fallback.message,
      },
      disclaimer: response.disclaimer,
    },
    roofType,
  );
}
