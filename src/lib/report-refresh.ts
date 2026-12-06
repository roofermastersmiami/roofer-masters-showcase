import {
  measureDrawing,
  type EdgeType,
  type Point,
  type RoofDrawing,
  type RoofPlane,
} from "@/lib/roof-geometry";
import { BROWARD_AERIAL_EXTENT } from "@/lib/satellite-map";

/**
 * Automatic report refresh — the standing rule (Fredy, 2026-12-04):
 * when the measurement/drawing pipeline is fixed or improved,
 * existing reports update THEMSELVES. The owner never reruns a
 * measurement by hand to get a corrected drawing/PDF, and an owner
 * hand-edited or reviewed drawing is never overwritten by a
 * refresh.
 *
 * How a report's freshness is known, from stored state alone:
 *
 *  - Every pipeline-produced drawing carries a `pipeline` stamp in
 *    its geometry (see roof-geometry.ts): the MEASUREMENT_PIPELINE_
 *    VERSION that produced it, its origin, and the payload's
 *    drawing_ready flag. Drawings saved before the stamp existed
 *    are legacy version 0; their origin is read from the detection
 *    signature the converter has always written (service edge
 *    totals / the public-LiDAR accuracy marker). A hand edit
 *    through Edit Sketch strips the service edge totals, and a
 *    hand trace never carries the LiDAR marker, so legacy owner
 *    work still reads as owner work.
 *  - The order row carries the refresh bookkeeping (migration
 *    0072): the REPORT_PIPELINE_GENERATION the report was last
 *    brought fully current under, the measurement version its
 *    drawing was produced or probe-verified under, a state, a
 *    plain-language note for the report card, and the last attempt
 *    time (the sweep backs off between attempts, so a pipeline
 *    that is not fixed yet is retried later — never in a hot loop,
 *    and never as a silent failure).
 *
 * The sweep itself lives in the background engine
 * (src/components/dashboard/use-auto-finish.ts), which plans each
 * finished report through planReportRefresh below and runs the
 * re-measure lane one report at a time through refreshRoofReport
 * (src/lib/auto-finish.ts) — the detection service measures one
 * roof at a time, so refreshes never blast it in parallel.
 *
 * Version bumps: bump MEASUREMENT_PIPELINE_VERSION whenever the
 * fitting or the CRM converter changes what a measurement produces
 * (a service-side drawing fix included — the service payload
 * carries no version of its own, so the CRM constant is the
 * signal), and bump REPORT_PIPELINE_GENERATION on any pipeline
 * change at all, the PDF renderer included. A drawing-pipeline
 * bump re-measures stale pipeline drawings in the background; a
 * generation-only bump just regenerates their PDFs from the stored
 * drawings.
 *
 * Measurement-version history:
 *  - 2: the 2602 phantom-facet fix (PRs #336/#337).
 *  - 3: the 5j totals change (PR #366): edge totals are measured
 *    on the emitted rings with the service's geometric seam
 *    classifier, a cover_junction class separates patio-cover
 *    tie-ins from true valleys, and every service drawing
 *    carries the service-area comparison. Stored drawings
 *    stamped ≤2 re-measure; when the fresh fit is the same roof
 *    with different totals the sweep takes the new totals only
 *    (see totalsOnlyUpdate) instead of churning a new geometry.
 *
 * Generation history:
 *  - 1: the refresh engine itself (PR #323).
 *  - 2: the report-aerial extent fix (PRs #327/#328). The ArcGIS
 *    exportImage fetch silently expanded the latitude span of
 *    every Miami-Dade (Woolpert2025) and FPAC NAIP cover photo
 *    (~x1.10 at Miami latitude), so covers printed before the fix
 *    show the sketch stretched ~10% vertically against the house.
 *    The fetch now crops the raster back to the requested window,
 *    and a regenerated PDF re-fetches its cover through the fixed
 *    code whenever the drawing carries no stored aerial photo of
 *    its own (the PDF photo assembly only reuses a photo the
 *    drawing itself carries). A report stale on BOTH the
 *    generation and the measurement version redraws first — the
 *    cheap local regeneration lands the corrected cover at once —
 *    and the sweep re-measures it on the next pass; a re-measure
 *    verdict alone could otherwise mark the report current
 *    ("verified") without ever regenerating its PDF. The engine
 *    also drops the workspace's cached cover photo of an affected
 *    report when it regenerates that report's PDF, so the House
 *    photo view re-fetches the corrected photo instead of serving
 *    the stretched cached copy forever (see
 *    aerialCoverFromAffectedFetch).
 */

