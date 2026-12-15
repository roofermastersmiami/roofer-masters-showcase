import { z } from "zod";
import earcut from "earcut";
import polygonClipping from "polygon-clipping";
export const EDGE_TYPES = [
  "eave",
  "rake",
  "ridge",
  "hip",
  "valley",
  "step",
  "wall",
  "pitch_change",
  "other",
] as const;
export type EdgeType = (typeof EDGE_TYPES)[number];
export type Point = { x: number; y: number; z: number };
export const pointSchema = z.object({
  x: z.number().min(-10000).max(10000),
  y: z.number().min(0).max(10000),
  z: z.number().min(-10000).max(10000),
});
export const planeSchema = z
  .object({
    id: z.string(),
    name: z.string().min(1).max(100),
    points: z.array(pointSchema).min(3).max(100),
    edges: z.array(z.enum(EDGE_TYPES)).min(3).max(100),
  })
  .refine((p) => p.edges.length === p.points.length, "Each edge needs a classification");
export const geoReferenceSchema = z.object({
  addressLatitude: z.number().finite().min(-90).max(90),
  addressLongitude: z.number().finite().min(-180).max(180),
  originLatitude: z.number().finite().min(-90).max(90),
  originLongitude: z.number().finite().min(-180).max(180),
});
export type GeoReference = z.infer<typeof geoReferenceSchema>;
export function addressPinPosition(reference: GeoReference) {
  const latitudeScale = 110540 / 0.3048;
  const longitudeScale = (111320 * Math.cos((reference.originLatitude * Math.PI) / 180)) / 0.3048;
  return {
    x: (reference.addressLongitude - reference.originLongitude) * longitudeScale,
    z: (reference.originLatitude - reference.addressLatitude) * latitudeScale,
  };
}
/**
 * Where the scene's ADDRESS marker should sit. The raw geocoded
 * point usually lands on the street in front of the lot, while the
 * measured drawing is the actual building — so when the drawing has
 * measured planes, the marker anchors to the footprint centroid:
 * each plane outline's polygon centroid (projected to the ground
 * plane), weighted by outline area. Without measured geometry it
 * falls back to the geocoded point, and to null when the drawing
 * carries neither geometry nor a geo reference. View-layer only:
 * nothing here changes stored geometry or the geocode itself.
 */
export function addressMarkerPosition(drawing: RoofDrawing): { x: number; z: number } | null {
  let weightedX = 0;
  let weightedZ = 0;
  let totalArea = 0;
  let vertexX = 0;
  let vertexZ = 0;
  let vertexCount = 0;
  for (const plane of drawing.planes) {
    let crossSum = 0;
    let cx = 0;
    let cz = 0;
    const points = plane.points;
    for (let i = 0; i < points.length; i++) {
      const a = points[i]!;
      const b = points[(i + 1) % points.length]!;
      const cross = a.x * b.z - b.x * a.z;
      crossSum += cross;
      cx += (a.x + b.x) * cross;
      cz += (a.z + b.z) * cross;
      vertexX += a.x;
      vertexZ += a.z;
      vertexCount++;
    }
    const signedArea = crossSum / 2;
    if (Math.abs(signedArea) > 1e-9) {
      const area = Math.abs(signedArea);
      weightedX += (cx / (6 * signedArea)) * area;
      weightedZ += (cz / (6 * signedArea)) * area;
      totalArea += area;
    }
  }
  if (totalArea > 0) return { x: weightedX / totalArea, z: weightedZ / totalArea };
  if (vertexCount > 0) return { x: vertexX / vertexCount, z: vertexZ / vertexCount };
  return drawing.geo_reference ? addressPinPosition(drawing.geo_reference) : null;
}
/**
 * The confirmed measurement pin from the order form (the operator's
 * own placement on the building, recorded in the report's notes) in
 * drawing-local feet — the same projection addressPinPosition
 * applies to the geocoded address point, run for the pin's lat/lon
 * instead. Null when the order recorded no pin or the drawing has
 * no geographic frame to project into: without a geo reference the
 * scene's local coordinates are unanchored, so no honest pin
 * position exists. View-layer only, like the address marker.
 */
export function measurementPinPosition(
  drawing: RoofDrawing,
  pin: { lat: number; lon: number } | null | undefined,
): { x: number; z: number } | null {
  if (!pin || !drawing.geo_reference) return null;
  return addressPinPosition({
    ...drawing.geo_reference,
    addressLatitude: pin.lat,
    addressLongitude: pin.lon,
  });
}
/**
 * Rebase satellite-traced roof facets into an existing drawing's local feet
 * coordinate frame. The geocoded address anchors must identify the same
 * property; otherwise combining the coordinate systems would corrupt geometry.
 */
export function rebaseRoofPlanes(
  planes: RoofPlane[],
  source: GeoReference,
  target: GeoReference,
): RoofPlane[] {
  const from = geoReferenceSchema.parse(source);
  const to = geoReferenceSchema.parse(target);
  if (!planes.length) throw new Error("At least one traced roof plane is required.");
  const radians = Math.PI / 180;
  const addressLatDelta = (to.addressLatitude - from.addressLatitude) * 110540;
  const addressLonDelta =
    (to.addressLongitude - from.addressLongitude) *
    111320 *
    Math.cos(((from.addressLatitude + to.addressLatitude) * Math.PI) / 360);
  if (Math.hypot(addressLatDelta, addressLonDelta) > 30) {
    throw new Error("The traced outline belongs to a different address location.");
  }
  const sourceLonScale = (111320 * Math.cos(from.originLatitude * radians)) / 0.3048;
  const targetLonScale = (111320 * Math.cos(to.originLatitude * radians)) / 0.3048;
  const latitudeScale = 110540 / 0.3048;
  if (Math.abs(sourceLonScale) < 1 || Math.abs(targetLonScale) < 1) {
    throw new Error("The roof drawing is too close to the poles to rebase safely.");
  }
  return planes.map((rawPlane) => {
    const plane = planeSchema.parse(rawPlane);
    const points = plane.points.map((point) => {
      const latitude = from.originLatitude - point.z / latitudeScale;
      const longitude = from.originLongitude + point.x / sourceLonScale;
      return {
        ...point,
        x: (longitude - to.originLongitude) * targetLonScale,
        z: (to.originLatitude - latitude) * latitudeScale,
      };
    });
    return planeSchema.parse({ ...plane, points });
  });
}

export const sketchLineSchema = z.object({
  id: z.string(),
  type: z.enum(EDGE_TYPES),
  a: pointSchema,
  b: pointSchema,
});
export type SketchLine = z.infer<typeof sketchLineSchema>;

/** The detection service's drawing-quality block (see the
 * `drawing_quality` field on the base drawing schema). All
 * distances are metres, measured on the shipped rings; null means
 * that signal could not be measured for this drawing (e.g. a
 * single-facet roof has no seams to score). */
