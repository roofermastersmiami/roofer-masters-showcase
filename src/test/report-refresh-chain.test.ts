import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  refreshRoofReport,
  type AutoFinishDeps,
  type RoofDrawingRow,
  type RoofReportOrderRow,
} from "@/lib/auto-finish";
import { detectedFacetsToDrawing, roofDetectionResponseSchema } from "@/lib/roof-detection";
import { drawingSchema, type RoofDrawing } from "@/lib/roof-geometry";
import {
  AWAITING_PIPELINE_NOTE,
  KEPT_OWNER_EDITED_NOTE,
  MEASUREMENT_PIPELINE_VERSION,
  planReportRefresh,
  REPORT_PIPELINE_GENERATION,
} from "@/lib/report-refresh";

// ---------------------------------------------------------------------------
// The refresh chain (refreshRoofReport) against the same seams the
// finish-chain tests use: the Supabase client is mocked down to
// storage plus the order-row re-read, the detection service is a
// fetch stub, and the server functions arrive as injected deps.
// ---------------------------------------------------------------------------

const storageUpload = vi.fn(async () => ({ error: null }));
const storageRemove = vi.fn(async () => ({ data: [], error: null }));
const storageDownload = vi.fn(async () => ({
  data: null,
  error: new Error("photo not found in test"),
}));

type OrderRow = {
  updated_at: string;
  file_path: string | null;
  status: string;
  drawing_id?: string | null;
  refresh_generation?: number;
  refresh_measurement_version?: number;
  refresh_state?: string;
  refresh_note?: string | null;
  refresh_attempted_at?: string | null;
};
const orderRowRead = vi.hoisted(() =>
  vi.fn(
    async (): Promise<{ data: OrderRow; error: null }> => ({
      data: { updated_at: "2026-12-04T12:00:00.000Z", file_path: null, status: "received" },
      error: null,
    }),
  ),
);

/** Queue the order rows successive state re-reads will observe;
 * the last row sticks for any further reads. */
function stubOrderRowReads(rows: OrderRow[]) {
  orderRowRead.mockReset();
  for (const row of rows) orderRowRead.mockResolvedValueOnce({ data: row, error: null });
  orderRowRead.mockResolvedValue({ data: rows[rows.length - 1]!, error: null });
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: {
      from: () => ({ upload: storageUpload, remove: storageRemove, download: storageDownload }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => orderRowRead(),
        }),
      }),
    }),
  },
}));
vi.mock("@/lib/roof-drawing-pdf", () => ({
  roofDrawingPdf: vi.fn(async () => new Uint8Array([37, 80, 68, 70])),
}));
vi.mock("@/lib/aerial-photo", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/aerial-photo")>();
  return { ...actual, fetchAerialPhoto: vi.fn(async () => null) };
});

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const OLD_PDF = `roof-report/${ORDER_ID}/drawing-stored-00000000-0000-4000-8000-000000000000.pdf`;

function makeOrder(overrides: Record<string, unknown> = {}): RoofReportOrderRow {
  return {
    id: ORDER_ID,
    customer_id: "22222222-2222-4222-8222-222222222222",
    property_id: "33333333-3333-4333-8333-333333333333",
    address: "2602 W 71st Pl, Hialeah, FL 33016",
    title: "2602 W 71st Pl, Hialeah, FL, 33016",
    provider: "manual",
    status: "received",
    provider_reference: "",
    file_path: OLD_PDF,
    measurements: null,
    notes: "",
    customer_phone: "",
    customer_email: "",
    drawing_id: "drawing-stored",
    reviewed_at: null,
    created_at: "2026-12-04T10:00:00.000Z",
    updated_at: "2026-12-04T10:00:00.000Z",
    ...overrides,
  } as RoofReportOrderRow;
}

// One house, two payloads: the deficient fit the pipeline used to
// produce (2 facets, drawing not ready) and the complete fit it
// produces after the fix (3 facets, ready). Same address point and
// footprint, so the converted drawings share a frame.
const LON_W = -80.4801;
const LON_E = -80.4799;
const LAT_S = 25.4699;
const LAT_N = 25.4701;