export const MEASUREMENT_PIPELINE_VERSION = 3;
export const REPORT_PIPELINE_GENERATION = 2;

/** How long the sweep waits before retrying a report whose last
 * refresh attempt could not produce a better drawing. */
export const REFRESH_RETRY_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** A re-measured roof centred farther than this (plan feet) from
 * the stored drawing's centre is treated as a different building:
 * the refresh keeps the stored drawing rather than risk replacing
 * a report with the neighbour's roof — the wrong-house failure the
 * pin work exists to prevent. */
export const REFRESH_MAX_CENTROID_SHIFT_FT = 30;

export type RefreshState = "current" | "awaiting_pipeline" | "kept_owner_edited" | "failed";

export type ReportRefreshFields = {
  refresh_generation: number;
  refresh_measurement_version: number;
  refresh_state: RefreshState;
  refresh_note: string | null;
  refresh_attempted_at: string | null;
  /** When another session claimed this report for a refresh that
   * is (as far as anyone can tell) still running — migration
   * 0087. The claim is taken atomically in the database (see
   * claimReportRefresh) and expires on REFRESH_RETRY_INTERVAL_MS,
   * so a crashed session never locks a report forever; while a
   * claim is fresh the sweep plans nothing for the report. */
  refresh_claimed_at: string | null;
};

const REFRESH_STATES: readonly RefreshState[] = [
  "current",
  "awaiting_pipeline",
  "kept_owner_edited",
  "failed",
];

/**
 * Read the refresh bookkeeping off an order row. The columns are
 * added by migration 0072; the generated Supabase types lag behind
 * (the same situation as 0071's catalog columns), and a row read
 * before the migration lands simply carries none of them — every
 * field then falls back to its legacy default (generation 0,
 * state "current", never attempted), which is exactly how a
 * pre-migration report should be treated.
 */
export function refreshFieldsOf(order: Record<string, unknown>): ReportRefreshFields {
  const generation = order["refresh_generation"];
  const measurementVersion = order["refresh_measurement_version"];
  const state = order["refresh_state"];
  const note = order["refresh_note"];
  const attemptedAt = order["refresh_attempted_at"];
  const claimedAt = order["refresh_claimed_at"];
  return {
    refresh_generation:
      typeof generation === "number" && Number.isFinite(generation) ? generation : 0,
    refresh_measurement_version:
      typeof measurementVersion === "number" && Number.isFinite(measurementVersion)
        ? measurementVersion
        : 0,
    refresh_state:
      typeof state === "string" && (REFRESH_STATES as readonly string[]).includes(state)
        ? (state as RefreshState)
        : "current",
    refresh_note: typeof note === "string" && note.trim() ? note : null,
    refresh_attempted_at: typeof attemptedAt === "string" && attemptedAt ? attemptedAt : null,
    refresh_claimed_at: typeof claimedAt === "string" && claimedAt ? claimedAt : null,
  };
}

export type DrawingProvenance = {
  source: "pipeline" | "owner";
  /** MEASUREMENT_PIPELINE_VERSION the drawing was produced under (0 = legacy/unstamped). */
  version: number;
  /** The producing payload's drawing_ready flag; null when unknown (legacy or hand-made). */
  drawingReady: boolean | null;
};

/**
 * Where a stored drawing came from. A reviewed drawing (verified)
 * is owner work whatever its stamp says; a stamped owner_edit /
 * manual origin is owner work; a stamped pipeline origin is
 * pipeline work. For legacy (unstamped) drawings the detection
 * signature decides: service edge totals or the public-LiDAR
 * accuracy marker mean the pipeline produced it, and their absence
 * means a person drew or traced it.
 */
export function drawingProvenance(drawing: RoofDrawing): DrawingProvenance {
  if (drawing.verified) return { source: "owner", version: 0, drawingReady: null };
  const stamp = drawing.pipeline;
  if (stamp) {
    const drawingReady = stamp.drawing_ready ?? null;
    if (stamp.origin === "owner_edit" || stamp.origin === "manual") {
      return { source: "owner", version: stamp.version, drawingReady };
    }
    return { source: "pipeline", version: stamp.version, drawingReady };
  }
  if (drawing.service_edge_lengths_lf || drawing.accuracy === "public_lidar_estimate") {
    return { source: "pipeline", version: 0, drawingReady: null };
  }
  return { source: "owner", version: 0, drawingReady: null };
}