export const drawingQualitySchema = z.object({
  facets_fitted: z.number().int().nonnegative(),
  facets_drawn: z.number().int().nonnegative(),
  facets_malformed: z.number().int().nonnegative(),
  seam_chains: z.number().int().nonnegative(),
  seam_step_chains: z.number().int().nonnegative(),
  seam_unscored_chains: z.number().int().nonnegative(),
  seam_mean_worst_m: z.number().finite().nonnegative().nullable(),
  seam_max_worst_m: z.number().finite().nonnegative().nullable(),
  seam_chains_over_gate: z.number().int().nonnegative(),
  seam_worst_pair: z.tuple([z.number().int().positive(), z.number().int().positive()]).nullable(),
  seam_worst_class: z.string().max(40).nullable(),
  wiggle_max_m: z.number().finite().nonnegative().nullable(),
  facet_residual_worst_m: z.number().finite().nonnegative().nullable(),
  facet_residual_worst_facet: z.number().int().positive().nullable(),
  facet_residuals_m: z.array(z.number().finite().nonnegative().nullable()).max(64),
  facets_unexplained: z.number().int().nonnegative(),
  outline_offset_median_m: z.number().finite().nullable(),
  outline_offset_p90_abs_m: z.number().finite().nonnegative().nullable(),
  outline_samples: z.number().int().nonnegative(),
  label_disagreement_share: z.number().finite().min(0).max(1).nullable(),
  label_other_share: z.number().finite().min(0).max(1).nullable(),
  // D4 (2026-12-08): present only when the service's quality gate
  // vetoed drawing_ready — the human-readable reasons the drawing
  // was condemned by its own quality scoring. Absent on payloads
  // from before D4 and on drawings that passed the gate.
  readiness_veto: z.array(z.string().max(500)).max(10).optional(),
});
export type DrawingQuality = z.infer<typeof drawingQualitySchema>;

const baseDrawingSchema = z.object({
  planes: z.array(planeSchema).min(1).max(100),
  /** Standalone 2-point lines drawn in Edit Sketch (a ridge, hip,
   * valley, eave, rake or pitch-change line that is not a facet
   * edge). Facets still need ≥3 corners, so a line Fredy draws with
   * two clicks cannot live on a plane — it lives here instead.
   * Optional so every drawing saved before lines existed still
   * parses. Lines are annotations: they never change facet areas or
   * pitches, and measureDrawing deliberately does NOT add them to
   * the measured edge totals — a line drawn over an existing facet
   * edge (the usual ridge) is already counted there once, and
   * counting it again would inflate the takeoff. */
  sketch_lines: z.array(sketchLineSchema).max(200).optional(),
  penetrations: z
    .array(
      z.object({
        id: z.string(),
        kind: z.enum(["chimney", "skylight", "vent", "pipe", "other"]),
        x: z.number().finite().min(-10000).max(10000),
        z: z.number().finite().min(-10000).max(10000),
        width: z.number().finite().positive().max(2000),
        length: z.number().finite().positive().max(2000),
      }),
    )
    .max(500),
  waste: z.number().min(0).max(50),
  roof_type: z.enum(["Metal Roof", "Shingle Roof", "Tile Roof", "TPO", "Flat Roof"]),
  notes: z.string().max(4000),
  condition: z.string().max(1000),
  verified: z.boolean(),
  accuracy: z
    .enum(["photo_estimate", "public_lidar_estimate", "scaled", "site_verified"])
    .optional(),
  image_credit: z.string().max(300).optional(),
  geo_reference: geoReferenceSchema.optional(),
  // Authoritative edge totals from the detection service, when this
  // drawing came from an automated measurement. The drawing's own
  // geometry re-classifies every partition seam, so its measured
  // totals diverge from the service's fitted-facet classification
  // (step-7 scoreboard: Miramar valley 197 drawing vs 59.6 service).
  // Reports print these totals when present; the drawing geometry
  // still drives areas, pitches and the diagrams.
  service_edge_lengths_lf: z
    .object({
      ridge: z.number().finite().nonnegative(),
      hip: z.number().finite().nonnegative(),
      valley: z.number().finite().nonnegative(),
      eave: z.number().finite().nonnegative(),
      rake: z.number().finite().nonnegative(),
      pitch_change: z.number().finite().nonnegative(),
      // Phase 5j: patio-cover tie-in seams, kept separate from
      // pitch_change in the service's totals. Absent on drawings
      // converted from pre-5j payloads.
      cover_junction: z.number().finite().nonnegative().optional(),
      // D3 (2026-12-08): step/wall flashing totals from the
      // service's emitted-ring measurement. Absent on drawings
      // converted from pre-D3 payloads.
      step: z.number().finite().nonnegative().optional(),
      wall: z.number().finite().nonnegative().optional(),
    })
    .optional(),
  /** Phase 5j assertion (benchmark P10): the converted drawing's
   * own measured area against the detection service's headline
   * area for the same measurement. The two used to diverge
   * silently (2875 NW 4th St: drawing 2,180.9 sq ft vs service
   * 2,021.3, +7.9%). The converter records the comparison on
   * every service drawing; a breach of the 1% tolerance is a
   * loud quality flag on the report (see auditRoofReport and the
   * report's SERVICE TOTAL CHECK section), never a silent
   * substitution of one number for the other. Absent on
   * hand-made drawings and on drawings converted before 5j. */
  service_area_check: z
    .object({
      service_area_sqft: z.number().finite().positive(),
      converted_area_sqft: z.number().finite().positive(),
      delta_pct: z.number().finite(),
      within_tolerance: z.boolean(),
    })
    .optional(),
  /** Detachable sections the detection service split off the main
   * house (Fredy's scope rule, 2026-12-07): patio covers, sheds and
   * other appended structures the service measured as part of this
   * drawing's facet set but prices separately — `roof.area_sqft`
   * (the headline) is MAIN-HOUSE ONLY, and these sections carry
   * their own subtotals. Their facets ARE planes of this drawing
   * (the sketch shows the whole roof); `facet_ids` are the service
   * facet ids, matching this drawing's `lidar-<facet id>` plane
   * ids. Absent on drawings converted from payloads that predate
   * sections — those are single-scope reports whose headline and
   * drawing describe the same roof. The Google referee reads this
   * to compare like-for-like against the main house (see
   * src/lib/google-referee.ts). */
  detachable_sections: z
    .array(
      z.object({
        section_id: z.string().min(1).max(128),
        label: z.string().min(1).max(200),
        area_sqft: z.number().finite().positive(),
        squares: z.number().finite().nonnegative(),
        facet_ids: z.array(z.string().min(1).max(128)).max(100),
        reason: z.string().max(2000).nullable().optional(),
      }),
    )
    .max(20)
    .optional(),
  /** The service's all-sections total (`roof.combined_area_sqft`)
   * for a drawing with detachable sections: main house + every
   * section, i.e. the total this drawing's planes measure. Absent
   * when the payload carried no sections (combined == headline). */
  service_combined_area_sqft: z.number().finite().positive().optional(),
  /** The service's scope-review flag (`roof.scope_review`): a
   * near-flat section stayed in the main house on ambiguous
   * structural evidence, so its scope is a human decision, not a
   * settled split. Absent/null when nothing needs review. */
  service_scope_review: z
    .object({
      needed: z.literal(true),
      items: z
        .array(
          z.object({
            facet_id: z.string().min(1).max(128),
            reason: z.string().max(2000),
          }),
        )
        .max(50),
    })
    .nullable()
    .optional(),
  /** Drawing-quality evidence measured by the detection service on
   * the exact rings it shipped (Phase 5i audit method, emitted as
   * the payload's `drawing_quality` block): seam-chain deviations
   * from the adjoining planes' intersection lines, per-facet plane
   * residuals against the points inside each drawn polygon, eave
   * outline offsets, and seam-label consistency. The confidence
   * badge (src/lib/report-confidence.ts) gates on these — totals
   * agreement alone can no longer earn "High confidence" over a
   * flawed drawing. Absent on drawings converted before the block
   * existed and on hand-made drawings. Scoring only: nothing here
   * changes a measurement. */
  drawing_quality: drawingQualitySchema.optional(),
  /** Provenance stamp for the automatic-refresh sweep (see
   * src/lib/report-refresh.ts): which drawing-pipeline version
   * produced this geometry and how the revision came to be. Written
   * by the detection converter (auto_measurement), by the refresh
   * engine when it re-measures a report (pipeline_refresh) and by
   * the sketch editor's save path (owner_edit); absent on every
   * drawing saved before the stamp existed, which the sweep reads
   * as legacy version 0. */
  pipeline: z
    .object({
      version: z.number().int().nonnegative(),
      origin: z.enum(["auto_measurement", "pipeline_refresh", "owner_edit", "manual"]),
      /** The detection payload's drawing_ready flag when this
       * revision came from the service; absent for hand-made
       * drawings. False marks a deficient fit — the fitted planes
       * did not cover the whole roof — which the refresh sweep
       * keeps retrying until the pipeline can draw it whole. */
      drawing_ready: z.boolean().optional(),
    })
    .optional(),
});