function facet(id: string, lonWest: number, lonEast: number, high: number) {
  return {
    id,
    point_count: 200,
    pitch_degrees: 14,
    pitch_rise_per_12: 3,
    azimuth_degrees: 180,
    area_sqft: 1700,
    squares: 17,
    boundary_latlon: [
      [LAT_S, lonWest, 10],
      [LAT_S, lonEast, high],
      [LAT_N, lonEast, high],
      [LAT_N, lonWest, 10],
    ],
  };
}

function makePayload(facets: ReturnType<typeof facet>[], drawingReady: boolean) {
  return {
    status: "lidar_facets",
    verification: "unverified_public_data",
    matched_address: "2602 W 71st Pl, Hialeah, FL 33016",
    location: { lat: 25.47, lon: -80.48 },
    footprint: {
      source: "Miami-Dade County",
      area_sqft: 5200,
      polygon_geojson: {
        type: "Polygon",
        coordinates: [
          [
            [LON_W, LAT_S],
            [LON_E, LAT_S],
            [LON_E, LAT_N],
            [LON_W, LAT_N],
            [LON_W, LAT_S],
          ],
        ],
      },
    },
    roof: {
      facet_count: facets.length,
      area_sqft: 5100,
      total_squares: 51,
      dominant_pitch_rise_per_12: 3,
      drawing_ready: drawingReady,
      edge_lengths_lf: { ridge: 20, hip: 30, valley: 10, eave: 90, rake: 40, pitch_change: 0 },
      facets,
    },
    fallback: { available: false, mode: null, footprint_area_sqft: 5200, message: null },
    disclaimer: "Preliminary public-data result.",
  };
}

const DEFICIENT_PAYLOAD = makePayload(
  [facet("facet-1", LON_W, -80.48, 13), facet("facet-2", -80.48, LON_E, 13)],
  false,
);
const COMPLETE_PAYLOAD = makePayload(
  [
    facet("facet-1", LON_W, -80.480033, 13),
    facet("facet-2", -80.480033, -80.479967, 14),
    facet("facet-3", -80.479967, LON_E, 13),
  ],
  true,
);

function storedDrawingFrom(payload: unknown, restamp?: Partial<RoofDrawing>): RoofDrawing {
  const parsed = roofDetectionResponseSchema.parse(payload);
  const converted = detectedFacetsToDrawing(parsed, "Metal Roof");
  return drawingSchema.parse({ ...converted, ...restamp });
}