/**
 * A drawing the automatic refresh must never supersede: the report
 * was owner-reviewed (the order carries the reviewed status — a
 * drawing save with verified=true is what sets it), the drawing
 * itself is marked reviewed, or the drawing is owner work (hand
 * edited, hand drawn or traced). Pipeline revisions stay immutable
 * in the parent chain either way; "never overwrite" here means the
 * refresh never makes a different drawing the report's current one.
 */
export function isOwnerAuthoritative(order: { status: string }, drawing: RoofDrawing): boolean {
  if (order.status === "reviewed") return true;
  return drawingProvenance(drawing).source === "owner";
}

/** The note left on a report whose drawing was kept by the guardrail. */
export const KEPT_OWNER_EDITED_NOTE =
  "A newer measurement pipeline is available, but this drawing was kept because it was edited or reviewed by hand. It will not be updated automatically.";

/**
 * Whether this drawing's report cover photo came from the aerial
 * fetch path the extent fix (PRs #327/#328, generation 2) repaired:
 * the ArcGIS exportImage chain — Miami-Dade's Woolpert2025 service
 * and the FPAC NAIP fallback every non-Broward chain ends at. That
 * is exactly the `aerialCountyFor` split in report-aerial.server.ts
 * (a server-only module the browser bundle cannot import): inside
 * the Broward tile service's extent the cover is the county tile
 * stitch — square-Mercator tiles, never extent-expanded, NOT
 * affected; everywhere else the chain is exportImage-only, so a
 * photo fetched for the report before the fix carries the ~10%
 * vertical stretch. A drawing with no geographic origin never had
 * a server-fetched cover (the PDF assembly fetches only for a
 * geo-referenced drawing), so it is not affected either.
 *
 * The engine uses this to decide whether regenerating a report's
 * PDF must also drop the workspace's cached cover photo
 * (roof-report/<orderId>/aerial-cover.jpg): that cache is written
 * only from a successful server fetch, carries no source metadata,
 * and is never invalidated by anything else, so without the drop
 * the House photo view would serve the stretched copy forever.
 * Dropping it is safe: the view falls back to a fresh fetch
 * through the fixed code and re-caches the corrected photo.
 */
export function aerialCoverFromAffectedFetch(drawing: RoofDrawing): boolean {
  const reference = drawing.geo_reference;
  if (!reference) return false;
  const { originLatitude: latitude, originLongitude: longitude } = reference;
  const inBrowardExtent =
    latitude >= BROWARD_AERIAL_EXTENT.minLat &&
    latitude <= BROWARD_AERIAL_EXTENT.maxLat &&
    longitude >= BROWARD_AERIAL_EXTENT.minLon &&
    longitude <= BROWARD_AERIAL_EXTENT.maxLon;
  return !inBrowardExtent;
}

/** The note left on a report whose re-measure could not yet beat the stored drawing. */
export const AWAITING_PIPELINE_NOTE =
  "Automatic update pending: the measurement service cannot draw this whole roof yet. This report will update itself when it can — no action needed.";

export type RefreshPlan =
  | { action: "none" }
  | { action: "note-kept" }
  | { action: "redraw" }
  | { action: "remeasure"; reason: "deficient" | "awaiting-retry" | "stale-measurement" };

/**
 * Decide what the sweep should do with one finished report, from
 * stored state alone. Pure and total: every input the engine has
 * (the order row, its parsed current drawing, the clock) goes in,
 * one plan comes out, and plans are idempotent — running the same
 * plan twice changes nothing the second time.
 *
 * Only finished reports are planned here: a report with no PDF or
 * no drawing belongs to the normal auto-finish chain, and an
 * external-provider report is fulfilled by its provider, never by
 * the detection service.
 */