/** A detached structure (garage, shed, guest house) the detection
 * service identified and measured separately from the main house in
 * multi-structure mode. Its drawing is a complete base drawing in
 * the SAME local-feet coordinate frame as the main drawing (shared
 * geo-reference origin), so the structures can be rendered together
 * and their measurements summed. The main structure is the drawing
 * itself and is never stored as an entry. */
export const detachedStructureSchema = z.object({
  label: z.string().min(1).max(80),
  candidate_id: z.string().min(1).max(128).nullable(),
  drawing: baseDrawingSchema,
});
export type DetachedStructure = z.infer<typeof detachedStructureSchema>;

export const drawingSchema = baseDrawingSchema.extend({
  detached_structures: z.array(detachedStructureSchema).max(8).optional(),
});
export type RoofDrawing = z.infer<typeof drawingSchema>;
export type DetachableSection = NonNullable<RoofDrawing["detachable_sections"]>[number];
export type DrawingPipelineStamp = NonNullable<RoofDrawing["pipeline"]>;
export type RoofPlane = z.infer<typeof planeSchema>;
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const sub = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const cross = (a: Point, b: Point) => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y + a.z * b.z;
export function planeInfo(p: RoofPlane) {
  for (let i = 0; i < p.points.length; i++)
    for (let j = i + 1; j < p.points.length; j++) {
      if (j === i + 1 || (i === 0 && j === p.points.length - 1)) continue;
      const a = p.points[i],
        b = p.points[(i + 1) % p.points.length],
        c = p.points[j],
        d = p.points[(j + 1) % p.points.length];
      if (!a || !b || !c || !d) continue;
      const side = (u: Point, v: Point, w: Point) =>
        (v.x - u.x) * (w.z - u.z) - (v.z - u.z) * (w.x - u.x);
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0)
        throw new Error(`${p.name}: roof edges cross`);
    }
  const a = p.points[0];
  if (!a || p.points.length < 3) throw new Error("A plane needs three vertices");
  // Plane normal by Newell's method over the whole ring: the previous
  // first-three-vertices normal collapsed whenever a ring happened to
  // start with three collinear points — common in densified LiDAR hull
  // boundaries, whose first edge often runs straight along a seam — and
  // reported a healthy facet as "zero area or vertical plane".
  const n = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < p.points.length; i++) {
    const current = p.points[i];
    const next = p.points[(i + 1) % p.points.length];
    if (!current || !next) continue;
    const c = cross(current, next);
    n.x += c.x;
    n.y += c.y;
    n.z += c.z;
  }
  const mag = Math.hypot(n.x, n.y, n.z);
  if (mag < 0.0001 || Math.abs(n.y) < 0.0001)
    throw new Error(`${p.name}: zero area or vertical plane`);
  for (const v of p.points)
    if (Math.abs(dot(n, sub(v, a))) / mag > 0.02)
      throw new Error(`${p.name}: vertices must lie on one roof plane`);
  const triangles = earcut(p.points.flatMap((v) => [v.x, v.z]));
  let area = 0;
  for (let i = 0; i < triangles.length; i += 3) {
    const ai = triangles[i],
      bi = triangles[i + 1],
      ci = triangles[i + 2];
    if (ai === undefined || bi === undefined || ci === undefined) continue;
    const av = p.points[ai],
      bv = p.points[bi],
      cv = p.points[ci];
    if (!av || !bv || !cv) continue;
    const cr = cross(sub(bv, av), sub(cv, av));
    area += Math.hypot(cr.x, cr.y, cr.z) / 2;
  }
  if (area <= 0) throw new Error(`${p.name}: invalid area`);
  return { area, pitch: (12 * Math.hypot(n.x, n.z)) / Math.abs(n.y), triangles };
}
const ring = (p: RoofPlane): [number, number][] => {
  const points = p.points.map((v) => [v.x, v.z] as [number, number]);
  const first = points[0];
  return first ? [...points, first] : points;
};
function ringArea(r: number[][]) {
  let area = 0;
  for (let i = 0; i < r.length; i++) {
    const a = r[i],
      b = r[(i + 1) % r.length];
    if (a && b) area += (a[0] ?? 0) * (b[1] ?? 0) - (b[0] ?? 0) * (a[1] ?? 0);
  }
  return Math.abs(area) / 2;
}
export type SharedEdgeSuggestion = {
  planeId: string;
  edgeIndex: number;
  type: "ridge" | "valley" | "hip" | "eave" | "rake";
  sharedWith?: string;
};

/**
 * Suggest conservative roof-edge classifications from the existing 3D facets.
 * Shared edges can be ridge, valley, or hip; exterior edges can be eave or rake
 * when the facet has measurable pitch. Suggestions never mutate the drawing.
 */
