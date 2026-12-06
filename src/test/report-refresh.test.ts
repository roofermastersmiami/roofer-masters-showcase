import { describe, expect, it } from "vitest";
import {
  MEASUREMENT_PIPELINE_VERSION,
  REPORT_PIPELINE_GENERATION,
  aerialCoverFromAffectedFetch,
  drawingFacts,
  drawingProvenance,
  edgeTotalsOf,
  evaluateRemeasure,
  isOwnerAuthoritative,
  planReportRefresh,
  refreshFieldsOf,
  totalsDiffer,
  totalsOnlyUpdate,
} from "@/lib/report-refresh";
import {
  drawingSchema,
  measureDrawing,
  type EdgeType,
  type RoofDrawing,
  type RoofPlane,
} from "@/lib/roof-geometry";

type RefreshOrderFacts = Parameters<typeof planReportRefresh>[0]["order"];

// ---------------------------------------------------------------------------
// Fixtures. Drawing points are local feet with y up: a flat facet is
// a rectangle in the x/z plan at a constant height y.
// ---------------------------------------------------------------------------

function flatPlane(id: string, x0: number, size = 20, z0 = 0): RoofPlane {
  return {
    id,
    name: id,
    points: [
      { x: x0, y: 10, z: z0 },
      { x: x0 + size, y: 10, z: z0 },
      { x: x0 + size, y: 10, z: z0 + size },
      { x: x0, y: 10, z: z0 + size },
    ],
    edges: ["eave", "rake", "eave", "rake"],
  };
}

function makeDrawing(overrides: Partial<RoofDrawing> = {}): RoofDrawing {
  return drawingSchema.parse({
    roof_type: "Shingle Roof",
    waste: 10,
    condition: "good",
    notes: "",
    verified: false,
    penetrations: [],
    planes: [flatPlane("p1", 0)],
    ...overrides,
  });
}

const PIPELINE_DRAWING = makeDrawing({
  pipeline: {
    version: MEASUREMENT_PIPELINE_VERSION,
    origin: "auto_measurement",
    drawing_ready: true,
  },
});

const LEGACY_PIPELINE_DRAWING = makeDrawing({
  service_edge_lengths_lf: { ridge: 10, hip: 0, valley: 0, eave: 40, rake: 20, pitch_change: 0 },
});

function makeOrderFacts(overrides: Partial<RefreshOrderFacts> = {}): RefreshOrderFacts {
  return {
    provider: "manual",
    status: "received",
    file_path: "roof-report/order/drawing-abc.pdf",
    drawing_id: "drawing-1",
    refresh_generation: REPORT_PIPELINE_GENERATION,
    refresh_measurement_version: MEASUREMENT_PIPELINE_VERSION,
    refresh_state: "current",
    refresh_note: null,
    refresh_attempted_at: null,
    refresh_claimed_at: null,
    ...overrides,
  };
}

const NOW = Date.parse("2026-12-04T20:00:00.000Z");
const HOUR = 3_600_000;

// ---------------------------------------------------------------------------
// refreshFieldsOf
// ---------------------------------------------------------------------------