export function planReportRefresh(input: {
  order: {
    provider: string;
    status: string;
    file_path: string | null;
    drawing_id: string | null;
  } & ReportRefreshFields;
  drawing: RoofDrawing | null;
  now: number;
  /**
   * The server-side finisher tick resumes its own multi-tick
   * refresh past its own claim: a fresh refresh claim means
   * another session is refreshing, unless the caller proves the
   * claim is the tick's own in-flight refresh. The browser engine
   * never passes this — its chain runs in one session and the
   * claim gate must keep applying to it.
   */
  ignoreClaim?: boolean;
}): RefreshPlan {
  const { order, drawing, now } = input;
  if (order.provider !== "manual") return { action: "none" };
  if (order.status === "cancelled") return { action: "none" };
  if (!order.file_path || !order.drawing_id || !drawing) return { action: "none" };

  const provenance = drawingProvenance(drawing);
  const measurementVersion = Math.max(provenance.version, order.refresh_measurement_version);
  const staleMeasurement = measurementVersion < MEASUREMENT_PIPELINE_VERSION;
  const staleGeneration = order.refresh_generation < REPORT_PIPELINE_GENERATION;
  const deficient = provenance.drawingReady === false;
  const attemptedAtMs = order.refresh_attempted_at ? Date.parse(order.refresh_attempted_at) : NaN;
  const backoffActive =
    Number.isFinite(attemptedAtMs) && now - attemptedAtMs < REFRESH_RETRY_INTERVAL_MS;
  // A fresh claim means another session is refreshing this report
  // right now (migration 0087): plan no re-measure for it. The
  // claim expires on the same interval as the retry backoff, so a
  // session that died mid-refresh only ever delays the report by
  // one interval. The redraw lane needs no gate — it saves no
  // drawing, and its attach reconciles against fresh reads.
  const claimedAtMs = order.refresh_claimed_at ? Date.parse(order.refresh_claimed_at) : NaN;
  const claimActive =
    !input.ignoreClaim &&
    Number.isFinite(claimedAtMs) &&
    now - claimedAtMs < REFRESH_RETRY_INTERVAL_MS;

  if (isOwnerAuthoritative(order, drawing)) {
    // Nothing to do while the report is current; once the pipeline
    // moves past it, leave the visible note exactly once (the
    // durable state makes later sweeps plan "none").
    if (!deficient && !staleMeasurement && !staleGeneration) return { action: "none" };
    if (order.refresh_state === "kept_owner_edited") return { action: "none" };
    return { action: "note-kept" };
  }
  if (provenance.source !== "pipeline") return { action: "none" };

  if (deficient) {
    // The fitted planes never covered the whole roof (2602's class):
    // re-measure until the pipeline produces a complete drawing,
    // backing off between attempts so an unfixed service is retried
    // later instead of being hammered.
    return backoffActive || claimActive
      ? { action: "none" }
      : { action: "remeasure", reason: "deficient" };
  }
  if (order.refresh_state === "awaiting_pipeline") {
    // A previous attempt (often the legacy probe) found this roof
    // still not fully drawable; retry on the same backoff.
    return backoffActive || claimActive
      ? { action: "none" }
      : { action: "remeasure", reason: "awaiting-retry" };
  }
  if (staleMeasurement) {
    // The drawing predates the current fitting/converter version:
    // re-measure it in the background. A chain error parks the
    // report as "failed" and the backoff gates the retry. When the
    // report generation is stale too, the cheap local redraw goes
    // first: it lands whatever the generation carries (generation
    // 2: the corrected cover photo) immediately, and the sweep
    // re-measures on the next pass — a re-measure verdict of
    // "verified" would otherwise mark the report fully current
    // without ever regenerating its PDF.
    if (order.refresh_state === "failed" && backoffActive) return { action: "none" };
    if (staleGeneration) return { action: "redraw" };
    if (claimActive) return { action: "none" };
    return { action: "remeasure", reason: "stale-measurement" };
  }
  if (staleGeneration) {
    // Only the report generation moved (e.g. a PDF renderer fix):
    // the stored drawing is still the pipeline's best, so the cheap
    // local path suffices — regenerate the PDF from it.
    return { action: "redraw" };
  }
  return { action: "none" };
}

/** The seven edge classes the service totals, in feet. */
export type EdgeTotals = {
  ridge: number;
  hip: number;
  valley: number;
  eave: number;
  rake: number;
  pitch_change: number;
  cover_junction: number;
};

const EDGE_TOTAL_KEYS: readonly (keyof EdgeTotals)[] = [
  "ridge",
  "hip",
  "valley",
  "eave",
  "rake",
  "pitch_change",
  "cover_junction",
];

/** The service totals of one drawing, normalized across all seven
 * classes (cover_junction absent → 0: a pre-5j drawing). Null when
 * the drawing carries no service totals at all. */
export function edgeTotalsOf(drawing: RoofDrawing): EdgeTotals | null {
  const totals = drawing.service_edge_lengths_lf;
  if (!totals) return null;
  return {
    ridge: totals.ridge,
    hip: totals.hip,
    valley: totals.valley,
    eave: totals.eave,
    rake: totals.rake,
    pitch_change: totals.pitch_change,
    cover_junction: totals.cover_junction ?? 0,
  };
}

/** Whether two (present) totals differ materially: any class off
 * by more than half a foot. Half a foot is the noise floor of the
 * ring measurements — a real 5j reclassification (2602's valley
 * moved ~28 ft) dwarfs it, while rounding on an unchanged fit
 * stays far below it. */