export function suggestSharedEdgeClassifications(d: RoofDrawing): SharedEdgeSuggestion[] {
  type EdgeOccurrence = { plane: RoofPlane; edgeIndex: number; a: Point; b: Point };
  const edges: EdgeOccurrence[] = [];
  for (const plane of d.planes) {
    for (let edgeIndex = 0; edgeIndex < plane.points.length; edgeIndex++) {
      const a = plane.points[edgeIndex];
      const b = plane.points[(edgeIndex + 1) % plane.points.length];
      if (a && b) edges.push({ plane, edgeIndex, a, b });
    }
  }

  // Independently detected LiDAR facets can describe the same physical boundary
  // with slightly different coordinates. Match segment endpoints within 0.05 ft
  // rather than requiring identical rounded vertex keys.
  const toleranceFt = 0.05;
  const cellKey = (point: Point) =>
    [point.x, point.y, point.z].map((value) => Math.floor(value / toleranceFt)).join(",");
  const midpoint = (edge: EdgeOccurrence): Point => ({
    x: (edge.a.x + edge.b.x) / 2,
    y: (edge.a.y + edge.b.y) / 2,
    z: (edge.a.z + edge.b.z) / 2,
  });
  const endpointMatch = (first: EdgeOccurrence, second: EdgeOccurrence) => {
    const direct =
      distance(first.a, second.a) <= toleranceFt && distance(first.b, second.b) <= toleranceFt;
    const reversed =
      distance(first.a, second.b) <= toleranceFt && distance(first.b, second.a) <= toleranceFt;
    return direct || reversed;
  };
  const buckets = new Map<string, number[]>();
  const matches = new Map<number, number[]>();

  for (let index = 0; index < edges.length; index++) {
    const edge = edges[index];
    if (!edge) continue;
    const center = midpoint(edge);
    const cell = cellKey(center);
    const [cx, cy, cz] = cell.split(",").map(Number);
    const candidates: number[] = [];
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const key = [cx! + dx, cy! + dy, cz! + dz].join(",");
          candidates.push(...(buckets.get(key) ?? []));
        }

    for (const candidateIndex of candidates) {
      const candidate = edges[candidateIndex];
      if (!candidate || candidate.plane.id === edge.plane.id || !endpointMatch(edge, candidate))
        continue;
      matches.set(index, [...(matches.get(index) ?? []), candidateIndex]);
      matches.set(candidateIndex, [...(matches.get(candidateIndex) ?? []), index]);
    }

    const list = buckets.get(cell) ?? [];
    list.push(index);
    buckets.set(cell, list);
  }

  const suggestions: SharedEdgeSuggestion[] = [];
  const suggestedPairs = new Set<string>();
  for (let index = 0; index < edges.length; index++) {
    const edge = edges[index];
    if (!edge) continue;
    const linked = matches.get(index) ?? [];

    if (linked.length === 0) {
      let pitch = 0;
      try {
        pitch = planeInfo(edge.plane).pitch;
      } catch {
        continue;
      }
      // A level/flat facet does not provide enough evidence to distinguish an eave.
      if (pitch < 0.25) continue;
      const type = Math.abs(edge.a.y - edge.b.y) <= toleranceFt ? "eave" : "rake";
      if (edge.plane.edges[edge.edgeIndex] !== type) {
        suggestions.push({ planeId: edge.plane.id, edgeIndex: edge.edgeIndex, type });
      }
      continue;
    }

    // More than one nearby facet edge is ambiguous; never guess which surface
    // is truly adjacent. Require a one-to-one match in both directions.
    if (linked.length !== 1) continue;
    const otherIndex = linked[0];
    if (otherIndex === undefined || index > otherIndex) continue;
    const reciprocal = matches.get(otherIndex) ?? [];
    if (reciprocal.length !== 1 || reciprocal[0] !== index) continue;
    const other = edges[otherIndex];
    if (!other) continue;

    const pairKey = [index, otherIndex].sort((a, b) => a - b).join(":");
    if (suggestedPairs.has(pairKey)) continue;
    suggestedPairs.add(pairKey);

    const firstCenter =
      edge.plane.points.reduce((sum, point) => sum + point.y, 0) / edge.plane.points.length;
    const secondCenter =
      other.plane.points.reduce((sum, point) => sum + point.y, 0) / other.plane.points.length;
    const edgeLow = Math.min(edge.a.y, edge.b.y, other.a.y, other.b.y);
    const edgeHigh = Math.max(edge.a.y, edge.b.y, other.a.y, other.b.y);
    const isRidge = edgeLow > firstCenter + toleranceFt && edgeLow > secondCenter + toleranceFt;
    const isValley = edgeHigh < firstCenter - toleranceFt && edgeHigh < secondCenter - toleranceFt;
    const isHip =
      edgeLow < firstCenter - toleranceFt &&
      edgeLow < secondCenter - toleranceFt &&
      edgeHigh > firstCenter + toleranceFt &&
      edgeHigh > secondCenter + toleranceFt;
    if (!isRidge && !isValley && !isHip) continue;

    const type = isRidge ? "ridge" : isValley ? "valley" : "hip";
    if (edge.plane.edges[edge.edgeIndex] === type && other.plane.edges[other.edgeIndex] === type)
      continue;
    suggestions.push({
      planeId: edge.plane.id,
      edgeIndex: edge.edgeIndex,
      type,
      sharedWith: other.plane.id,
    });
    suggestions.push({
      planeId: other.plane.id,
      edgeIndex: other.edgeIndex,
      type,
      sharedWith: edge.plane.id,
    });
  }
  return suggestions;
}
export function measureDrawing(raw: RoofDrawing) {
  const d = drawingSchema.parse(raw);
  const planes = d.planes.map((p) => ({ ...planeInfo(p), id: p.id, name: p.name }));
  for (let i = 0; i < d.planes.length; i++)
    for (let j = i + 1; j < d.planes.length; j++) {
      const a = d.planes[i],
        b = d.planes[j];
      if (!a || !b) continue;
      const intersection = polygonClipping.intersection([ring(a)], [ring(b)]);
      if (intersection.reduce((sum, poly) => sum + ringArea(poly[0] ?? []), 0) > 0.1)
        throw new Error(`${a.name} overlaps ${b.name} in plan`);
    }
  const edges: Record<EdgeType, number> = {
    eave: 0,
    rake: 0,
    ridge: 0,
    hip: 0,
    valley: 0,
    step: 0,
    wall: 0,
    pitch_change: 0,
    other: 0,
  };
  type MeasuredEdge = {
    a: Point;
    b: Point;
    length: number;
    type: EdgeType;
    // Distinct planes carrying this segment. A roof edge is shared
    // by planes, not by edge instances: one plane can carry the same
    // line twice when its ring runs out and back along a seam (a
    // hairline spur left by a polygon union), and that self-touch is
    // one owner, not two — only a third DISTINCT plane makes the
    // edge unrepresentable. Counting instances threw "A roof edge
    // cannot be shared by more than two planes" for two planes
    // whenever one of them had a spur on the seam (2875 NW 4th St,
    // 2026-11-30: the live LiDAR partition's sliver face).
    // `occurrences` stays the instance count (a spur's two walls
    // still count as two instances, so the wall stays out of the
    // perimeter like any interior seam); `owners` decides the
    // throw and the classification check.
    occurrences: number;
    owners: Set<string>;
  };
  const measuredEdges: MeasuredEdge[] = [];
  const edgeToleranceFt = 0.05;
  // Shared segments are matched in PLAN (x, z), not in 3D: the two
  // sides of a seam share their plan endpoints exactly, but each
  // side's elevations lie on its own facet's fitted plane, and the
  // two planes disagree by centimetres at junctions — 3D matching
  // missed those pairs and counted every seam twice. Lengths below
  // still use the full 3D distance of the first occurrence.
  const planDistance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
  const sameSegment = (a: Point, b: Point, c: Point, d: Point) =>
    (planDistance(a, c) <= edgeToleranceFt && planDistance(b, d) <= edgeToleranceFt) ||
    (planDistance(a, d) <= edgeToleranceFt && planDistance(b, c) <= edgeToleranceFt);
  const midpoint = (a: Point, b: Point): Point => ({
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    z: (a.z + b.z) / 2,
  });
  const cellKey = (point: Point) =>
    [point.x, point.z].map((value) => Math.floor(value / edgeToleranceFt)).join(",");
  const edgeBuckets = new Map<string, number[]>();

  // Count a shared physical boundary once even when separately fitted facets
  // have slightly different LiDAR-derived coordinates. A midpoint spatial
  // index limits candidate comparisons to nearby cells instead of scanning
  // every previously measured edge for every new edge.
  for (const p of d.planes)
    for (let i = 0; i < p.points.length; i++) {
      const a = p.points[i],
        b = p.points[(i + 1) % p.points.length],
        type = p.edges[i];
      if (!a || !b || !type) continue;
      const length = distance(a, b);
      if (length < 0.01) throw new Error(`${p.name}: roof edges must be at least 0.01 feet long`);

      const center = midpoint(a, b);
      const [cx, cz] = cellKey(center).split(",").map(Number);
      const candidates: number[] = [];
      for (let dx = -1; dx <= 1; dx++)
        for (let dz = -1; dz <= 1; dz++) {
          const key = [cx! + dx, cz! + dz].join(",");
          candidates.push(...(edgeBuckets.get(key) ?? []));
        }
      const matches = candidates.flatMap((index) => {
        const edge = measuredEdges[index];
        return edge && sameSegment(a, b, edge.a, edge.b) ? [edge] : [];
      });
      if (matches.length > 1)
        throw new Error("Roof edge matches multiple nearby boundaries; review the roof geometry");
      const existing = matches[0];
      if (existing) {
        existing.occurrences++;
        if (!existing.owners.has(p.id)) {
          existing.owners.add(p.id);
          if (existing.owners.size > 2)
            throw new Error("A roof edge cannot be shared by more than two planes");
          if (existing.type !== type)
            throw new Error("Shared edges must have matching classifications");
        }
        // A second instance from a plane that already owns this
        // segment is that plane's own self-touch (a spur doubling
        // back along the seam): it adds no owner and no
        // classification conflict — the first instance already fixed
        // the segment's type and length. It still counts as an
        // instance, so the segment stays out of the perimeter.
      } else {
        const index =
          measuredEdges.push({
            a,
            b,
            length,
            type,
            occurrences: 1,
            owners: new Set([p.id]),
          }) - 1;
        const key = cellKey(center);
        const bucket = edgeBuckets.get(key) ?? [];
        bucket.push(index);
        edgeBuckets.set(key, bucket);
        edges[type] += length;
      }
    }
  const perimeter = measuredEdges
    .filter((edge) => edge.occurrences === 1)
    .reduce((sum, edge) => sum + edge.length, 0);
  const area = planes.reduce((sum, p) => sum + p.area, 0);
  return {
    area,
    squares: area / 100,
    withWaste: area * (1 + d.waste / 100),
    edges,
    planes,
    perimeter,
    penetrations: d.penetrations.length,
  };
}