function storedRow(drawing: RoofDrawing): RoofDrawingRow {
  return { id: "drawing-stored", geometry: drawing, media: [] } as unknown as RoofDrawingRow;
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function mockDetectionService(result: unknown) {
  const calls = { submits: 0 };
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith("/v1/roof/analyze/jobs") && init?.method === "POST") {
      calls.submits += 1;
      return jsonResponse(202, { job_id: "job-1", status: "queued" });
    }
    if (/\/v1\/roof\/analyze\/jobs\/job-1$/.test(url)) {
      return jsonResponse(200, { job_id: "job-1", status: "complete", result });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  return calls;
}

function makeDeps() {
  return {
    saveDrawing: vi.fn(async () => ({ id: "drawing-new" })),
    attachPdf: vi.fn(async () => ({ id: ORDER_ID })),
    loadAerial: vi.fn(async () => ({})),
    recordRefresh: vi.fn(async () => ({ id: ORDER_ID })),
  } as AutoFinishDeps & {
    saveDrawing: ReturnType<typeof vi.fn>;
    attachPdf: ReturnType<typeof vi.fn>;
    loadAerial: ReturnType<typeof vi.fn>;
    recordRefresh: ReturnType<typeof vi.fn>;
  };
}

const REFRESH_ROW: OrderRow = {
  updated_at: "2026-12-04T10:00:00.000Z",
  file_path: OLD_PDF,
  status: "received",
  drawing_id: "drawing-stored",
  refresh_generation: 0,
  refresh_measurement_version: 0,
  refresh_state: "current",
  refresh_note: null,
  refresh_attempted_at: null,
};

beforeEach(() => {
  vi.stubEnv("VITE_ROOF_DETECTION_API_URL", "https://roof-detection.example.com");
  vi.stubGlobal("fetch", vi.fn());
  vi.clearAllMocks();
  orderRowRead.mockReset();
  orderRowRead.mockResolvedValue({
    data: { updated_at: "2026-12-04T12:00:00.000Z", file_path: null, status: "received" },
    error: null,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("refreshRoofReport", () => {
  it("replaces a deficient stored fit with the complete one and regenerates the PDF", async () => {
    const calls = mockDetectionService(COMPLETE_PAYLOAD);
    const deps = makeDeps();
    stubOrderRowReads([
      REFRESH_ROW,
      // After the save lands, the attach reconciliation sees the new
      // drawing current with the old PDF still on file.
      {
        updated_at: "2026-12-04T12:05:00.000Z",
        file_path: OLD_PDF,
        status: "received",
        drawing_id: "drawing-new",
      },
    ]);

    const outcome = await refreshRoofReport(
      deps,
      {
        order: makeOrder(),
        drawingRow: storedRow(storedDrawingFrom(DEFICIENT_PAYLOAD)),
        customerName: "Hialeah Owner",
      },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("done");
    expect(calls.submits).toBe(1);
    // The new drawing is a revision OF the stored one, stamped as a
    // pipeline refresh, and the PDF is regenerated + attached.
    expect(deps.saveDrawing).toHaveBeenCalledTimes(1);
    const saved = deps.saveDrawing.mock.calls[0]![0] as {
      data: { parent_id: string; report_order_id: string; geometry: RoofDrawing };
    };
    expect(saved.data.parent_id).toBe("drawing-stored");
    expect(saved.data.report_order_id).toBe(ORDER_ID);
    expect(saved.data.geometry.pipeline?.origin).toBe("pipeline_refresh");
    expect(saved.data.geometry.planes.length).toBe(3);
    expect(storageUpload).toHaveBeenCalledTimes(1);
    expect(deps.attachPdf).toHaveBeenCalledTimes(1);
    // Bookkeeping lands current under the live pipeline versions.
    const bookkeeping = deps.recordRefresh.mock.calls.at(-1)![0] as {
      data: {
        refresh_state: string;
        refresh_generation: number;
        refresh_measurement_version: number;
      };
    };
    expect(bookkeeping.data.refresh_state).toBe("current");
    expect(bookkeeping.data.refresh_generation).toBe(REPORT_PIPELINE_GENERATION);
    expect(bookkeeping.data.refresh_measurement_version).toBe(MEASUREMENT_PIPELINE_VERSION);
  });

  it("leaves the report untouched and parks it as awaiting the pipeline when the fit is still not ready", async () => {
    const calls = mockDetectionService(DEFICIENT_PAYLOAD);
    const deps = makeDeps();
    stubOrderRowReads([REFRESH_ROW]);

    const outcome = await refreshRoofReport(
      deps,
      {
        order: makeOrder(),
        drawingRow: storedRow(storedDrawingFrom(DEFICIENT_PAYLOAD)),
        customerName: "Hialeah Owner",
      },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("kept");
    expect(calls.submits).toBe(1);
    expect(deps.saveDrawing).not.toHaveBeenCalled();
    expect(storageUpload).not.toHaveBeenCalled();
    expect(deps.attachPdf).not.toHaveBeenCalled();
    const bookkeeping = deps.recordRefresh.mock.calls.at(-1)![0] as {
      data: {
        refresh_generation: number;
        refresh_state: string;
        refresh_note: string | null;
        refresh_attempted_at: string | null;
      };
    };
    expect(bookkeeping.data.refresh_state).toBe("awaiting_pipeline");
    expect(bookkeeping.data.refresh_note).toBe(AWAITING_PIPELINE_NOTE);
    expect(bookkeeping.data.refresh_attempted_at).not.toBeNull();
  });

  it("marks the report verified without churning a revision when the fresh fit matches", async () => {
    mockDetectionService(COMPLETE_PAYLOAD);
    const deps = makeDeps();
    stubOrderRowReads([REFRESH_ROW]);
    // The stored drawing is the same complete fit, produced before
    // the version stamp existed.
    const stored = storedDrawingFrom(COMPLETE_PAYLOAD, {
      pipeline: { version: 0, origin: "auto_measurement", drawing_ready: true },
    });

    const outcome = await refreshRoofReport(
      deps,
      { order: makeOrder(), drawingRow: storedRow(stored), customerName: "Hialeah Owner" },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("verified");
    expect(deps.saveDrawing).not.toHaveBeenCalled();
    expect(storageUpload).not.toHaveBeenCalled();
    const bookkeeping = deps.recordRefresh.mock.calls.at(-1)![0] as {
      data: { refresh_state: string; refresh_measurement_version: number };
    };
    expect(bookkeeping.data.refresh_state).toBe("current");
    expect(bookkeeping.data.refresh_measurement_version).toBe(MEASUREMENT_PIPELINE_VERSION);
  });

  // ------------------------------------------------------------------
  // The "totals" verdict (5j, version 3): the same complete fit,
  // re-measured after the 5j totals change. The geometry is
  // identical; only the service totals moved (the valley total
  // drops and a cover_junction total appears) and the payload now
  // carries the service-area comparison.
  // ------------------------------------------------------------------

  // The same three facets as COMPLETE_PAYLOAD, with post-5j
  // totals: the chord-classed pre-5j valley (70 ft in the stored
  // drawing below) reclassified, and the patio-cover junctions
  // split out.
  const POST_5J_PAYLOAD = {
    ...COMPLETE_PAYLOAD,
    roof: {
      ...COMPLETE_PAYLOAD.roof,
      edge_lengths_lf: {
        ridge: 20,
        hip: 30,
        valley: 44,
        eave: 90,
        rake: 40,
        pitch_change: 0,
        cover_junction: 28,
      },
    },
  };
  const PRE_5J_TOTALS = { ridge: 20, hip: 30, valley: 70, eave: 90, rake: 40, pitch_change: 0 };

  it("takes the new totals without redrawing the geometry when the fresh fit is the same roof", async () => {
    const calls = mockDetectionService(POST_5J_PAYLOAD);
    const deps = makeDeps();
    stubOrderRowReads([
      REFRESH_ROW,
      {
        updated_at: "2026-12-04T12:05:00.000Z",
        file_path: OLD_PDF,
        status: "received",
        drawing_id: "drawing-new",
      },
    ]);
    // The stored drawing is the pre-5j conversion of the same
    // fit: six-class totals, no service-area comparison, stamped
    // version 2.
    const stored = storedDrawingFrom(COMPLETE_PAYLOAD, {
      pipeline: { version: 2, origin: "auto_measurement", drawing_ready: true },
      service_edge_lengths_lf: PRE_5J_TOTALS,
      service_area_check: undefined,
    });

    const outcome = await refreshRoofReport(
      deps,
      { order: makeOrder(), drawingRow: storedRow(stored), customerName: "Hialeah Owner" },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("done");
    expect(calls.submits).toBe(1);
    expect(deps.saveDrawing).toHaveBeenCalledTimes(1);
    const saved = deps.saveDrawing.mock.calls[0]![0] as {
      data: { parent_id: string; report_order_id: string; geometry: RoofDrawing };
    };
    expect(saved.data.parent_id).toBe("drawing-stored");
    expect(saved.data.report_order_id).toBe(ORDER_ID);
    // The geometry is the stored geometry, point for point — the
    // refresh redrew nothing.
    expect(saved.data.geometry.planes.map((plane) => plane.points)).toEqual(
      stored.planes.map((plane) => plane.points),
    );
    // ...but the totals are the candidate's, with the stamp moved
    // to the current pipeline version.
    expect(saved.data.geometry.service_edge_lengths_lf).toEqual({
      ridge: 20,
      hip: 30,
      valley: 44,
      eave: 90,
      rake: 40,
      pitch_change: 0,
      cover_junction: 28,
    });
    expect(saved.data.geometry.service_area_check?.service_area_sqft).toBe(5100);
    expect(saved.data.geometry.pipeline).toEqual({
      version: MEASUREMENT_PIPELINE_VERSION,
      origin: "pipeline_refresh",
      drawing_ready: true,
    });
    expect(storageUpload).toHaveBeenCalledTimes(1);
    expect(deps.attachPdf).toHaveBeenCalledTimes(1);
    const bookkeeping = deps.recordRefresh.mock.calls.at(-1)![0] as {
      data: {
        refresh_state: string;
        refresh_generation: number;
        refresh_measurement_version: number;
      };
    };
    expect(bookkeeping.data.refresh_state).toBe("current");
    expect(bookkeeping.data.refresh_generation).toBe(REPORT_PIPELINE_GENERATION);
    expect(bookkeeping.data.refresh_measurement_version).toBe(MEASUREMENT_PIPELINE_VERSION);
  });

  it("never measures an owner-edited drawing even when the fresh totals would change", async () => {
    mockDetectionService(POST_5J_PAYLOAD);
    const deps = makeDeps();
    stubOrderRowReads([REFRESH_ROW]);
    const edited = storedDrawingFrom(COMPLETE_PAYLOAD, {
      pipeline: { version: 2, origin: "owner_edit", drawing_ready: true },
      service_edge_lengths_lf: PRE_5J_TOTALS,
      service_area_check: undefined,
    });

    const outcome = await refreshRoofReport(
      deps,
      { order: makeOrder(), drawingRow: storedRow(edited), customerName: "Hialeah Owner" },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("kept-owner");
    expect(fetch).not.toHaveBeenCalled();
    expect(deps.saveDrawing).not.toHaveBeenCalled();
    const bookkeeping = deps.recordRefresh.mock.calls.at(-1)![0] as {
      data: { refresh_state: string; refresh_note: string | null };
    };
    expect(bookkeeping.data.refresh_state).toBe("kept_owner_edited");
    expect(bookkeeping.data.refresh_note).toBe(KEPT_OWNER_EDITED_NOTE);
  });

  it("never measures an owner-edited drawing — it keeps it and records the note", async () => {
    const deps = makeDeps();
    stubOrderRowReads([REFRESH_ROW]);
    const edited = storedDrawingFrom(COMPLETE_PAYLOAD, {
      pipeline: { version: 0, origin: "owner_edit", drawing_ready: true },
    });

    const outcome = await refreshRoofReport(
      deps,
      { order: makeOrder(), drawingRow: storedRow(edited), customerName: "Hialeah Owner" },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("kept-owner");
    expect(fetch).not.toHaveBeenCalled();
    expect(deps.saveDrawing).not.toHaveBeenCalled();
    const bookkeeping = deps.recordRefresh.mock.calls.at(-1)![0] as {
      data: { refresh_state: string; refresh_note: string | null };
    };
    expect(bookkeeping.data.refresh_state).toBe("kept_owner_edited");
    expect(bookkeeping.data.refresh_note).toBe(KEPT_OWNER_EDITED_NOTE);
  });

  it("never measures a reviewed report", async () => {
    const deps = makeDeps();
    stubOrderRowReads([{ ...REFRESH_ROW, status: "reviewed" }]);

    const outcome = await refreshRoofReport(
      deps,
      {
        order: makeOrder({ status: "reviewed" }),
        drawingRow: storedRow(storedDrawingFrom(DEFICIENT_PAYLOAD)),
        customerName: "Hialeah Owner",
      },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("kept-owner");
    expect(fetch).not.toHaveBeenCalled();
    expect(deps.saveDrawing).not.toHaveBeenCalled();
  });

  it("records failed bookkeeping when the chain throws, so the sweep backs off instead of replaying the failure at every login", async () => {
    mockDetectionService(COMPLETE_PAYLOAD);
    const deps = makeDeps();
    deps.saveDrawing.mockRejectedValue(new Error("save exploded"));
    stubOrderRowReads([REFRESH_ROW]);
    const stored = storedDrawingFrom(DEFICIENT_PAYLOAD);

    const outcome = await refreshRoofReport(
      deps,
      {
        order: makeOrder(),
        drawingRow: storedRow(stored),
        customerName: "Hialeah Owner",
      },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("error");
    if (outcome.kind === "error") expect(outcome.message).toBe("save exploded");
    // The throw escaped runRefresh, but the failure is durable: the
    // order now carries the failed state, the plain-language note and
    // the attempt time the planner's backoff reads.
    const bookkeeping = deps.recordRefresh.mock.calls.at(-1)![0] as {
      data: {
        refresh_generation: number;
        refresh_state: string;
        refresh_note: string | null;
        refresh_attempted_at: string | null;
      };
    };
    expect(bookkeeping.data.refresh_state).toBe("failed");
    expect(bookkeeping.data.refresh_note).toBe("Automatic update stopped: save exploded");
    expect(bookkeeping.data.refresh_attempted_at).not.toBeNull();
    // And with that state stored, the planner plans nothing inside
    // the retry interval — no fresh red toast at the next login.
    const plan = planReportRefresh({
      order: {
        ...makeOrder(),
        refresh_generation: bookkeeping.data.refresh_generation ?? 0,
        refresh_measurement_version: 0,
        refresh_state: "failed",
        refresh_note: bookkeeping.data.refresh_note,
        refresh_attempted_at: bookkeeping.data.refresh_attempted_at,
        // The generated Row type predates migration 0087; a real
        // order row carries the refresh claim column, so the planner
        // input states it explicitly (null = no live claim).
        refresh_claimed_at: null,
      },
      drawing: stored,
      now: Date.now(),
    });
    expect(plan.action).toBe("none");
  });

  // ------------------------------------------------------------------
  // Cross-session concurrency guard (migration 0087). Two sessions
  // refreshing the same report at once — 2875 NW 4th St, 2026-12-04:
  // each saved its own revision-3 child of the same parent 20 ms
  // apart. The claim (one conditional update in the database) plus
  // the (parent_id, revision) unique index now make that
  // impossible, and the loser stands down quietly.
  // ------------------------------------------------------------------

  /** A claim store mirroring claimReportRefresh's conditional
   * update: the first claim inside the retry window wins; later
   * ones lose until the stored claim is older than the window. */
  function makeClaimStore(startClaimedAtMs: number | null = null) {
    let claimedAtMs = startClaimedAtMs;
    return {
      claimRefresh: vi.fn(async () => {
        const now = Date.now();
        if (claimedAtMs !== null && now - claimedAtMs < 6 * 60 * 60 * 1000) {
          return { claimed: false };
        }
        claimedAtMs = now;
        return { claimed: true };
      }),
    };
  }

  it("lets exactly one of two concurrent refreshes of the same report save a revision", async () => {
    mockDetectionService(COMPLETE_PAYLOAD);
    const store = makeClaimStore();
    const sharedSave = vi.fn(async () => ({ id: "drawing-new" }));
    const depsA = { ...makeDeps(), saveDrawing: sharedSave, claimRefresh: store.claimRefresh };
    const depsB = { ...makeDeps(), saveDrawing: sharedSave, claimRefresh: store.claimRefresh };
    stubOrderRowReads([
      REFRESH_ROW,
      {
        updated_at: "2026-12-04T12:05:00.000Z",
        file_path: OLD_PDF,
        status: "received",
        drawing_id: "drawing-new",
      },
    ]);
    const input = {
      order: makeOrder(),
      drawingRow: storedRow(storedDrawingFrom(DEFICIENT_PAYLOAD)),
      customerName: "Hialeah Owner",
    };

    const [outcomeA, outcomeB] = await Promise.all([
      refreshRoofReport(depsA, input, new AbortController().signal),
      refreshRoofReport(depsB, input, new AbortController().signal),
    ]);

    // One refresh ran end to end; the other stood down before
    // measuring or saving anything — exactly one new revision.
    expect([outcomeA.kind, outcomeB.kind].sort()).toEqual(["done", "superseded"]);
    expect(sharedSave).toHaveBeenCalledTimes(1);
    expect(storageUpload).toHaveBeenCalledTimes(1);
    // Neither session recorded a failure against the order.
    for (const deps of [depsA, depsB]) {
      for (const call of deps.recordRefresh.mock.calls) {
        const data = (call[0] as { data: { refresh_state: string } }).data;
        expect(data.refresh_state).not.toBe("failed");
      }
    }
  });

  it("stands down without measuring when the claim is already held", async () => {
    const calls = mockDetectionService(COMPLETE_PAYLOAD);
    const deps = { ...makeDeps(), claimRefresh: vi.fn(async () => ({ claimed: false })) };
    stubOrderRowReads([REFRESH_ROW]);

    const outcome = await refreshRoofReport(
      deps,
      {
        order: makeOrder(),
        drawingRow: storedRow(storedDrawingFrom(DEFICIENT_PAYLOAD)),
        customerName: "Hialeah Owner",
      },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("superseded");
    expect(calls.submits).toBe(0);
    expect(deps.saveDrawing).not.toHaveBeenCalled();
    expect(deps.recordRefresh).not.toHaveBeenCalled();
  });

  it("refreshes normally when the stored claim is older than the retry window", async () => {
    mockDetectionService(COMPLETE_PAYLOAD);
    const store = makeClaimStore(Date.now() - 7 * 60 * 60 * 1000);
    const deps = { ...makeDeps(), claimRefresh: store.claimRefresh };
    stubOrderRowReads([
      REFRESH_ROW,
      {
        updated_at: "2026-12-04T12:05:00.000Z",
        file_path: OLD_PDF,
        status: "received",
        drawing_id: "drawing-new",
      },
    ]);

    const outcome = await refreshRoofReport(
      deps,
      {
        order: makeOrder(),
        drawingRow: storedRow(storedDrawingFrom(DEFICIENT_PAYLOAD)),
        customerName: "Hialeah Owner",
      },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("done");
    expect(deps.saveDrawing).toHaveBeenCalledTimes(1);
  });

  it("treats a unique-violation on the revision save as a stand-down, not a failure", async () => {
    mockDetectionService(COMPLETE_PAYLOAD);
    const deps = { ...makeDeps(), claimRefresh: vi.fn(async () => ({ claimed: true })) };
    deps.saveDrawing.mockRejectedValue(
      new Error(
        'Database rejected the roof drawing/report save: duplicate key value violates unique constraint "roof_drawings_parent_revision_unique" (code 23505)',
      ),
    );
    stubOrderRowReads([REFRESH_ROW]);

    const outcome = await refreshRoofReport(
      deps,
      {
        order: makeOrder(),
        drawingRow: storedRow(storedDrawingFrom(DEFICIENT_PAYLOAD)),
        customerName: "Hialeah Owner",
      },
      new AbortController().signal,
    );

    // The other session's revision won; this one stands down and —
    // crucially — writes NO failed bookkeeping, so a healthy,
    // just-refreshed report is not parked behind the retry backoff
    // with a false "update stopped" note.
    expect(outcome.kind).toBe("superseded");
    expect(deps.recordRefresh).not.toHaveBeenCalled();
  });
});