export function totalsDiffer(a: EdgeTotals, b: EdgeTotals): boolean {
  return EDGE_TOTAL_KEYS.some((key) => Math.abs(a[key] - b[key]) > 0.5);
}

export type DrawingFacts = {
  planes: number;
  areaSqFt: number;
  drawingReady: boolean | null;
  centroid: { x: number; z: number };
  /** Service edge totals, normalized across all seven classes;
   * null when the drawing carries none. */
  totals: EdgeTotals | null;
  /** Whether the drawing carries the 5j service-area comparison. */
  hasServiceAreaCheck: boolean;
};

/** The comparison facts of one drawing, in its own local-feet frame. */
export function drawingFacts(drawing: RoofDrawing): DrawingFacts {
  const measured = measureDrawing(drawing);
  let areaSqFt = 0;
  for (const plane of measured.planes) areaSqFt += plane.area;
  let x = 0;
  let z = 0;
  let count = 0;
  for (const plane of drawing.planes) {
    for (const point of plane.points) {
      x += point.x;
      z += point.z;
      count += 1;
    }
  }
  return {
    planes: drawing.planes.length,
    areaSqFt,
    drawingReady: drawingProvenance(drawing).drawingReady,
    centroid: count ? { x: x / count, z: z / count } : { x: 0, z: 0 },
    totals: edgeTotalsOf(drawing),
    hasServiceAreaCheck: drawing.service_area_check != null,
  };
}

export type RemeasureVerdict = "accept" | "verified" | "keep" | "totals";

/**
 * Judge a fresh measurement against the drawing a report already
 * carries. Conservative by design — a refresh may only replace a
 * report with a drawing that is demonstrably at least as complete:
 *
 *  - "accept": the candidate is the same building and strictly
 *    more complete (the payload now draws the whole roof when the
 *    stored one was deficient or legacy, or it found more planes
 *    without losing meaningful area).
 *  - "verified": the candidate matches the stored drawing (same
 *    plane count, area within tolerance) — the stored drawing
 *    already is what the current pipeline produces, so the report
 *    is marked current without churning a new revision into it.
 *  - "totals": the candidate is the same roof with the same
 *    shape, but its 5j totals moved materially (or it carries the
 *    service-area comparison the stored drawing lacks) — the
 *    report takes the new totals without redrawing its geometry
 *    (see totalsOnlyUpdate). Without this verdict a plain version
 *    bump would re-measure every stored report and then mark it
 *    "verified", leaving the stale totals on file forever.
 *  - "keep": anything else — a different building (centroid
 *    guard), a still-deficient fit with nothing new found, or a
 *    smaller/worse result. The stored report stays exactly as it
 *    was; the sweep records the attempt and retries later when the
 *    stored drawing was the deficient kind.
 */
export function evaluateRemeasure(stored: DrawingFacts, candidate: DrawingFacts): RemeasureVerdict {
  const shiftFt = Math.hypot(
    candidate.centroid.x - stored.centroid.x,
    candidate.centroid.z - stored.centroid.z,
  );
  if (shiftFt > REFRESH_MAX_CENTROID_SHIFT_FT) return "keep";
  if (candidate.drawingReady === true) {
    if (stored.drawingReady === false) return "accept";
    if (
      stored.drawingReady === null &&
      candidate.planes >= stored.planes &&
      candidate.areaSqFt >= stored.areaSqFt * 0.9
    ) {
      // A legacy drawing was produced by the not-ready conversion
      // path (snap/trim surgery); a ready payload redraws the same
      // roof cleanly, so the replacement is the improvement even
      // when the plane count and area barely move.
      return "accept";
    }
    if (candidate.planes > stored.planes && candidate.areaSqFt >= stored.areaSqFt * 0.85) {
      return "accept";
    }
    if (
      candidate.planes === stored.planes &&
      Math.abs(candidate.areaSqFt - stored.areaSqFt) <= stored.areaSqFt * 0.05
    ) {
      // Same roof, same shape — but the 5j pipeline measures its
      // edge totals on the emitted rings, so a pre-5j drawing can
      // carry stale totals (2602's valley 72.0 ft was 44.1 ft of
      // true valley + 27.8 ft of patio-cover junctions) and no
      // service-area comparison at all. When the totals moved
      // materially — or the candidate carries the comparison the
      // stored drawing lacks — the report takes the new totals
      // without redrawing its geometry (totalsOnlyUpdate). A
      // candidate with no totals of its own cannot move anything,
      // so it verifies exactly as before.
      const totalsChanged =
        (stored.totals === null && candidate.totals !== null) ||
        (stored.totals !== null &&
          candidate.totals !== null &&
          totalsDiffer(stored.totals, candidate.totals));
      const checkAppeared = !stored.hasServiceAreaCheck && candidate.hasServiceAreaCheck;
      if (totalsChanged || checkAppeared) return "totals";
      return "verified";
    }
    return "keep";
  }
  // The pipeline still cannot draw this roof whole. More planes
  // than the stored drawing is still real progress (2602's missing
  // hip faces) — take it, and the sweep keeps watching the report
  // because the new drawing is stamped not-ready too.
  if (candidate.planes > stored.planes && candidate.areaSqFt >= stored.areaSqFt * 0.85) {
    return "accept";
  }
  return "keep";
}