/** One flagged facet pair from the sketch placement check. */
export type DrawingPlacementFlag = {
  planeA: string;
  planeB: string;
  edgeType: EdgeType;
  /** Worst distance from the drawn seam to the two planes'
   * intersection line, in feet. */
  maxDevFt: number;
  /** Length of the seam that sits off its feature, in feet. */
  flaggedLengthFt: number;
  /** Total shared-seam length for this pair, in feet. */
  totalLengthFt: number;
  /** The worst point, in drawing plan coordinates. */
  worstPoint: { x: number; z: number };
  /** Midpoint of the worst shared segment, in drawing plan
   * coordinates — the CHECK ring centre. The worst point is
   * that segment's endpoint, which is where the seam meets
   * the eave, so a ring there reads as marking the eave; the
   * segment midpoint is on the offending line itself. */
  ringPoint: { x: number; z: number };
};
export type DrawingPlacementAudit = {
  flags: DrawingPlacementFlag[];
  checkedPairs: number;
  worstDevFt: number;
};
/** Flag threshold: Fredy's standard — a line more than ~0.3 m off
 * its real feature is wrong (0.3 m = 0.984 ft). */
export const PLACEMENT_FLAG_THRESHOLD_FT = 0.3 / 0.3048;

/** Step-border test, the service's `_pair_step_signature` (Phase 5e)
 * in feet: near-parallel planes whose height difference stays
 * material along the whole shared border — the surfaces never meet
 * there, so the pair has no intersection line to be off from and
 * is not a flaggable seam. */
const STEP_GRAD_MAX = 0.05;
const STEP_OFFSET_MIN_FT = 0.25 / 0.3048;
const STEP_LINE_MIN_DIST_FT = 3.0 / 0.3048;
const STEP_MIN_SEAM_FT = 0.5 / 0.3048;
function isStepBorder(
  da: number,
  db: number,
  dc: number,
  shared: Array<{ p0: Point; p1: Point }>,
): boolean {
  const grad = Math.hypot(da, db);
  if (grad > STEP_GRAD_MAX) return false;
  let sharedLen = 0;
  for (const { p0, p1 } of shared) sharedLen += distance(p0, p1);
  if (sharedLen < STEP_MIN_SEAM_FT) return false;
  for (const { p0, p1 } of shared) {
    const segLen = distance(p0, p1);
    const steps = Math.max(1, Math.round(segLen / (0.25 / 0.3048)));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const x = p0.x + t * (p1.x - p0.x);
      const z = p0.z + t * (p1.z - p0.z);
      const dz = Math.abs(da * x + db * z + dc);
      if (dz < STEP_OFFSET_MIN_FT) return false;
      if (grad > 1e-9 && dz / grad < STEP_LINE_MIN_DIST_FT) return false;
    }
  }
  return true;
}

/**
 * Double-verification for the sketch (Fredy, 2026-11-30): before a
 * PDF is generated, every shared seam is checked against the
 * aerial — here, against the two facets' own planes, which is the
 * drawing-side form of the same check (the service's placement
 * audit measures the same seams against the LiDAR-fitted planes).
 * Each facet's plane is fit from its drawn 3D points; the drawn
 * seam must follow the two planes' intersection line. A seam whose
 * endpoints sit more than ~0.3 m off that line is flagged, grouped
 * by facet pair so one bad chain is one flag, not dozens. Parallel
 * planes have no intersection line (a step/flat seam) and are not
 * flaggable by this test — they are skipped, not passed. The same
 * holds per segment: a shared segment whose endpoints sit at
 * materially different heights on the two facets is a vertical-
 * offset junction, not a crease, and is not scored against the
 * pair's line — a mixed seam is scored on its crease stretches
 * only.
 */