describe("refreshFieldsOf", () => {
  it("defaults a pre-migration row to the never-refreshed state", () => {
    expect(refreshFieldsOf({})).toEqual({
      refresh_generation: 0,
      refresh_measurement_version: 0,
      refresh_state: "current",
      refresh_note: null,
      refresh_attempted_at: null,
      refresh_claimed_at: null,
    });
  });

  it("reads the recorded bookkeeping", () => {
    expect(
      refreshFieldsOf({
        refresh_generation: 1,
        refresh_measurement_version: 1,
        refresh_state: "awaiting_pipeline",
        refresh_note: "waiting",
        refresh_attempted_at: "2026-12-04T10:00:00.000Z",
      }),
    ).toEqual({
      refresh_generation: 1,
      refresh_measurement_version: 1,
      refresh_state: "awaiting_pipeline",
      refresh_note: "waiting",
      refresh_attempted_at: "2026-12-04T10:00:00.000Z",
      refresh_claimed_at: null,
    });
  });

  it("falls back on malformed values instead of trusting them", () => {
    const fields = refreshFieldsOf({
      refresh_generation: "one",
      refresh_state: "bogus",
      refresh_attempted_at: 42,
    });
    expect(fields.refresh_generation).toBe(0);
    expect(fields.refresh_state).toBe("current");
    expect(fields.refresh_attempted_at).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Provenance + the owner guardrail
// ---------------------------------------------------------------------------

describe("drawingProvenance", () => {
  it("reads the converter's stamp", () => {
    expect(drawingProvenance(PIPELINE_DRAWING)).toEqual({
      source: "pipeline",
      version: MEASUREMENT_PIPELINE_VERSION,
      drawingReady: true,
    });
  });

  it("classifies a pre-stamp detection drawing as pipeline version 0", () => {
    expect(drawingProvenance(LEGACY_PIPELINE_DRAWING)).toEqual({
      source: "pipeline",
      version: 0,
      drawingReady: null,
    });
  });

  it("classifies a drawing carrying the public-LiDAR accuracy marker as pipeline", () => {
    const legacy = makeDrawing({ accuracy: "public_lidar_estimate" });
    expect(drawingProvenance(legacy).source).toBe("pipeline");
  });

  it("classifies a drawing with no detection signature as owner work", () => {
    expect(drawingProvenance(makeDrawing()).source).toBe("owner");
  });

  it("treats a verified drawing as owner work whatever its stamp says", () => {
    const verified = makeDrawing({
      verified: true,
      pipeline: { version: 1, origin: "auto_measurement", drawing_ready: true },
    });
    expect(drawingProvenance(verified).source).toBe("owner");
  });
});

describe("isOwnerAuthoritative", () => {
  it("protects a reviewed report regardless of the drawing", () => {
    expect(isOwnerAuthoritative({ status: "reviewed" }, PIPELINE_DRAWING)).toBe(true);
  });

  it("protects an owner-edited revision", () => {
    const edited = makeDrawing({
      pipeline: { version: 1, origin: "owner_edit", drawing_ready: true },
    });
    expect(isOwnerAuthoritative({ status: "received" }, edited)).toBe(true);
  });

  it("protects a hand-made drawing (no detection signature)", () => {
    expect(isOwnerAuthoritative({ status: "received" }, makeDrawing())).toBe(true);
  });

  it("leaves a plain pipeline drawing refreshable", () => {
    expect(isOwnerAuthoritative({ status: "received" }, PIPELINE_DRAWING)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// planReportRefresh
// ---------------------------------------------------------------------------

describe("planReportRefresh", () => {
  it("ignores reports that are not finished manual reports", () => {
    expect(
      planReportRefresh({
        order: makeOrderFacts({ file_path: null }),
        drawing: PIPELINE_DRAWING,
        now: NOW,
      }).action,
    ).toBe("none");
    expect(
      planReportRefresh({
        order: makeOrderFacts({ provider: "eagleview" }),
        drawing: PIPELINE_DRAWING,
        now: NOW,
      }).action,
    ).toBe("none");
    expect(
      planReportRefresh({
        order: makeOrderFacts({ status: "cancelled" }),
        drawing: PIPELINE_DRAWING,
        now: NOW,
      }).action,
    ).toBe("none");
    expect(planReportRefresh({ order: makeOrderFacts(), drawing: null, now: NOW }).action).toBe(
      "none",
    );
  });

  it("plans nothing for a report already current under this pipeline", () => {
    expect(
      planReportRefresh({ order: makeOrderFacts(), drawing: PIPELINE_DRAWING, now: NOW }).action,
    ).toBe("none");
  });

  it("redraws locally when only the report generation is stale", () => {
    const plan = planReportRefresh({
      order: makeOrderFacts({ refresh_generation: 0 }),
      drawing: PIPELINE_DRAWING,
      now: NOW,
    });
    expect(plan.action).toBe("redraw");
  });

  it("re-measures a pre-stamp pipeline drawing (legacy version 0)", () => {
    const plan = planReportRefresh({
      order: makeOrderFacts({ refresh_measurement_version: 0 }),
      drawing: LEGACY_PIPELINE_DRAWING,
      now: NOW,
    });
    expect(plan).toEqual({ action: "remeasure", reason: "stale-measurement" });
  });

  it("redraws first when the generation AND the measurement version are both stale", () => {
    // The generation-2 case (the aerial extent fix): the cheap
    // local redraw lands the corrected cover photo at once, and
    // the still-stale measurement version re-measures on the next
    // sweep — a "verified" re-measure verdict alone would mark the
    // report current without ever regenerating its PDF.
    const bothStale = makeOrderFacts({
      refresh_generation: REPORT_PIPELINE_GENERATION - 1,
      refresh_measurement_version: 0,
    });
    expect(
      planReportRefresh({ order: bothStale, drawing: LEGACY_PIPELINE_DRAWING, now: NOW }).action,
    ).toBe("redraw");
    const redrawn = makeOrderFacts({ refresh_measurement_version: 0 });
    expect(
      planReportRefresh({ order: redrawn, drawing: LEGACY_PIPELINE_DRAWING, now: NOW }),
    ).toEqual({ action: "remeasure", reason: "stale-measurement" });
  });

  it("keeps the failed-refresh backoff ahead of the both-stale redraw", () => {
    const failedRecent = makeOrderFacts({
      refresh_state: "failed",
      refresh_generation: REPORT_PIPELINE_GENERATION - 1,
      refresh_measurement_version: 0,
      refresh_attempted_at: new Date(NOW - 1 * HOUR).toISOString(),
    });
    expect(
      planReportRefresh({ order: failedRecent, drawing: LEGACY_PIPELINE_DRAWING, now: NOW }).action,
    ).toBe("none");
    const failedDue = makeOrderFacts({
      refresh_state: "failed",
      refresh_generation: REPORT_PIPELINE_GENERATION - 1,
      refresh_measurement_version: 0,
      refresh_attempted_at: new Date(NOW - 7 * HOUR).toISOString(),
    });
    expect(
      planReportRefresh({ order: failedDue, drawing: LEGACY_PIPELINE_DRAWING, now: NOW }).action,
    ).toBe("redraw");
  });

  it("re-measures a drawing the pipeline itself marked not ready", () => {
    const notReady = makeDrawing({
      pipeline: {
        version: MEASUREMENT_PIPELINE_VERSION,
        origin: "auto_measurement",
        drawing_ready: false,
      },
    });
    const plan = planReportRefresh({ order: makeOrderFacts(), drawing: notReady, now: NOW });
    expect(plan).toEqual({ action: "remeasure", reason: "deficient" });
  });

  it("backs off a deficient report between attempts", () => {
    const notReady = makeDrawing({
      pipeline: {
        version: MEASUREMENT_PIPELINE_VERSION,
        origin: "auto_measurement",
        drawing_ready: false,
      },
    });
    const recent = makeOrderFacts({
      refresh_state: "awaiting_pipeline",
      refresh_attempted_at: new Date(NOW - 1 * HOUR).toISOString(),
    });
    expect(planReportRefresh({ order: recent, drawing: notReady, now: NOW }).action).toBe("none");
    const due = makeOrderFacts({
      refresh_state: "awaiting_pipeline",
      refresh_attempted_at: new Date(NOW - 7 * HOUR).toISOString(),
    });
    expect(planReportRefresh({ order: due, drawing: notReady, now: NOW }).action).toBe("remeasure");
  });

  it("plans no re-measure while another session's refresh claim is fresh, and re-plans once it expires", () => {
    // The cross-session claim (migration 0087): while a claim is
    // inside the retry interval, some other session is refreshing
    // this report — planning a second re-measure is exactly the
    // 2026-12-04 double-save race. Once the claim is older than
    // the interval it is stale (its session died, or finished
    // without bookkeeping) and the normal rules resume.
    const claimedFresh = makeOrderFacts({
      refresh_measurement_version: 0,
      refresh_claimed_at: new Date(NOW - 1 * HOUR).toISOString(),
    });
    expect(
      planReportRefresh({ order: claimedFresh, drawing: LEGACY_PIPELINE_DRAWING, now: NOW }).action,
    ).toBe("none");
    const claimedStale = makeOrderFacts({
      refresh_measurement_version: 0,
      refresh_claimed_at: new Date(NOW - 7 * HOUR).toISOString(),
    });
    expect(
      planReportRefresh({ order: claimedStale, drawing: LEGACY_PIPELINE_DRAWING, now: NOW }),
    ).toEqual({ action: "remeasure", reason: "stale-measurement" });
    // The deficient lane is gated the same way.
    const notReady = makeDrawing({
      pipeline: {
        version: MEASUREMENT_PIPELINE_VERSION,
        origin: "auto_measurement",
        drawing_ready: false,
      },
    });
    const deficientClaimed = makeOrderFacts({
      refresh_claimed_at: new Date(NOW - 1 * HOUR).toISOString(),
    });
    expect(planReportRefresh({ order: deficientClaimed, drawing: notReady, now: NOW }).action).toBe(
      "none",
    );
  });

  it("retries a report parked as awaiting the pipeline once the backoff lapses", () => {
    const waiting = makeOrderFacts({
      refresh_state: "awaiting_pipeline",
      refresh_attempted_at: new Date(NOW - 1 * HOUR).toISOString(),
    });
    expect(planReportRefresh({ order: waiting, drawing: PIPELINE_DRAWING, now: NOW }).action).toBe(
      "none",
    );
    const due = makeOrderFacts({
      refresh_state: "awaiting_pipeline",
      refresh_attempted_at: new Date(NOW - 7 * HOUR).toISOString(),
    });
    expect(planReportRefresh({ order: due, drawing: PIPELINE_DRAWING, now: NOW })).toEqual({
      action: "remeasure",
      reason: "awaiting-retry",
    });
  });

  it("backs off a failed refresh, then retries on the normal rules", () => {
    const failed = makeOrderFacts({
      refresh_state: "failed",
      refresh_measurement_version: 0,
      refresh_attempted_at: new Date(NOW - 1 * HOUR).toISOString(),
    });
    expect(
      planReportRefresh({ order: failed, drawing: LEGACY_PIPELINE_DRAWING, now: NOW }).action,
    ).toBe("none");
    const due = makeOrderFacts({
      refresh_state: "failed",
      refresh_measurement_version: 0,
      refresh_attempted_at: new Date(NOW - 7 * HOUR).toISOString(),
    });
    expect(
      planReportRefresh({ order: due, drawing: LEGACY_PIPELINE_DRAWING, now: NOW }).action,
    ).toBe("remeasure");
  });

  it("keeps a stale owner-edited drawing and asks for the note exactly once", () => {
    const edited = makeDrawing({
      pipeline: { version: 0, origin: "owner_edit", drawing_ready: true },
    });
    expect(
      planReportRefresh({
        order: makeOrderFacts({ refresh_state: "current", refresh_measurement_version: 0 }),
        drawing: edited,
        now: NOW,
      }).action,
    ).toBe("note-kept");
    expect(
      planReportRefresh({
        order: makeOrderFacts({
          refresh_state: "kept_owner_edited",
          refresh_measurement_version: 0,
        }),
        drawing: edited,
        now: NOW,
      }).action,
    ).toBe("none");
  });

  it("asks for no note while an owner drawing is still current", () => {
    const edited = makeDrawing({
      pipeline: {
        version: MEASUREMENT_PIPELINE_VERSION,
        origin: "owner_edit",
        drawing_ready: true,
      },
    });
    expect(planReportRefresh({ order: makeOrderFacts(), drawing: edited, now: NOW }).action).toBe(
      "none",
    );
  });

  it("never plans measurement work for a reviewed report — the note instead", () => {
    const plan = planReportRefresh({
      order: makeOrderFacts({ status: "reviewed", refresh_measurement_version: 0 }),
      drawing: LEGACY_PIPELINE_DRAWING,
      now: NOW,
    });
    expect(plan.action).toBe("note-kept");
  });
});

// ---------------------------------------------------------------------------
// aerialCoverFromAffectedFetch — the generation-2 extent fix
// ---------------------------------------------------------------------------

describe("aerialCoverFromAffectedFetch", () => {
  function drawingAt(latitude: number, longitude: number): RoofDrawing {
    return makeDrawing({
      geo_reference: {
        addressLatitude: latitude,
        addressLongitude: longitude,
        originLatitude: latitude,
        originLongitude: longitude,
      },
    });
  }

  it("flags the Miami-Dade exportImage chain (Woolpert2025 / FPAC fallback)", () => {
    // 2875 NW 4th St, Miami and 2602 W 71st Pl, Hialeah — the two
    // live reports whose covers the owner saw stretched.
    expect(aerialCoverFromAffectedFetch(drawingAt(25.7764444, -80.2427649))).toBe(true);
    expect(aerialCoverFromAffectedFetch(drawingAt(25.8870924, -80.3359667))).toBe(true);
    // 18100 SW 139th Ct, Miami (southern Miami-Dade).
    expect(aerialCoverFromAffectedFetch(drawingAt(25.5990956, -80.4181262))).toBe(true);
  });

  it("flags any non-Broward point — its chain is exportImage-only (FPAC)", () => {
    expect(aerialCoverFromAffectedFetch(drawingAt(30.3322, -81.6557))).toBe(true);
  });

  it("spares the Broward tile stitch — square-Mercator tiles were never stretched", () => {
    // 3062 SW 189th Ave, Miramar and 4311 SW 32nd Dr, West Park:
    // both inside the county tile service's published extent.
    expect(aerialCoverFromAffectedFetch(drawingAt(25.9802281, -80.3997821))).toBe(false);
    expect(aerialCoverFromAffectedFetch(drawingAt(25.9792824, -80.1867282))).toBe(false);
  });

  it("spares a drawing with no geographic origin — no server cover was fetched for it", () => {
    expect(aerialCoverFromAffectedFetch(makeDrawing())).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// evaluateRemeasure
// ---------------------------------------------------------------------------

describe("evaluateRemeasure", () => {
  const storedNotReady = makeDrawing({
    pipeline: { version: 0, origin: "auto_measurement", drawing_ready: false },
  });
  const candidateReady3 = makeDrawing({
    planes: [flatPlane("p1", 0), flatPlane("p2", 20), flatPlane("p3", 40)],
    pipeline: { version: 1, origin: "auto_measurement", drawing_ready: true },
  });

  it("accepts a ready, fuller fit over a not-ready stored fit", () => {
    expect(evaluateRemeasure(drawingFacts(storedNotReady), drawingFacts(candidateReady3))).toBe(
      "accept",
    );
  });

  it("keeps the stored drawing when the fresh fit is still not ready and no fuller", () => {
    const candidateNotReady = makeDrawing({
      pipeline: { version: 1, origin: "auto_measurement", drawing_ready: false },
    });
    expect(evaluateRemeasure(drawingFacts(storedNotReady), drawingFacts(candidateNotReady))).toBe(
      "keep",
    );
  });

  it("accepts a still-not-ready fit that found more of the roof", () => {
    const candidateFuller = makeDrawing({
      planes: [flatPlane("p1", 0), flatPlane("p2", 20)],
      pipeline: { version: 1, origin: "auto_measurement", drawing_ready: false },
    });
    expect(evaluateRemeasure(drawingFacts(storedNotReady), drawingFacts(candidateFuller))).toBe(
      "accept",
    );
  });

  it("accepts more planes only when the area roughly holds", () => {
    const stored = makeDrawing({
      planes: [flatPlane("p1", 0, 40)],
      pipeline: { version: 0, origin: "auto_measurement", drawing_ready: true },
    });
    const fuller = makeDrawing({
      planes: [flatPlane("p1", 0, 40), flatPlane("p2", 40, 20)],
      pipeline: { version: 1, origin: "auto_measurement", drawing_ready: true },
    });
    expect(evaluateRemeasure(drawingFacts(stored), drawingFacts(fuller))).toBe("accept");
    const shrunk = makeDrawing({
      planes: [flatPlane("p1", 0, 20), flatPlane("p2", 20, 10)],
      pipeline: { version: 1, origin: "auto_measurement", drawing_ready: true },
    });
    expect(evaluateRemeasure(drawingFacts(stored), drawingFacts(shrunk))).toBe("keep");
  });

  it("verifies instead of churning when the fresh fit matches the stored one", () => {
    const stored = makeDrawing({
      pipeline: { version: 0, origin: "auto_measurement", drawing_ready: true },
    });
    const same = makeDrawing({
      pipeline: { version: 1, origin: "auto_measurement", drawing_ready: true },
    });
    expect(evaluateRemeasure(drawingFacts(stored), drawingFacts(same))).toBe("verified");
  });

  it("keeps a same-shape fit whose area moved materially", () => {
    const stored = makeDrawing({
      pipeline: { version: 0, origin: "auto_measurement", drawing_ready: true },
    });
    const bigger = makeDrawing({
      planes: [flatPlane("p1", 0, 30)],
      pipeline: { version: 1, origin: "auto_measurement", drawing_ready: true },
    });
    expect(evaluateRemeasure(drawingFacts(stored), drawingFacts(bigger))).toBe("keep");
  });

  it("never accepts a fit centred on a different building", () => {
    const farAway = makeDrawing({
      planes: [flatPlane("p1", 200), flatPlane("p2", 220), flatPlane("p3", 240)],
      pipeline: { version: 1, origin: "auto_measurement", drawing_ready: true },
    });
    expect(evaluateRemeasure(drawingFacts(storedNotReady), drawingFacts(farAway))).toBe("keep");
  });
});

// ---------------------------------------------------------------------------
// The "totals" verdict (5j, version 3): same roof, same shape, new
// totals. 2602 W 71st Pl is the case: its pre-5j drawing totals
// 72.0 ft of "valley" where the post-5j fit finds 44.1 ft of true
// valley + 27.8 ft of patio-cover junctions.
// ---------------------------------------------------------------------------

describe("evaluateRemeasure totals verdict", () => {
  // One flat 20x20 ft facet, 400 sq ft — the same geometry on
  // both sides, so only the totals can move the verdict.
  const PRE_5J_TOTALS = {
    ridge: 68.6,
    hip: 0,
    valley: 72,
    eave: 112.8,
    rake: 86.9,
    pitch_change: 0,
  };
  const POST_5J_TOTALS = {
    ridge: 68.6,
    hip: 0,
    valley: 44.1,
    eave: 112.8,
    rake: 86.9,
    pitch_change: 0,
    cover_junction: 27.8,
  };
  const POST_5J_CHECK = {
    service_area_sqft: 1975.1,
    converted_area_sqft: 400,
    delta_pct: -79.75,
    within_tolerance: false,
  };

  function pre5jDrawing(overrides: Partial<RoofDrawing> = {}): RoofDrawing {
    return makeDrawing({
      pipeline: { version: 2, origin: "auto_measurement", drawing_ready: true },
      service_edge_lengths_lf: PRE_5J_TOTALS,
      ...overrides,
    });
  }

  function post5jDrawing(overrides: Partial<RoofDrawing> = {}): RoofDrawing {
    return makeDrawing({
      pipeline: {
        version: MEASUREMENT_PIPELINE_VERSION,
        origin: "auto_measurement",
        drawing_ready: true,
      },
      service_edge_lengths_lf: POST_5J_TOTALS,
      service_area_check: POST_5J_CHECK,
      ...overrides,
    });
  }

  it("returns totals when the same roof's edge totals moved materially", () => {
    expect(evaluateRemeasure(drawingFacts(pre5jDrawing()), drawingFacts(post5jDrawing()))).toBe(
      "totals",
    );
  });

  it("returns totals when only a cover_junction appears (all other classes identical)", () => {
    const stored = pre5jDrawing();
    const candidate = post5jDrawing({
      service_edge_lengths_lf: { ...PRE_5J_TOTALS, cover_junction: 27.8 },
    });
    expect(evaluateRemeasure(drawingFacts(stored), drawingFacts(candidate))).toBe("totals");
  });

  it("returns totals when the stored drawing carries no totals at all", () => {
    const stored = makeDrawing({
      pipeline: { version: 2, origin: "auto_measurement", drawing_ready: true },
    });
    expect(evaluateRemeasure(drawingFacts(stored), drawingFacts(post5jDrawing()))).toBe("totals");
  });

  it("returns totals when the candidate carries the area check the stored drawing lacks", () => {
    // Totals identical on both sides; the only change is the 5j
    // service-area comparison appearing.
    const stored = pre5jDrawing();
    const candidate = post5jDrawing({ service_edge_lengths_lf: PRE_5J_TOTALS });
    expect(evaluateRemeasure(drawingFacts(stored), drawingFacts(candidate))).toBe("totals");
  });

  it("verifies when the totals match within half a foot and both carry the check", () => {
    const stored = pre5jDrawing({ service_area_check: POST_5J_CHECK });
    const candidate = post5jDrawing({
      service_edge_lengths_lf: { ...PRE_5J_TOTALS, valley: 72.4 },
    });
    expect(evaluateRemeasure(drawingFacts(stored), drawingFacts(candidate))).toBe("verified");
  });

  it("verifies when the candidate carries no totals of its own", () => {
    // No totals and no check on the candidate: there is nothing
    // to move, so the geometry match verifies exactly as before.
    const candidate = makeDrawing({
      pipeline: {
        version: MEASUREMENT_PIPELINE_VERSION,
        origin: "auto_measurement",
        drawing_ready: true,
      },
    });
    expect(evaluateRemeasure(drawingFacts(pre5jDrawing()), drawingFacts(candidate))).toBe(
      "verified",
    );
  });

  it("still accepts more planes even when the totals differ", () => {
    const stored = pre5jDrawing();
    const fuller = post5jDrawing({
      planes: [flatPlane("p1", 0), flatPlane("p2", 20)],
    });
    expect(evaluateRemeasure(drawingFacts(stored), drawingFacts(fuller))).toBe("accept");
  });
});

describe("totalsDiffer / edgeTotalsOf", () => {
  it("normalizes a pre-5j six-class totals object with cover_junction 0", () => {
    const drawing = makeDrawing({
      service_edge_lengths_lf: { ridge: 1, hip: 2, valley: 3, eave: 4, rake: 5, pitch_change: 6 },
    });
    expect(edgeTotalsOf(drawing)).toEqual({
      ridge: 1,
      hip: 2,
      valley: 3,
      eave: 4,
      rake: 5,
      pitch_change: 6,
      cover_junction: 0,
    });
    expect(edgeTotalsOf(makeDrawing())).toBeNull();
  });

  it("treats half a foot as the noise floor", () => {
    const base = {
      ridge: 10,
      hip: 0,
      valley: 0,
      eave: 0,
      rake: 0,
      pitch_change: 0,
      cover_junction: 0,
    };
    expect(totalsDiffer(base, { ...base, ridge: 10.5 })).toBe(false);
    expect(totalsDiffer(base, { ...base, ridge: 10.51 })).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// totalsOnlyUpdate
// ---------------------------------------------------------------------------

describe("totalsOnlyUpdate", () => {
  const PRE_5J_TOTALS = {
    ridge: 68.6,
    hip: 0,
    valley: 72,
    eave: 112.8,
    rake: 86.9,
    pitch_change: 0,
  };
  const POST_5J_TOTALS = {
    ridge: 68.6,
    hip: 0,
    valley: 44.1,
    eave: 112.8,
    rake: 86.9,
    pitch_change: 0,
    cover_junction: 27.8,
  };

  function storedDrawing(): RoofDrawing {
    return makeDrawing({
      pipeline: { version: 2, origin: "auto_measurement", drawing_ready: true },
      service_edge_lengths_lf: PRE_5J_TOTALS,
    });
  }

  function candidateDrawing(): RoofDrawing {
    const candidate = makeDrawing({
      pipeline: {
        version: MEASUREMENT_PIPELINE_VERSION,
        origin: "auto_measurement",
        drawing_ready: true,
      },
      service_edge_lengths_lf: POST_5J_TOTALS,
      // Headline 402 sq ft against the stored 400 sq ft geometry:
      // the recomputed check must read the STORED area, not the
      // candidate's own converted area.
      service_area_check: {
        service_area_sqft: 402,
        converted_area_sqft: 402,
        delta_pct: 0,
        within_tolerance: true,
      },
    });
    // Same points, different per-segment classes: the transplant
    // target.
    candidate.planes[0]!.edges = ["ridge", "ridge", "ridge", "ridge"];
    return candidate;
  }

  it("keeps the stored points verbatim and takes the candidate's classes, totals and check", () => {
    const stored = storedDrawing();
    const updated = totalsOnlyUpdate(stored, candidateDrawing());

    expect(updated.planes[0]!.points).toEqual(stored.planes[0]!.points);
    expect(updated.planes[0]!.edges).toEqual(["ridge", "ridge", "ridge", "ridge"]);
    expect(updated.service_edge_lengths_lf).toEqual(POST_5J_TOTALS);
    expect(updated.service_area_check).toEqual({
      service_area_sqft: 402,
      converted_area_sqft: 400,
      delta_pct: -0.5,
      within_tolerance: true,
    });
    expect(updated.pipeline).toEqual({
      version: MEASUREMENT_PIPELINE_VERSION,
      origin: "pipeline_refresh",
      drawing_ready: true,
    });
    // Neither input is mutated.
    expect(stored.planes[0]!.edges).toEqual(["eave", "rake", "eave", "rake"]);
    expect(stored.service_edge_lengths_lf).toEqual(PRE_5J_TOTALS);
  });

  it("keeps the stored check when the candidate carries no headline", () => {
    const stored = storedDrawing();
    const candidate = candidateDrawing();
    delete candidate.service_area_check;
    const updated = totalsOnlyUpdate(stored, candidate);
    expect(updated.service_area_check).toBeUndefined();
    expect(updated.service_edge_lengths_lf).toEqual(POST_5J_TOTALS);
  });

  it("leaves an unmatched plane's classes alone", () => {
    const stored = makeDrawing({
      planes: [flatPlane("p1", 0), flatPlane("p2", 20)],
      pipeline: { version: 2, origin: "auto_measurement", drawing_ready: true },
      service_edge_lengths_lf: PRE_5J_TOTALS,
    });
    // The candidate's only plane sits 100 ft away: no plane is
    // within the 3 ft match window.
    const candidate = makeDrawing({
      planes: [flatPlane("p1", 100)],
      pipeline: {
        version: MEASUREMENT_PIPELINE_VERSION,
        origin: "auto_measurement",
        drawing_ready: true,
      },
      service_edge_lengths_lf: POST_5J_TOTALS,
    });
    candidate.planes[0]!.edges = ["ridge", "ridge", "ridge", "ridge"];
    const updated = totalsOnlyUpdate(stored, candidate);
    expect(updated.planes.map((plane) => plane.edges)).toEqual([
      ["eave", "rake", "eave", "rake"],
      ["eave", "rake", "eave", "rake"],
    ]);
    // The totals still move: the totals-only path is decided by
    // the service totals, not by whether every plane matched.
    expect(updated.service_edge_lengths_lf).toEqual(POST_5J_TOTALS);
  });

  it("updates a matched detached structure and carries an unmatched one over untouched", () => {
    const shedDrawing = makeDrawing({
      pipeline: { version: 2, origin: "auto_measurement", drawing_ready: true },
      service_edge_lengths_lf: PRE_5J_TOTALS,
    });
    const garageDrawing = makeDrawing({
      planes: [flatPlane("g1", 40)],
      pipeline: { version: 2, origin: "auto_measurement", drawing_ready: true },
      service_edge_lengths_lf: PRE_5J_TOTALS,
    });
    const stored = makeDrawing({
      pipeline: { version: 2, origin: "auto_measurement", drawing_ready: true },
      service_edge_lengths_lf: PRE_5J_TOTALS,
      detached_structures: [
        { label: "Shed", candidate_id: "cand-shed", drawing: shedDrawing },
        { label: "Garage", candidate_id: "cand-garage", drawing: garageDrawing },
      ],
    });
    const candidateShed = makeDrawing({
      pipeline: {
        version: MEASUREMENT_PIPELINE_VERSION,
        origin: "auto_measurement",
        drawing_ready: true,
      },
      service_edge_lengths_lf: POST_5J_TOTALS,
    });
    candidateShed.planes[0]!.edges = ["ridge", "ridge", "ridge", "ridge"];
    const candidate = makeDrawing({
      pipeline: {
        version: MEASUREMENT_PIPELINE_VERSION,
        origin: "auto_measurement",
        drawing_ready: true,
      },
      service_edge_lengths_lf: POST_5J_TOTALS,
      detached_structures: [{ label: "Shed", candidate_id: "cand-shed", drawing: candidateShed }],
    });

    const updated = totalsOnlyUpdate(stored, candidate);
    const shed = updated.detached_structures![0]!;
    const garage = updated.detached_structures![1]!;
    expect(shed.drawing.service_edge_lengths_lf).toEqual(POST_5J_TOTALS);
    expect(shed.drawing.planes[0]!.edges).toEqual(["ridge", "ridge", "ridge", "ridge"]);
    expect(garage).toEqual(stored.detached_structures![1]);
    expect(garage.drawing.service_edge_lengths_lf).toEqual(PRE_5J_TOTALS);
  });

  it("is idempotent: the updated drawing verifies against the same candidate", () => {
    const stored = storedDrawing();
    const candidate = candidateDrawing();
    const updated = totalsOnlyUpdate(stored, candidate);
    expect(evaluateRemeasure(drawingFacts(updated), drawingFacts(candidate))).toBe("verified");
  });
});

// ---------------------------------------------------------------------------
// Shared-edge reconciliation (2602 W 71st Pl, Dec 2026): the stored
// totals refresh STOPPED with "Shared edges must have matching
// classifications". The stored facet-2 ring has 13 points; the 5j
// candidate's has 12 — a re-cut ring — so the old index-copy
// transplant refused the whole plane, leaving its stale pre-5j
// 'hip' on the patio-cover seam while the matching neighbour took
// the candidate's 'pitch_change'. The updated drawing then failed
// the geometry validation at save time and the refresh died. The
// fixtures below are synthetic (no customer data) but shaped
// exactly like that failure: two adjacent flat facets sharing one
// seam, the stored side calling it a hip, the candidate calling
// it a pitch change, and the big facet's ring re-cut by one
// collinear vertex between the two versions.
// ---------------------------------------------------------------------------

describe("totalsOnlyUpdate shared-edge reconciliation", () => {
  const PRE_5J_TOTALS = {
    ridge: 68.6,
    hip: 0,
    valley: 72,
    eave: 112.8,
    rake: 86.9,
    pitch_change: 0,
  };
  const POST_5J_TOTALS = {
    ridge: 68.6,
    hip: 0,
    valley: 44.1,
    eave: 112.8,
    rake: 86.9,
    pitch_change: 0,
    cover_junction: 27.8,
  };

  function ringPlane(id: string, ring: Array<[number, number]>, edges: EdgeType[]): RoofPlane {
    return {
      id,
      name: id,
      points: ring.map(([x, z]) => ({ x, y: 10, z })),
      edges,
    };
  }

  // Stored big facet: 40x20 ft, 13 points — extra collinear
  // vertices on the bottom and left edges. Segment 4 is the seam
  // shared with the small facet: (40,0)-(40,20), a 'hip' in the
  // pre-5j geometric derivation.
  const BIG_RING: Array<[number, number]> = [
    [0, 0],
    [10, 0],
    [20, 0],
    [30, 0],
    [40, 0],
    [40, 20],
    [30, 20],
    [20, 20],
    [10, 20],
    [0, 20],
    [0, 15],
    [0, 10],
    [0, 5],
  ];
  const BIG_STORED_EDGES: EdgeType[] = [
    "eave",
    "eave",
    "eave",
    "eave",
    "hip",
    "eave",
    "eave",
    "eave",
    "eave",
    "eave",
    "rake",
    "rake",
    "rake",
  ];
  // Candidate big facet: the same 40x20 ft outline with the
  // collinear (20,0) vertex dropped — 12 points. Segment 3 is
  // the same physical seam, now a 'pitch_change' (the service's
  // cover_junction).
  const BIG_CANDIDATE_RING: Array<[number, number]> = [
    [0, 0],
    [10, 0],
    [30, 0],
    [40, 0],
    [40, 20],
    [30, 20],
    [20, 20],
    [10, 20],
    [0, 20],
    [0, 15],
    [0, 10],
    [0, 5],
  ];
  const BIG_CANDIDATE_EDGES: EdgeType[] = [
    "eave",
    "eave",
    "eave",
    "pitch_change",
    "eave",
    "eave",
    "eave",
    "eave",
    "rake",
    "rake",
    "rake",
    "rake",
  ];
  // Small facet: 20x20 ft to the east, sharing the (40,0)-(40,20)
  // seam as its segment 3.
  const SMALL_RING: Array<[number, number]> = [
    [40, 0],
    [60, 0],
    [60, 20],
    [40, 20],
  ];

  function storedDrawing(): RoofDrawing {
    return makeDrawing({
      planes: [
        ringPlane("big", BIG_RING, BIG_STORED_EDGES),
        ringPlane("small", SMALL_RING, ["eave", "rake", "eave", "hip"]),
      ],
      pipeline: { version: 2, origin: "auto_measurement", drawing_ready: true },
      service_edge_lengths_lf: PRE_5J_TOTALS,
    });
  }

  function candidateDrawing(
    overrides: {
      bigEdges?: EdgeType[];
      bigRing?: Array<[number, number]>;
      smallEdges?: EdgeType[];
    } = {},
  ): RoofDrawing {
    return makeDrawing({
      planes: [
        ringPlane(
          "big",
          overrides.bigRing ?? BIG_CANDIDATE_RING,
          overrides.bigEdges ?? BIG_CANDIDATE_EDGES,
        ),
        ringPlane(
          "small",
          SMALL_RING,
          overrides.smallEdges ?? ["eave", "rake", "eave", "pitch_change"],
        ),
      ],
      pipeline: {
        version: MEASUREMENT_PIPELINE_VERSION,
        origin: "auto_measurement",
        drawing_ready: true,
      },
      service_edge_lengths_lf: POST_5J_TOTALS,
      service_area_check: {
        service_area_sqft: 1975.1,
        converted_area_sqft: 2280.2,
        delta_pct: 15.45,
        within_tolerance: false,
      },
    });
  }

  it("completes the 2602 totals update when the big facet's ring was re-cut", () => {
    const stored = storedDrawing();
    const candidate = candidateDrawing();
    expect(evaluateRemeasure(drawingFacts(stored), drawingFacts(candidate))).toBe("totals");
    const updated = totalsOnlyUpdate(stored, candidate);
    // The stored points stay verbatim on both planes.
    expect(updated.planes[0]!.points).toEqual(stored.planes[0]!.points);
    expect(updated.planes[1]!.points).toEqual(stored.planes[1]!.points);
    // The re-cut plane still takes the candidate's classes,
    // segment by segment — its seam stops being a stale hip.
    expect(updated.planes[0]!.edges[4]).toBe("pitch_change");
    expect(updated.planes[1]!.edges[3]).toBe("pitch_change");
    // The totals move to the 5j numbers, and the drawing the
    // save path validates no longer throws on the shared seam.
    expect(updated.service_edge_lengths_lf).toEqual(POST_5J_TOTALS);
    expect(() => measureDrawing(updated)).not.toThrow();
    expect(evaluateRemeasure(drawingFacts(updated), drawingFacts(candidate))).toBe("verified");
  });

  it("reconciles a seam whose stored segment spans a candidate split", () => {
    const stored = storedDrawing();
    // The candidate splits the seam into two segments with
    // different classes — the stored seam segment spans both, so
    // the geometric transplant leaves it a 'hip' while the small
    // facet takes 'pitch_change'. The reconciliation must settle
    // the seam to the fresh verdict instead of failing the save.
    const splitRing: Array<[number, number]> = [
      [0, 0],
      [10, 0],
      [30, 0],
      [40, 0],
      [40, 10],
      [40, 20],
      [30, 20],
      [20, 20],
      [10, 20],
      [0, 20],
      [0, 15],
      [0, 10],
      [0, 5],
    ];
    const splitEdges: EdgeType[] = [
      "eave",
      "eave",
      "eave",
      "valley",
      "pitch_change",
      "eave",
      "eave",
      "eave",
      "eave",
      "rake",
      "rake",
      "rake",
      "rake",
    ];
    const candidate = candidateDrawing({ bigEdges: splitEdges, bigRing: splitRing });
    const updated = totalsOnlyUpdate(stored, candidate);
    // The spanning segment is settled to the fresh verdict, and
    // every other segment keeps the class of the candidate
    // segment it lies on — nothing is scrambled by ring index.
    expect(updated.planes[0]!.edges).toEqual([
      "eave",
      "eave",
      "eave",
      "eave",
      "pitch_change",
      "eave",
      "eave",
      "eave",
      "eave",
      "rake",
      "rake",
      "rake",
      "rake",
    ]);
    expect(updated.planes[1]!.edges[3]).toBe("pitch_change");
    expect(updated.service_edge_lengths_lf).toEqual(POST_5J_TOTALS);
    expect(() => measureDrawing(updated)).not.toThrow();
  });

  it("picks one class deterministically when both sides took fresh classes that disagree", () => {
    const stored = storedDrawing();
    // A synthetic inconsistent candidate: both sides of the seam
    // took fresh classes, but different ones. The fixed
    // precedence settles it (valley over pitch_change) and the
    // drawing still validates.
    const candidate = candidateDrawing({ smallEdges: ["eave", "rake", "eave", "valley"] });
    const updated = totalsOnlyUpdate(stored, candidate);
    expect(updated.planes[0]!.edges[4]).toBe("valley");
    expect(updated.planes[1]!.edges[3]).toBe("valley");
    expect(() => measureDrawing(updated)).not.toThrow();
  });

  it("maps classes geometrically when the candidate ring starts at a different vertex", () => {
    // One quad, same points, candidate ring rotated by one
    // vertex with its classes rotated to match: an index copy
    // would scramble the classes; the geometric mapping must
    // not. The candidate also reclassifies the right edge.
    const ring: Array<[number, number]> = [
      [0, 0],
      [20, 0],
      [20, 20],
      [0, 20],
    ];
    const stored = makeDrawing({
      planes: [ringPlane("p1", ring, ["eave", "rake", "eave", "rake"])],
      pipeline: { version: 2, origin: "auto_measurement", drawing_ready: true },
      service_edge_lengths_lf: PRE_5J_TOTALS,
    });
    const rotatedRing: Array<[number, number]> = [
      [20, 0],
      [20, 20],
      [0, 20],
      [0, 0],
    ];
    const candidate = makeDrawing({
      planes: [ringPlane("p1", rotatedRing, ["ridge", "eave", "rake", "eave"])],
      pipeline: {
        version: MEASUREMENT_PIPELINE_VERSION,
        origin: "auto_measurement",
        drawing_ready: true,
      },
      service_edge_lengths_lf: POST_5J_TOTALS,
    });
    const updated = totalsOnlyUpdate(stored, candidate);
    expect(updated.planes[0]!.edges).toEqual(["eave", "ridge", "eave", "rake"]);
    expect(() => measureDrawing(updated)).not.toThrow();
  });
});