/** The centroid of one plane's points, in local feet (x/z plan). */
function planeCentroid(plane: RoofPlane): { x: number; z: number } {
  let x = 0;
  let z = 0;
  for (const point of plane.points) {
    x += point.x;
    z += point.z;
  }
  return { x: x / plane.points.length, z: z / plane.points.length };
}

/**
 * Transplant the candidate's per-segment edge classes onto the
 * stored drawing's planes — the stored points stay verbatim. A
 * stored plane takes the classes of the candidate plane that is
 * its mutual nearest centroid match (within 3 ft); a plane with
 * no such match keeps its stored classes. Mutuality matters: at
 * a T-junction one candidate plane can be nearest to two stored
 * planes, and only the mutual pair is a real correspondence.
 *
 * The mapping is GEOMETRIC, per segment — not by ring index.
 * The candidate's ring for the same facet can be re-cut between
 * pipeline versions (2602 W 71st Pl, Dec 2026: the stored
 * facet-2 ring has 13 points, the 5j candidate's has 12), and an
 * index copy would either refuse the whole plane — leaving its
 * stale pre-5j classes next to neighbours that took the new
 * ones, so the shared seam carries two classes and the save
 * throws "Shared edges must have matching classifications" — or
 * scramble the classes when the rings start at different
 * vertices. Instead each stored segment takes the class of the
 * one candidate segment it lies on (the converter's own
 * on-segment test: both endpoints within 0.1 ft of the
 * candidate segment's line, inside its span). A segment that
 * lies on none — or on two, because it spans a candidate split
 * at a T-junction — keeps its stored class; the reconciliation
 * below settles any seam it then disagrees on.
 */
function transplantPlaneClasses(
  storedPlanes: RoofPlane[],
  candidatePlanes: RoofPlane[],
): RoofPlane[] {
  const storedCentroids = storedPlanes.map(planeCentroid);
  const candidateCentroids = candidatePlanes.map(planeCentroid);
  const distance = (a: { x: number; z: number }, b: { x: number; z: number }) =>
    Math.hypot(a.x - b.x, a.z - b.z);
  const nearestCandidate = (i: number): number => {
    let best = -1;
    let bestDist = Infinity;
    for (let j = 0; j < candidatePlanes.length; j++) {
      const d = distance(storedCentroids[i]!, candidateCentroids[j]!);
      if (d < bestDist) {
        bestDist = d;
        best = j;
      }
    }
    return bestDist <= 3 ? best : -1;
  };
  const nearestStored = (j: number): number => {
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i < storedPlanes.length; i++) {
      const d = distance(candidateCentroids[j]!, storedCentroids[i]!);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return bestDist <= 3 ? best : -1;
  };
  // Whether a stored segment lies on one candidate segment, in
  // plan (the two sides of a seam share plan endpoints exactly
  // but sit on different fitted planes, so elevations differ by
  // centimetres — the same test the converter uses to stamp the
  // service's classes onto its rings).
  const liesOn = (p: Point, q: Point, a: Point, b: Point): boolean => {
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const segLenSq = abx * abx + abz * abz;
    if (segLenSq <= 0) return false;
    const onSegment = (pt: Point): boolean => {
      const t = ((pt.x - a.x) * abx + (pt.z - a.z) * abz) / segLenSq;
      if (t < -0.02 || t > 1.02) return false;
      return Math.hypot(pt.x - (a.x + t * abx), pt.z - (a.z + t * abz)) <= 0.1;
    };
    return onSegment(p) && onSegment(q);
  };
  return storedPlanes.map((plane, i) => {
    const j = nearestCandidate(i);
    if (j < 0 || nearestStored(j) !== i) return plane;
    const match = candidatePlanes[j]!;
    const edges = plane.edges.map((storedClass, k) => {
      const p = plane.points[k]!;
      const q = plane.points[(k + 1) % plane.points.length]!;
      let claimed: EdgeType | null = null;
      for (let s = 0; s < match.points.length; s++) {
        const a = match.points[s]!;
        const b = match.points[(s + 1) % match.points.length]!;
        if (!liesOn(p, q, a, b)) continue;
        if (claimed !== null) return storedClass; // spans a split: ambiguous
        claimed = match.edges[s]!;
      }
      return claimed ?? storedClass;
    });
    return { ...plane, edges };
  });
}