export function auditDrawingPlacement(raw: RoofDrawing): DrawingPlacementAudit {
  const d = drawingSchema.parse(raw);
  // Least-squares plane y = a*x + b*z + c through a facet's points.
  const fitPlane = (points: Point[]): { a: number; b: number; c: number } | null => {
    const n = points.length;
    if (n < 3) return null;
    let sx = 0,
      sz = 0,
      sy = 0,
      sxx = 0,
      sxz = 0,
      szz = 0,
      sxy = 0,
      szy = 0;
    for (const p of points) {
      sx += p.x;
      sz += p.z;
      sy += p.y;
      sxx += p.x * p.x;
      sxz += p.x * p.z;
      szz += p.z * p.z;
      sxy += p.x * p.y;
      szy += p.z * p.y;
    }
    // Normal equations, solved by Cramer's rule.
    const m = [
      [sxx, sxz, sx, sxy],
      [sxz, szz, sz, szy],
      [sx, sz, n, sy],
    ];
    const det = (a: number[][]) =>
      a[0]![0]! * (a[1]![1]! * a[2]![2]! - a[1]![2]! * a[2]![1]!) -
      a[0]![1]! * (a[1]![0]! * a[2]![2]! - a[1]![2]! * a[2]![0]!) +
      a[0]![2]! * (a[1]![0]! * a[2]![1]! - a[1]![1]! * a[2]![0]!);
    const base = det([m[0]!.slice(0, 3), m[1]!.slice(0, 3), m[2]!.slice(0, 3)]);
    if (!Number.isFinite(base) || Math.abs(base) < 1e-9) return null;
    const rep = (col: number, rhs: number[]) => {
      const rows = [0, 1, 2].map((r) => {
        const row = m[r]!.slice(0, 3);
        row[col] = rhs[r]!;
        return row;
      });
      return det(rows) / base;
    };
    const rhs = [sxy, szy, sy];
    return { a: rep(0, rhs), b: rep(1, rhs), c: rep(2, rhs) };
  };
  const planes = d.planes.map((p) => fitPlane(p.points));
  const planDistance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
  const sameSegment = (a: Point, b: Point, c: Point, dPt: Point) =>
    (planDistance(a, c) <= 0.05 && planDistance(b, dPt) <= 0.05) ||
    (planDistance(a, dPt) <= 0.05 && planDistance(b, c) <= 0.05);
  const flags: DrawingPlacementFlag[] = [];
  let checkedPairs = 0;
  let worstDevFt = 0;
  for (let i = 0; i < d.planes.length; i++) {
    for (let j = i + 1; j < d.planes.length; j++) {
      const a = d.planes[i]!;
      const b = d.planes[j]!;
      const pa = planes[i];
      const pb = planes[j];
      if (!pa || !pb) continue;
      // Intersection line of the two planes. Normals in (x, y, z):
      // (-a, 1, -b); the direction is their cross product. Nearly
      // parallel planes (a step or flat seam) have no meaningful
      // intersection line — the line's position blows up and the
      // distance reads tens of metres for a real seam — so they are
      // skipped, not flagged: a dihedral under ~2 degrees is not
      // auditable by this test.
      const n1 = { x: -pa.a, y: 1, z: -pa.b };
      const n2 = { x: -pb.a, y: 1, z: -pb.b };
      const n1Len = Math.hypot(n1.x, n1.y, n1.z);
      const n2Len = Math.hypot(n2.x, n2.y, n2.z);
      const cosAngle = Math.abs((n1.x * n2.x + n1.y * n2.y + n1.z * n2.z) / (n1Len * n2Len));
      if (cosAngle > 0.9994) continue;
      const dir = cross(n1, n2);
      const dirLen = Math.hypot(dir.x, dir.y, dir.z);
      if (dirLen < 1e-9) continue; // parallel planes: no line to check against
      // A point on the line: fix the coordinate with the larger
      // coefficient in (pa.a - pb.a) * x + (pa.b - pb.b) * z + (pa.c - pb.c) = 0.
      const da = pa.a - pb.a;
      const db = pa.b - pb.b;
      const dc = pa.c - pb.c;
      // Shared segments between the two facets, in plane a's edge order.
      // q0/q1 are plane b's endpoints for the same segment, aligned to
      // p0/p1 (b's ring may run in either direction).
      const shared: Array<{ p0: Point; p1: Point; q0: Point; q1: Point; edgeIndex: number }> = [];
      for (let k = 0; k < a.points.length; k++) {
        const p0 = a.points[k]!;
        const p1 = a.points[(k + 1) % a.points.length]!;
        // The matching segment on plane j (either direction).
        let match: { q0: Point; q1: Point } | null = null;
        for (let m = 0; m < b.points.length; m++) {
          const q0 = b.points[m]!;
          const q1 = b.points[(m + 1) % b.points.length]!;
          if (sameSegment(p0, p1, q0, q1)) {
            match =
              planDistance(p0, q0) <= planDistance(p0, q1) ? { q0, q1 } : { q0: q1, q1: q0 };
            break;
          }
        }
        if (match) shared.push({ p0, p1, q0: match.q0, q1: match.q1, edgeIndex: k });
      }
      // A step border is not a seam: the surfaces never meet along
      // it, so there is no intersection line to be off from.
      if (isStepBorder(da, db, dc, shared)) continue;
      let flag: DrawingPlacementFlag | null = null;
      let pairLength = 0;
      checkedPairs++;
      for (const { p0, p1, q0, q1, edgeIndex } of shared) {
        const segLen = distance(p0, p1);
        pairLength += segLen;
        // A shared segment whose endpoints sit at materially
        // different heights on the two facets is a vertical-offset
        // junction (a step / pitch-change riser), not a crease: the
        // surfaces never meet along it, so there is no intersection
        // line for the drawn segment to be off from, and it is not
        // scored — the per-segment form of the step-border skip
        // above. A pair's seam can carry both kinds of stretch (a
        // crease stretch and an offset stretch, e.g. where the
        // drawing consolidates two coplanar facets into one plane);
        // scoring the offset stretch against the crease's line
        // flags metres of phantom deviation over the crease's real
        // sub-metre residual. The offset must hold at BOTH endpoints
        // with the same sign: a segment whose height disagreement
        // changes sign, or vanishes at either end, is one the
        // surfaces meet inside or at the end of, and it is scored.
        const dy0 = p0.y - q0.y;
        const dy1 = p1.y - q1.y;
        if (
          (dy0 >= STEP_OFFSET_MIN_FT && dy1 >= STEP_OFFSET_MIN_FT) ||
          (dy0 <= -STEP_OFFSET_MIN_FT && dy1 <= -STEP_OFFSET_MIN_FT)
        )
          continue;
        const midX = (p0.x + p1.x) / 2;
        const midZ = (p0.z + p1.z) / 2;
        let linePoint: Point;
        if (Math.abs(da) >= Math.abs(db)) {
          const x = -((db * midZ + dc) / da);
          linePoint = { x, y: pa.a * x + pa.b * midZ + pa.c, z: midZ };
        } else {
          const z = -((da * midX + dc) / db);
          linePoint = { x: midX, y: pa.a * midX + pa.b * z + pa.c, z };
        }
        const devAt = (p: Point) => {
          const v = sub(p, linePoint);
          const cr = cross(v, dir);
          return Math.hypot(cr.x, cr.y, cr.z) / dirLen;
        };
        const dev0 = devAt(p0);
        const dev1 = devAt(p1);
        const dev = Math.max(dev0, dev1);
        worstDevFt = Math.max(worstDevFt, dev);
        if (dev <= PLACEMENT_FLAG_THRESHOLD_FT) continue;
        const worst = dev0 >= dev1 ? p0 : p1;
        if (!flag) {
          flag = {
            planeA: a.name,
            planeB: b.name,
            edgeType: a.edges[edgeIndex] ?? "other",
            maxDevFt: dev,
            flaggedLengthFt: segLen,
            totalLengthFt: 0,
            worstPoint: { x: worst.x, z: worst.z },
            ringPoint: { x: midX, z: midZ },
          };
        } else {
          flag.flaggedLengthFt += segLen;
          if (dev > flag.maxDevFt) {
            flag.maxDevFt = dev;
            flag.worstPoint = { x: worst.x, z: worst.z };
            flag.ringPoint = { x: midX, z: midZ };
          }
        }
      }
      if (flag) {
        flag.totalLengthFt = pairLength;
        flags.push(flag);
      }
    }
  }
  flags.sort((x, y) => y.maxDevFt - x.maxDevFt);
  return { flags, checkedPairs, worstDevFt };
}