/**
 * Fixed precedence for a shared edge whose two sides both took
 * fresh classes that still disagree (a re-cut ring mapped the
 * two sides onto different parts of a split candidate seam).
 * Arbitrary but deterministic — the service totals, the numbers
 * that matter, come from the candidate wholesale, so this only
 * decides the seam's displayed label, never a total.
 */
const SHARED_EDGE_PRECEDENCE: readonly EdgeType[] = [
  "ridge",
  "valley",
  "hip",
  "pitch_change",
  "step",
  "eave",
  "rake",
  "wall",
  "other",
];

/**
 * Reconcile the shared-edge classes of a transplanted drawing:
 * one class per shared physical edge, both facets agreeing, so
 * the drawing always passes the geometry validation at save
 * time. Segments are grouped by the plan-endpoint match the
 * validator itself uses (0.05 ft); within a group whose classes
 * disagree, the class a side took from the candidate wins over
 * a side that kept its stored class — the fresh 5j verdict beats
 * the stale one (2602: the patio-cover seam is a pitch_change
 * on the transplanted side, the hip the stored facet-2 kept).
 * When both sides took fresh classes that disagree, the fixed
 * precedence above picks one. A group where nothing changed
 * cannot disagree — the stored drawing measured cleanly — and
 * is left alone. Pure: neither input is mutated.
 */
function reconcileSharedEdgeClasses(
  storedPlanes: RoofPlane[],
  updatedPlanes: RoofPlane[],
): RoofPlane[] {
  type SegmentRef = {
    planeIndex: number;
    segmentIndex: number;
    a: Point;
    b: Point;
    type: EdgeType;
    changed: boolean;
  };
  const segments: SegmentRef[] = [];
  updatedPlanes.forEach((plane, planeIndex) => {
    const stored = storedPlanes[planeIndex];
    plane.points.forEach((a, segmentIndex) => {
      const b = plane.points[(segmentIndex + 1) % plane.points.length]!;
      segments.push({
        planeIndex,
        segmentIndex,
        a,
        b,
        type: plane.edges[segmentIndex]!,
        changed: stored !== undefined && stored.edges[segmentIndex] !== plane.edges[segmentIndex],
      });
    });
  });
  const planDistance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
  const sameSegment = (a: Point, b: Point, c: Point, d: Point) =>
    (planDistance(a, c) <= 0.05 && planDistance(b, d) <= 0.05) ||
    (planDistance(a, d) <= 0.05 && planDistance(b, c) <= 0.05);
  // Union-find over segments sharing one physical line (different
  // planes only — a plane's own ring never disagrees with itself).
  const parent = segments.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root]!;
    while (parent[index] !== index) {
      const next = parent[index]!;
      parent[index] = root;
      index = next;
    }
    return root;
  };
  for (let i = 0; i < segments.length; i++) {
    for (let j = i + 1; j < segments.length; j++) {
      const first = segments[i]!;
      const second = segments[j]!;
      if (first.planeIndex === second.planeIndex) continue;
      if (!sameSegment(first.a, first.b, second.a, second.b)) continue;
      const rootI = find(i);
      const rootJ = find(j);
      if (rootI !== rootJ) parent[rootI] = rootJ;
    }
  }
  const groups = new Map<number, SegmentRef[]>();
  segments.forEach((segment, index) => {
    const root = find(index);
    groups.set(root, [...(groups.get(root) ?? []), segment]);
  });
  const resolved = new Map<string, EdgeType>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const classes = new Set(group.map((segment) => segment.type));
    if (classes.size < 2) continue;
    const changedClasses = [...new Set(group.filter((s) => s.changed).map((s) => s.type))];
    let winner: EdgeType | null = null;
    if (changedClasses.length === 1) {
      winner = changedClasses[0]!;
    } else if (changedClasses.length > 1) {
      winner =
        SHARED_EDGE_PRECEDENCE.find((type) => changedClasses.includes(type)) ?? changedClasses[0]!;
    }
    if (!winner) continue;
    for (const segment of group) {
      resolved.set(`${segment.planeIndex}:${segment.segmentIndex}`, winner);
    }
  }
  if (resolved.size === 0) return updatedPlanes;
  return updatedPlanes.map((plane, planeIndex) => {
    const edges = plane.edges.map((type, segmentIndex) => {
      const winner = resolved.get(`${planeIndex}:${segmentIndex}`);
      return winner ?? type;
    });
    return edges.every((type, index) => type === plane.edges[index]) ? plane : { ...plane, edges };
  });
}

/**
 * Recompute the 5j service-area comparison for a drawing whose
 * geometry is kept but whose service headline moved: the
 * candidate's headline against THIS drawing's measured area, with
 * the converter's rounding and 1% tolerance (see
 * detectedFacetsToDrawing). When the candidate carries no
 * headline, or the stored geometry cannot be measured, the stored
 * check stands — a totals update never invents a comparison.
 */
function recomputeAreaCheck(
  stored: RoofDrawing,
  candidate: RoofDrawing,
): RoofDrawing["service_area_check"] {
  const headline = candidate.service_area_check?.service_area_sqft;
  if (!headline) return stored.service_area_check;
  let convertedArea: number | null = null;
  try {
    convertedArea = measureDrawing(stored).area;
  } catch {
    convertedArea = null;
  }
  if (!convertedArea || convertedArea <= 0) return stored.service_area_check;
  const deltaPct = ((convertedArea - headline) / headline) * 100;
  return {
    service_area_sqft: headline,
    converted_area_sqft: Math.round(convertedArea * 10) / 10,
    delta_pct: Math.round(deltaPct * 100) / 100,
    within_tolerance: Math.abs(deltaPct) <= 1,
  };
}

/**
 * Update one drawing's totals from a fresh candidate, keeping its
 * geometry verbatim: per-segment edge classes transplanted from
 * the matching candidate planes (geometrically, so a re-cut ring
 * still transfers), the service edge totals taken from the
 * candidate, and the service-area comparison recomputed against
 * this drawing's own measured area. Shared edges are reconciled
 * to one class per seam before the drawing is returned, so the
 * geometry validation at save time can never reject a transplant
 * for two sides of one seam disagreeing. The stamp becomes
 * the current pipeline version under the pipeline_refresh origin,
 * with drawing_ready carried from the stored stamp — the roof
 * itself was not re-measured into a new shape, so its readiness
 * is the stored drawing's own.
 */
function updateDrawingTotals(stored: RoofDrawing, candidate: RoofDrawing): RoofDrawing {
  const updated: RoofDrawing = {
    ...stored,
    planes: reconcileSharedEdgeClasses(
      stored.planes,
      transplantPlaneClasses(stored.planes, candidate.planes),
    ),
    ...(candidate.service_edge_lengths_lf
      ? { service_edge_lengths_lf: candidate.service_edge_lengths_lf }
      : {}),
    pipeline: {
      version: MEASUREMENT_PIPELINE_VERSION,
      origin: "pipeline_refresh" as const,
      ...(stored.pipeline?.drawing_ready !== undefined
        ? { drawing_ready: stored.pipeline.drawing_ready }
        : candidate.pipeline?.drawing_ready !== undefined
          ? { drawing_ready: candidate.pipeline.drawing_ready }
          : {}),
    },
  };
  const check = recomputeAreaCheck(stored, candidate);
  return check ? { ...updated, service_area_check: check } : updated;
}

/**
 * Build the totals-only revision of a stored drawing from a fresh
 * candidate: the stored geometry (plane points, detached
 * structures, photos, notes — everything the owner sees as the
 * sketch) is kept verbatim, and only the 5j-era totals move.
 * Detached structures matched by candidate_id get the same
 * treatment; unmatched ones carry over untouched.
 *
 * Pure: no I/O, and neither input is mutated.
 */
export function totalsOnlyUpdate(stored: RoofDrawing, candidate: RoofDrawing): RoofDrawing {
  const updated = updateDrawingTotals(stored, candidate);
  if (!stored.detached_structures?.length) return updated;
  const detached = stored.detached_structures.map((structure) => {
    const match = candidate.detached_structures?.find(
      (entry) => entry.candidate_id != null && entry.candidate_id === structure.candidate_id,
    );
    if (!match) return structure;
    return { ...structure, drawing: updateDrawingTotals(structure.drawing, match.drawing) };
  });
  return { ...updated, detached_structures: detached };
}