export type RoofShape = "gable" | "hip" | "flat" | "shed" | "mansard" | "complex";
export function roofPreset(shape: RoofShape, width = 40, length = 30, pitch = 6): RoofDrawing {
  if (!Number.isFinite(width) || width < 1 || width > 500)
    throw new Error("Roof width must be between 1 and 500 feet");
  if (!Number.isFinite(length) || length < 1 || length > 500)
    throw new Error("Roof length must be between 1 and 500 feet");
  if (!Number.isFinite(pitch) || pitch < 0 || pitch > 24)
    throw new Error("Roof pitch must be between 0:12 and 24:12");
  const w = width / 2,
    l = length / 2,
    h = ((width / 2) * pitch) / 12,
    base = 10;
  const point = (x: number, z: number, rise = 0): Point => ({ x, y: base + rise, z });
  const plane = (name: string, points: Point[], edges: EdgeType[]): RoofPlane => ({
    id: name,
    name,
    points,
    edges,
  });
  const sw = point(-w, -l),
    se = point(w, -l),
    ne = point(w, l),
    nw = point(-w, l);
  let planes: RoofPlane[] = [];
  if (shape === "flat")
    planes = [plane("Flat roof", [sw, se, ne, nw], ["eave", "eave", "eave", "eave"])];
  else if (shape === "shed")
    planes = [
      plane(
        "Shed roof",
        [sw, se, point(w, l, (length * pitch) / 12), point(-w, l, (length * pitch) / 12)],
        ["eave", "rake", "eave", "rake"],
      ),
    ];
  else if (shape === "hip") {
    const a = point(0, -Math.max(0, l - w), (Math.min(w, l) * pitch) / 12),
      b = point(0, Math.max(0, l - w), (Math.min(w, l) * pitch) / 12);
    if (length === width) {
      const apex = point(0, 0, (l * pitch) / 12);
      planes = [
        plane("South", [sw, se, apex], ["eave", "hip", "hip"]),
        plane("North", [ne, nw, apex], ["eave", "hip", "hip"]),
        plane("West", [nw, sw, apex], ["eave", "hip", "hip"]),
        plane("East", [se, ne, apex], ["eave", "hip", "hip"]),
      ];
    } else if (length < width) {
      const a2 = point(-Math.max(0, w - l), 0, (l * pitch) / 12),
        b2 = point(Math.max(0, w - l), 0, (l * pitch) / 12);
      planes = [
        plane("South", [sw, se, b2, a2], ["eave", "hip", "ridge", "hip"]),
        plane("North", [nw, a2, b2, ne], ["hip", "ridge", "hip", "eave"]),
        plane("West", [sw, a2, nw], ["hip", "hip", "eave"]),
        plane("East", [se, ne, b2], ["eave", "hip", "hip"]),
      ];
    } else
      planes = [
        plane("West", [sw, a, b, nw], ["hip", "ridge", "hip", "eave"]),
        plane("East", [se, ne, b, a], ["eave", "hip", "ridge", "hip"]),
        plane("South", [sw, se, a], ["eave", "hip", "hip"]),
        plane("North", [nw, b, ne], ["hip", "hip", "eave"]),
      ];
  } else if (shape === "mansard") {
    const inset = Math.min(w, l) * 0.3,
      rise = (inset * pitch) / 12;
    const a = point(-w + inset, -l + inset, rise),
      b = point(w - inset, -l + inset, rise),
      c = point(w - inset, l - inset, rise),
      d = point(-w + inset, l - inset, rise);
    planes = [
      plane("South", [sw, se, b, a], ["eave", "hip", "ridge", "hip"]),
      plane("East", [se, ne, c, b], ["eave", "hip", "ridge", "hip"]),
      plane("North", [ne, nw, d, c], ["eave", "hip", "ridge", "hip"]),
      plane("West", [nw, sw, a, d], ["eave", "hip", "ridge", "hip"]),
      plane("Upper flat", [a, b, c, d], ["ridge", "ridge", "ridge", "ridge"]),
    ];
  } else {
    const a = point(0, -l, h),
      b = point(0, l, h);
    planes = [
      plane("West plane", [sw, a, b, nw], ["rake", "ridge", "rake", "eave"]),
      plane("East plane", [a, se, ne, b], ["rake", "eave", "rake", "ridge"]),
    ];
  }
  if (shape === "complex") {
    const wing = roofPreset("hip", width / 2, length / 2, pitch);
    planes.push(
      ...wing.planes.map((p) => ({
        ...p,
        id: `wing-${p.id}`,
        name: `Wing ${p.name}`,
        points: p.points.map((v) => ({ ...v, x: v.x + width, y: v.y, z: v.z })),
      })),
    );
  }
  return {
    planes,
    penetrations: [],
    waste: 10,
    roof_type: "Metal Roof",
    notes: "",
    condition: "",
    verified: false,
  };
}
/** Per-plane quantities retain the geometry source instead of collapsing the roof to one total. */
export function roofPlaneTakeoff(raw: RoofDrawing) {
  const drawing = drawingSchema.parse(raw);
  return drawing.planes.map((plane) => {
    const info = planeInfo(plane);
    const edges: Record<EdgeType, number> = {
      eave: 0,
      rake: 0,
      ridge: 0,
      hip: 0,
      valley: 0,
      step: 0,
      wall: 0,
      pitch_change: 0,
      other: 0,
    };
    for (let index = 0; index < plane.points.length; index++) {
      const start = plane.points[index];
      const end = plane.points[(index + 1) % plane.points.length];
      const type = plane.edges[index];
      if (start && end && type) edges[type] += distance(start, end);
    }
    return {
      id: plane.id,
      name: plane.name,
      area_sqft: info.area,
      squares: info.area / 100,
      area_with_waste_sqft: info.area * (1 + drawing.waste / 100),
      pitch_rise_per_12: info.pitch,
      edges_lf: edges,
    };
  });
}

/**
 * Convert a saved drawing into manufacturer-reviewable material inputs.
 * Metal panel runs are emitted only for simple, rectangular gable facets with
 * one parallel eave/ridge pair of equal length. Complex facets stay manual.
 */
export function measuredMetalPlaneRuns(d: RoofDrawing) {
  if (d.roof_type !== "Metal Roof") return undefined;
  const runs: { eaveLengthFt: number; panelRunFt: number }[] = [];
  for (const plane of d.planes) {
    const eaves = plane.edges.flatMap((type, index) => (type === "eave" ? [index] : []));
    const ridges = plane.edges.flatMap((type, index) => (type === "ridge" ? [index] : []));
    if (eaves.length !== 1 || ridges.length !== 1 || plane.points.length !== 4) return undefined;
    const eaveIndex = eaves[0];
    const ridgeIndex = ridges[0];
    if (eaveIndex === undefined || ridgeIndex === undefined) return undefined;
    if ((eaveIndex + 2) % 4 !== ridgeIndex) return undefined;
    const edge = (index: number) => {
      const a = plane.points[index];
      const b = plane.points[(index + 1) % plane.points.length];
      if (!a || !b) return undefined;
      return { a, b, length: distance(a, b) };
    };
    const eave = edge(eaveIndex);
    const ridge = edge(ridgeIndex);
    if (!eave || !ridge || eave.length <= 0 || ridge.length <= 0) return undefined;
    // Equal, parallel eave/ridge edges indicate a constant panel run across the facet.
    const lengthTolerance = Math.max(0.1, eave.length * 0.01);
    if (Math.abs(eave.length - ridge.length) > lengthTolerance) return undefined;
    const ev = { x: eave.b.x - eave.a.x, z: eave.b.z - eave.a.z };
    const rv = { x: ridge.b.x - ridge.a.x, z: ridge.b.z - ridge.a.z };
    const cross2d = ev.x * rv.z - ev.z * rv.x;
    if (Math.abs(cross2d) > eave.length * ridge.length * 0.01) return undefined;
    const eaveMid = {
      x: (eave.a.x + eave.b.x) / 2,
      y: (eave.a.y + eave.b.y) / 2,
      z: (eave.a.z + eave.b.z) / 2,
    };
    const ridgeMid = {
      x: (ridge.a.x + ridge.b.x) / 2,
      y: (ridge.a.y + ridge.b.y) / 2,
      z: (ridge.a.z + ridge.b.z) / 2,
    };
    const panelRunFt = distance(eaveMid, ridgeMid);
    if (!Number.isFinite(panelRunFt) || panelRunFt <= 0) return undefined;
    runs.push({ eaveLengthFt: eave.length, panelRunFt });
  }
  return runs.length === d.planes.length && runs.length > 0 ? runs : undefined;
}

export function toMaterialReport(d: RoofDrawing) {
  const m = measureDrawing(d);
  const metalPlaneRuns = measuredMetalPlaneRuns(d);
  return {
    roof_type: d.roof_type,
    area_sqft: m.area,
    waste_pct: d.waste,
    ridge_lf: m.edges.ridge,
    hips_lf: m.edges.hip,
    valleys_lf: m.edges.valley,
    eaves_lf: m.edges.eave,
    rakes_lf: m.edges.rake,
    panel_width_in: 16,
    dominant_pitch: [...m.planes].sort((a, b) => b.area - a.area)[0]?.pitch ?? 0,
    pipes: d.penetrations.filter((p) => p.kind === "pipe" || p.kind === "vent").length,
    ...(metalPlaneRuns ? { metal_plane_runs: metalPlaneRuns } : {}),
  };
}

export type RoofReportAudit = {
  status: "ready" | "review" | "blocked";
  blockers: string[];
  warnings: string[];
  unclassifiedEdges: number;
  planeCount: number;
};

/**
 * Preflight checks for a customer-facing roof report.
 * This validates geometry and disclosure requirements; it does not certify field accuracy.
 */
export function auditRoofReport(raw: RoofDrawing): RoofReportAudit {
  const blockers: string[] = [];
  const warnings: string[] = [];
  let unclassifiedEdges = 0;
  let planeCount = 0;
  try {
    const drawing = drawingSchema.parse(raw);
    planeCount = drawing.planes.length;
    const measurement = measureDrawing(drawing);
    unclassifiedEdges = drawing.planes.reduce(
      (total, plane) => total + plane.edges.filter((edge) => edge === "other").length,
      0,
    );
    if (measurement.area <= 0 || !Number.isFinite(measurement.area))
      blockers.push("Roof area could not be calculated.");
    if (drawing.planes.some((plane) => plane.points.length !== plane.edges.length))
      blockers.push("One or more roof planes have missing edge classifications.");
    if (unclassifiedEdges > 0)
      warnings.push(`${unclassifiedEdges} roof boundary edge(s) remain unclassified.`);
    if (drawing.service_area_check && !drawing.service_area_check.within_tolerance)
      warnings.push(
        `Drawing area differs from the detection service total by ${Math.abs(
          drawing.service_area_check.delta_pct,
        ).toFixed(1)}% (service ${drawing.service_area_check.service_area_sqft.toFixed(
          1,
        )} sq ft vs drawing ${drawing.service_area_check.converted_area_sqft.toFixed(
          1,
        )} sq ft) — verify before use.`,
      );
    if (!drawing.geo_reference) warnings.push("No geographic origin is saved with this drawing.");
    if (drawing.accuracy !== "site_verified")
      warnings.push("Measurements are not marked as site verified.");
    if (!drawing.verified) warnings.push("The drawing has not been marked as owner reviewed.");
    if (measurement.planes.some((plane) => plane.pitch <= 0) && drawing.roof_type !== "Flat Roof")
      warnings.push("A zero-pitch plane exists on a non-flat roofing system; confirm pitch.");
  } catch (error) {
    blockers.push(error instanceof Error ? error.message : "Roof geometry failed validation.");
  }
  return {
    status: blockers.length ? "blocked" : warnings.length ? "review" : "ready",
    blockers,
    warnings,
    unclassifiedEdges,
    planeCount,
  };
}
