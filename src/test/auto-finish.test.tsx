import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  finishRoofReport,
  reportNeedsAutoFinish,
  type AutoFinishDeps,
  type AutoFinishProgress,
  type RoofDrawingRow,
  type RoofReportOrderRow,
} from "@/lib/auto-finish";
import {
  requestReportPdfRefresh,
  useAutoFinishClaim,
  useAutoFinishReports,
  type AutoFinishUiState,
} from "@/components/dashboard/use-auto-finish";
import {
  getMeasurementActivitySnapshot,
  resetMeasurementActivityForTests,
  setMeasurementNotifier,
  type MeasurementNotice,
} from "@/lib/measurement-activity";
import { drawingSchema, measureDrawing, roofPreset } from "@/lib/roof-geometry";
import { attachRoofOrderPdf, recordReportRefresh } from "@/lib/roof-orders.functions";
import { REPORT_PIPELINE_GENERATION } from "@/lib/report-refresh";
import { roofDrawingPdf } from "@/lib/roof-drawing-pdf";
import { saveRoofDrawing } from "@/lib/roof-drawing.functions";

// Storage + order-row seams the finish chain uses directly.
const storageUpload = vi.fn(async () => ({ error: null }));
const storageRemove = vi.fn(async () => ({ data: [], error: null }));
const storageDownload = vi.fn(async () => ({
  data: null,
  error: new Error("photo not found in test"),
}));
// The order-row re-read the attach step performs (updated_at for the
// optimistic-concurrency guard, plus file_path/status for the
// stale-attach recovery). Tests reconfigure it per scenario.
type OrderRowReadResult = {
  data: {
    updated_at: string;
    file_path: string | null;
    status: string;
    drawing_id?: string | null;
  };
  error: null;
};
const orderRowRead = vi.hoisted(() =>
  vi.fn(
    async (): Promise<OrderRowReadResult> => ({
      data: { updated_at: "2026-11-27T12:00:00.000Z", file_path: null, status: "requested" },
      error: null,
    }),
  ),
);

/** Queue the order rows successive state re-reads will observe;
 * the last row sticks for any further reads. */
function stubOrderRowReads(
  rows: Array<{
    updated_at: string;
    file_path: string | null;
    status: string;
    drawing_id?: string | null;
  }>,
) {
  orderRowRead.mockReset();
  for (const row of rows) orderRowRead.mockResolvedValueOnce({ data: row, error: null });
  const last = rows[rows.length - 1]!;
  orderRowRead.mockResolvedValue({ data: last, error: null });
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
// Server functions, bound through useServerFn in the hook.
vi.mock("@/lib/roof-drawing.functions", () => ({
  saveRoofDrawing: vi.fn(async () => ({ id: "drawing-new" })),
}));
vi.mock("@/lib/roof-orders.functions", () => ({
  attachRoofOrderPdf: vi.fn(async () => ({ id: "order-1" })),
  recordReportRefresh: vi.fn(async () => ({ id: "order-1" })),
  claimReportRefresh: vi.fn(async () => ({ claimed: true })),
  claimReportFinish: vi.fn(async () => ({ claimed: true })),
  retryRoofOrder: vi.fn(async () => ({ id: "order-1" })),
}));
vi.mock("@/lib/report-aerial.functions", () => ({
  loadReportAerial: vi.fn(async () => ({})),
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
}));

const ORDER_ID = "11111111-1111-4111-8111-111111111111";

function makeOrder(overrides: Record<string, unknown> = {}): RoofReportOrderRow {
  return {
    id: ORDER_ID,
    customer_id: "22222222-2222-4222-8222-222222222222",
    property_id: "33333333-3333-4333-8333-333333333333",
    address: "4311 SW 32nd Dr, West Park, FL 33023",
    title: "4311 SW 32nd Dr, West Park, FL, 33023",
    provider: "manual",
    status: "requested",
    provider_reference: "",
    file_path: null,
    measurements: null,
    notes: "",
    customer_phone: "",
    customer_email: "",
    drawing_id: null,
    reviewed_at: null,
    created_at: "2026-11-27T15:00:00.000Z",
    updated_at: "2026-11-27T15:00:00.000Z",
    ...overrides,
  } as RoofReportOrderRow;
}

const LIDAR_RESULT = {
  status: "lidar_facets",
  verification: "unverified_public_data",
  matched_address: "4311 SW 32nd Dr, West Park, FL 33023",
  location: { lat: 25.47, lon: -80.48 },
  footprint: {
    source: "OpenStreetMap",
    area_sqft: 1200,
    polygon_geojson: {
      type: "Polygon",
      coordinates: [
        [
          [-80.4801, 25.4699],
          [-80.4799, 25.4699],
          [-80.4799, 25.4701],
          [-80.4801, 25.4701],
          [-80.4801, 25.4699],
        ],
      ],
    },
  },
  roof: {
    facet_count: 1,
    area_sqft: 1200,
    total_squares: 12,
    dominant_pitch_rise_per_12: 6,
    edge_lengths_lf: { ridge: 10, hip: 0, valley: 0, eave: 40, rake: 20, pitch_change: 0 },
    facets: [
      {
        id: "facet-1",
        point_count: 200,
        pitch_degrees: 26.57,
        pitch_rise_per_12: 6,
        azimuth_degrees: 180,
        area_sqft: 1200,
        squares: 12,
        boundary_latlon: [
          [25.4699, -80.4801, 10],
          [25.4699, -80.4799, 11],
          [25.4701, -80.4799, 12],
          [25.4701, -80.4801, 11],
          [25.4699, -80.4801, 10],
        ],
      },
    ],
  },
  fallback: { available: false, mode: null, footprint_area_sqft: 1200, message: null },
  disclaimer: "Preliminary public-data result.",
};

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function mockDetectionService(behavior: { loseFirstJob?: boolean; alwaysLose?: boolean } = {}) {
  const calls = { submits: 0 };
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith("/v1/roof/analyze/jobs") && init?.method === "POST") {
      calls.submits += 1;
      return jsonResponse(202, { job_id: `job-${calls.submits}`, status: "queued" });
    }
    const match = url.match(/\/v1\/roof\/analyze\/jobs\/(job-\d+)$/);
    if (match) {
      const jobId = match[1]!;
      if (behavior.alwaysLose || (behavior.loseFirstJob && jobId === "job-1")) {
        return jsonResponse(404, { detail: { code: "job_not_found", message: "resubmit" } });
      }
      return jsonResponse(200, { job_id: jobId, status: "complete", result: LIDAR_RESULT });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  return calls;
}

function makeDeps(): AutoFinishDeps & {
  saveDrawing: ReturnType<typeof vi.fn>;
  attachPdf: ReturnType<typeof vi.fn>;
  loadAerial: ReturnType<typeof vi.fn>;
} {
  return {
    saveDrawing: vi.fn(async () => ({ id: "drawing-new" })),
    attachPdf: vi.fn(async () => ({ id: ORDER_ID })),
    loadAerial: vi.fn(async () => ({})),
  };
}

beforeEach(() => {
  vi.stubEnv("VITE_ROOF_DETECTION_API_URL", "https://roof-detection.example.com");
  vi.stubGlobal("fetch", vi.fn());
  vi.clearAllMocks();
  // The finish chain re-reads the order row before it starts, so a
  // previous test's stubbed rows must not leak into the next test:
  // restore the default never-moved row.
  orderRowRead.mockReset();
  orderRowRead.mockResolvedValue({
    data: { updated_at: "2026-11-27T12:00:00.000Z", file_path: null, status: "requested" },
    error: null,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("reportNeedsAutoFinish", () => {
  it("selects only our own still-awaiting reports", () => {
    expect(reportNeedsAutoFinish(makeOrder())).toBe(true);
    expect(reportNeedsAutoFinish(makeOrder({ file_path: "roof-report/x/y.pdf" }))).toBe(false);
    expect(reportNeedsAutoFinish(makeOrder({ provider: "eagleview" }))).toBe(false);
    expect(reportNeedsAutoFinish(makeOrder({ status: "received" }))).toBe(false);
    expect(reportNeedsAutoFinish(makeOrder({ status: "reviewed" }))).toBe(false);
    expect(reportNeedsAutoFinish(makeOrder({ status: "cancelled" }))).toBe(false);
  });
});

describe("finishRoofReport", () => {
  it("measures an awaiting report with exactly one job submission and runs the whole chain", async () => {
    const calls = mockDetectionService();
    const deps = makeDeps();
    const phases: AutoFinishProgress["phase"][] = [];
    deps.onProgress = (update) => phases.push(update.phase);

    const outcome = await finishRoofReport(
      deps,
      { order: makeOrder(), drawingRow: null, customerName: "West Park Owner" },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("done");
    expect(calls.submits).toBe(1);
    // Drawing saved against the report, with geometry that parses and
    // measures like a workspace-produced drawing.
    expect(deps.saveDrawing).toHaveBeenCalledTimes(1);
    const saved = deps.saveDrawing.mock.calls[0]![0] as {
      data: { report_order_id: string; property_id: string; geometry: unknown };
    };
    expect(saved.data.report_order_id).toBe(ORDER_ID);
    expect(saved.data.property_id).toBe("33333333-3333-4333-8333-333333333333");
    const geometry = drawingSchema.parse(saved.data.geometry);
    expect(measureDrawing(geometry).area).toBeGreaterThan(0);
    // PDF uploaded under the report's folder, versioned to the
    // drawing it was built from, and attached against the order's
    // fresh updated_at.
    expect(storageUpload).toHaveBeenCalledTimes(1);
    const uploadedPath = (storageUpload.mock.calls[0] as unknown as [string])[0];
    expect(uploadedPath).toMatch(
      new RegExp(`^roof-report/${ORDER_ID}/drawing-new-[a-f0-9-]+\\.pdf$`),
    );
    expect(deps.attachPdf).toHaveBeenCalledTimes(1);
    expect(deps.attachPdf.mock.calls[0]![0]).toEqual({
      data: { id: ORDER_ID, path: uploadedPath, updated_at: "2026-11-27T12:00:00.000Z" },
    });
    expect(phases).toContain("measuring");
    expect(phases).toContain("saving");
    expect(phases).toContain("building-pdf");
  });

  it("passes the aerial window's half-extent to the PDF so the sketch can sit on the photo", async () => {
    mockDetectionService();
    const deps = makeDeps();
    deps.loadAerial = vi.fn(async () => ({
      imageBase64: "AAAA",
      mime: "image/jpeg",
      source: "USDA National Agriculture Imagery Program (NAIP)",
      latitude: 25.47,
      longitude: -80.48,
    }));

    const outcome = await finishRoofReport(
      deps,
      { order: makeOrder(), drawingRow: null, customerName: "West Park Owner" },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("done");
    expect(deps.loadAerial).toHaveBeenCalledTimes(1);
    const pdfMock = vi.mocked(roofDrawingPdf);
    expect(pdfMock).toHaveBeenCalled();
    const photos = pdfMock.mock.calls[0]![4] as Array<{
      category: string;
      halfExtentMeters?: number;
    }>;
    const aerial = photos.find((photo) => photo.category === "aerial");
    expect(aerial).toBeDefined();
    // roofCoverFraming sizes the window from the roof: 24–42 m.
    expect(aerial!.halfExtentMeters).toBeGreaterThanOrEqual(24);
    expect(aerial!.halfExtentMeters).toBeLessThanOrEqual(42);
  });

  it("resubmits automatically when the service loses the job", async () => {
    const calls = mockDetectionService({ loseFirstJob: true });
    const deps = makeDeps();

    const outcome = await finishRoofReport(
      deps,
      { order: makeOrder(), drawingRow: null, customerName: "" },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("done");
    expect(calls.submits).toBe(2);
    expect(deps.saveDrawing).toHaveBeenCalledTimes(1);
    expect(deps.attachPdf).toHaveBeenCalledTimes(1);
  });

  it("stops at the resubmit cap when the service keeps losing jobs", async () => {
    const calls = mockDetectionService({ alwaysLose: true });
    const deps = makeDeps();

    const outcome = await finishRoofReport(
      deps,
      { order: makeOrder(), drawingRow: null, customerName: "" },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("error");
    // Initial submission plus the existing budget of 3 resubmits.
    expect(calls.submits).toBe(4);
    expect(deps.saveDrawing).not.toHaveBeenCalled();
    expect(deps.attachPdf).not.toHaveBeenCalled();
  });

  it("skips measurement entirely when a drawing is already saved and only builds the PDF", async () => {
    const deps = makeDeps();
    const drawingRow = {
      id: "drawing-1",
      geometry: roofPreset("gable"),
      media: [],
    } as unknown as RoofDrawingRow;

    const outcome = await finishRoofReport(
      deps,
      {
        order: makeOrder({ drawing_id: "drawing-1" }),
        drawingRow,
        customerName: "Ricardo Rodriguez",
      },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("done");
    expect(fetch).not.toHaveBeenCalled();
    expect(deps.saveDrawing).not.toHaveBeenCalled();
    expect(storageUpload).toHaveBeenCalledTimes(1);
    expect(deps.attachPdf).toHaveBeenCalledTimes(1);
  });
});

describe("useAutoFinishReports on the reports list", () => {
  function Harness({ orders }: { orders: RoofReportOrderRow[] }) {
    useAutoFinishReports(orders, [], []);
    return null;
  }

  it("submits an awaiting report exactly once on list load, even across refetches", async () => {
    const calls = mockDetectionService();
    const order = makeOrder();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = (rows: RoofReportOrderRow[]) => (
      <QueryClientProvider client={client}>
        <Harness orders={rows} />
      </QueryClientProvider>
    );
    const view = render(tree([order]));

    await waitFor(() => expect(vi.mocked(attachRoofOrderPdf)).toHaveBeenCalledTimes(1));
    expect(calls.submits).toBe(1);
    expect(vi.mocked(saveRoofDrawing)).toHaveBeenCalledTimes(1);

    // A refetch hands the hook a fresh array with the same report:
    // the attempt guard must keep it from submitting a second job.
    view.rerender(tree([makeOrder()]));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(calls.submits).toBe(1);
    expect(vi.mocked(saveRoofDrawing)).toHaveBeenCalledTimes(1);
  });
});

describe("useAutoFinishReports on the measurements tab surface", () => {
  // The Roof measurements tab calls the very same hook as the reports
  // list. An open workspace no longer disables the tab's finisher —
  // it claims its own report with the engine (the harness mirrors
  // that with useAutoFinishClaim on the first order), so other
  // reports keep finishing. The guards under test (attempt set,
  // concurrency cap, claim registry) are module-level, so the two
  // surfaces share them in these renders just like they do in the
  // app. Each test uses its own report ids because terminal attempts
  // are remembered for the whole session.
  let listStates: ReadonlyMap<string, AutoFinishUiState> = new Map();
  let tabStates: ReadonlyMap<string, AutoFinishUiState> = new Map();

  function ListHarness({
    orders,
    drawings = [],
  }: {
    orders: RoofReportOrderRow[];
    drawings?: RoofDrawingRow[];
  }) {
    listStates = useAutoFinishReports(orders, drawings, []);
    return null;
  }

  function TabHarness({
    orders,
    drawings = [],
    workspaceOpen = false,
  }: {
    orders: RoofReportOrderRow[];
    drawings?: RoofDrawingRow[];
    workspaceOpen?: boolean;
  }) {
    // The claim registers before the finisher's mount sync — the
    // same order the real workspace (mounted first) achieves.
    useAutoFinishClaim(workspaceOpen ? (orders[0]?.id ?? null) : null);
    tabStates = useAutoFinishReports(orders, drawings, []);
    return null;
  }

  function tree(client: QueryClient, children: ReactNode) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }

  function newClient() {
    return new QueryClient({ defaultOptions: { queries: { retry: false } } });
  }

  const tick = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

  it("finishes an awaiting report from the tab grid exactly once, even across refetches", async () => {
    const calls = mockDetectionService();
    const identity = {
      id: "44444444-4444-4444-8444-444444444441",
      updated_at: "2026-11-27T16:00:00.000Z",
    };
    const client = newClient();
    const view = render(tree(client, <TabHarness orders={[makeOrder(identity)]} />));

    await waitFor(() => expect(vi.mocked(attachRoofOrderPdf)).toHaveBeenCalledTimes(1));
    expect(calls.submits).toBe(1);
    expect(vi.mocked(saveRoofDrawing)).toHaveBeenCalledTimes(1);

    view.rerender(tree(client, <TabHarness orders={[makeOrder(identity)]} />));
    await tick();
    expect(calls.submits).toBe(1);
    expect(vi.mocked(saveRoofDrawing)).toHaveBeenCalledTimes(1);
  });

  it("does not double-submit when the reports list and the tab are mounted at the same time", async () => {
    const calls = mockDetectionService();
    const order = makeOrder({
      id: "44444444-4444-4444-8444-444444444442",
      updated_at: "2026-11-27T16:05:00.000Z",
    });
    const client = newClient();
    render(
      tree(
        client,
        <>
          <ListHarness orders={[order]} />
          <TabHarness orders={[order]} />
        </>,
      ),
    );

    await waitFor(() => expect(vi.mocked(attachRoofOrderPdf)).toHaveBeenCalledTimes(1));
    await tick();
    expect(calls.submits).toBe(1);
    expect(vi.mocked(saveRoofDrawing)).toHaveBeenCalledTimes(1);
  });

  it("does not resubmit a report version the list surface already attempted to a terminal error", async () => {
    const calls = mockDetectionService({ alwaysLose: true });
    const order = makeOrder({
      id: "44444444-4444-4444-8444-444444444443",
      updated_at: "2026-11-27T16:10:00.000Z",
    });
    const client = newClient();
    const list = render(tree(client, <ListHarness orders={[order]} />));

    // The list's run burns its whole resubmit budget and lands on the
    // terminal error state; that attempt is remembered session-wide.
    await waitFor(() => expect(listStates.get(order.id)?.phase).toBe("error"));
    expect(calls.submits).toBe(4);
    list.unmount();

    render(tree(client, <TabHarness orders={[order]} />));
    await tick(250);
    expect(calls.submits).toBe(4);
    expect(vi.mocked(attachRoofOrderPdf)).not.toHaveBeenCalled();
    expect(vi.mocked(saveRoofDrawing)).not.toHaveBeenCalled();
  });

  it("holds the shared concurrency cap across both surfaces and finishes every report once", async () => {
    let released = false;
    const calls = { submits: 0 };
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/roof/analyze/jobs") && init?.method === "POST") {
        calls.submits += 1;
        return jsonResponse(202, { job_id: `job-${calls.submits}`, status: "queued" });
      }
      const match = url.match(/\/v1\/roof\/analyze\/jobs\/(job-\d+)$/);
      if (match) {
        if (!released) {
          return jsonResponse(200, {
            job_id: match[1],
            status: "running",
            stage: "fitting_planes",
            detail: "Fitting roof planes to the LiDAR points",
            download_fraction: null,
          });
        }
        return jsonResponse(200, { job_id: match[1], status: "complete", result: LIDAR_RESULT });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    const orders = [1, 2, 3, 4].map((n) =>
      makeOrder({
        id: `44444444-4444-4444-8444-44444444445${n}`,
        updated_at: `2026-11-27T16:2${n}:00.000Z`,
      }),
    );
    const client = newClient();
    render(
      tree(
        client,
        <>
          <ListHarness orders={orders} />
          <TabHarness orders={orders} />
        </>,
      ),
    );

    // Four eligible reports, two surfaces, one shared cap of 3:
    // only three measurement jobs may be in flight at once.
    await waitFor(() => expect(calls.submits).toBe(3));
    await tick(250);
    expect(calls.submits).toBe(3);

    released = true;
    await waitFor(() => expect(vi.mocked(attachRoofOrderPdf)).toHaveBeenCalledTimes(4), {
      timeout: 15000,
    });
    expect(calls.submits).toBe(4);
    expect(vi.mocked(saveRoofDrawing)).toHaveBeenCalledTimes(4);
  }, 20000);

  it("builds only the PDF for a drawing-saved report on the tab — no measurement, no re-save", async () => {
    const order = makeOrder({
      id: "44444444-4444-4444-8444-444444444445",
      updated_at: "2026-11-27T16:30:00.000Z",
      drawing_id: "drawing-1",
    });
    const drawingRow = {
      id: "drawing-1",
      geometry: roofPreset("gable"),
      media: [],
    } as unknown as RoofDrawingRow;
    const client = newClient();
    render(tree(client, <TabHarness orders={[order]} drawings={[drawingRow]} />));

    await waitFor(() => expect(vi.mocked(attachRoofOrderPdf)).toHaveBeenCalledTimes(1));
    expect(fetch).not.toHaveBeenCalled();
    expect(vi.mocked(saveRoofDrawing)).not.toHaveBeenCalled();
    expect(storageUpload).toHaveBeenCalledTimes(1);
  });

  it("leaves a claimed report to its open workspace, then starts when the workspace hands it back", async () => {
    const calls = mockDetectionService();
    const order = makeOrder({
      id: "44444444-4444-4444-8444-444444444446",
      updated_at: "2026-11-27T16:35:00.000Z",
    });
    const client = newClient();
    const view = render(tree(client, <TabHarness orders={[order]} workspaceOpen />));

    await tick(250);
    expect(calls.submits).toBe(0);
    expect(tabStates.get(order.id)).toBeUndefined();

    view.rerender(tree(client, <TabHarness orders={[order]} />));
    await waitFor(() => expect(vi.mocked(attachRoofOrderPdf)).toHaveBeenCalledTimes(1));
    expect(calls.submits).toBe(1);
  });

  it("wires the finisher and the shared live status into the measurements tab grid", () => {
    const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
    const tab = read("src/components/dashboard/RoofMeasurementsTab.tsx");
    expect(tab).toContain("useAutoFinishReports(");
    expect(tab).toContain("AutoFinishStatus");
    // The reports list renders the same shared status component.
    expect(read("src/components/dashboard/RoofReports.tsx")).toContain("AutoFinishStatus");
  });
});

describe("finishRoofReport when the report moves during the attach", () => {
  // The races Fredy hit live (2026-11-27 ~6:01 PM and ~6:18 PM): a
  // second writer moved the report while the engine finished, the
  // attach met the stale-version guard, and the card recorded a
  // terminal error for a report that had actually finished. These
  // tests pin the reconcile loop: fresh reads before every decision,
  // keep reconciling while the report is still moving, land done
  // when its state settles — and fail honestly only when it never
  // does. (The first stubbed row is consumed by the chain's own
  // start-of-run fresh read.)
  const STALE_ATTACH = new Error("Reload the report request before attaching this PDF");
  const drawingRow = {
    id: "drawing-1",
    geometry: roofPreset("gable"),
    media: [],
  } as unknown as RoofDrawingRow;
  const savedOrder = () => makeOrder({ drawing_id: "drawing-1" });

  it("resolves as done when the re-read shows a PDF was already attached through another writer", async () => {
    stubOrderRowReads([
      {
        updated_at: "2026-11-27T18:00:00.000Z",
        file_path: null,
        status: "requested",
        drawing_id: "drawing-1",
      },
      {
        updated_at: "2026-11-27T18:00:00.000Z",
        file_path: null,
        status: "requested",
        drawing_id: "drawing-1",
      },
      {
        updated_at: "2026-11-27T18:01:00.000Z",
        file_path: `roof-report/${ORDER_ID}/workspace.pdf`,
        status: "received",
        drawing_id: "drawing-1",
      },
    ]);
    const deps = makeDeps();
    deps.attachPdf.mockRejectedValueOnce(STALE_ATTACH);

    const outcome = await finishRoofReport(
      deps,
      { order: savedOrder(), drawingRow, customerName: "" },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("done");
    // One attach attempt, one upload — no retry storm — and the
    // chain's own duplicate upload is cleaned up, not orphaned.
    expect(deps.attachPdf).toHaveBeenCalledTimes(1);
    expect(storageUpload).toHaveBeenCalledTimes(1);
    expect(storageRemove).toHaveBeenCalledTimes(1);
    const removedPaths = (storageRemove.mock.calls[0] as unknown as [string[]])[0];
    expect(removedPaths).toHaveLength(1);
    // The chain's own upload, versioned to the drawing it was built from.
    expect(removedPaths[0]).toMatch(
      new RegExp(`^roof-report/${ORDER_ID}/drawing-1-[a-f0-9-]+\\.pdf$`),
    );
  });

  it("retries the attach with the freshly read version when the order is still PDF-less", async () => {
    stubOrderRowReads([
      {
        updated_at: "2026-11-27T18:00:00.000Z",
        file_path: null,
        status: "requested",
        drawing_id: "drawing-1",
      },
      {
        updated_at: "2026-11-27T18:00:00.000Z",
        file_path: null,
        status: "requested",
        drawing_id: "drawing-1",
      },
      {
        updated_at: "2026-11-27T18:02:00.000Z",
        file_path: null,
        status: "requested",
        drawing_id: "drawing-1",
      },
    ]);
    const deps = makeDeps();
    deps.attachPdf.mockRejectedValueOnce(STALE_ATTACH);

    const outcome = await finishRoofReport(
      deps,
      { order: savedOrder(), drawingRow, customerName: "" },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("done");
    expect(deps.attachPdf).toHaveBeenCalledTimes(2);
    const first = deps.attachPdf.mock.calls[0]![0] as {
      data: { updated_at: string };
    };
    const retry = deps.attachPdf.mock.calls[1]![0] as {
      data: { id: string; path: string; updated_at: string };
    };
    expect(first.data.updated_at).toBe("2026-11-27T18:00:00.000Z");
    expect(retry.data.updated_at).toBe("2026-11-27T18:02:00.000Z");
    // The retry attaches the same single upload; nothing is removed.
    expect(retry.data.path).toBe(
      (deps.attachPdf.mock.calls[0]![0] as { data: { path: string } }).data.path,
    );
    expect(storageUpload).toHaveBeenCalledTimes(1);
    expect(storageRemove).not.toHaveBeenCalled();
  });

  it("fails honestly when the report keeps changing under every attach attempt", async () => {
    stubOrderRowReads([
      {
        updated_at: "2026-11-27T18:00:00.000Z",
        file_path: null,
        status: "requested",
        drawing_id: "drawing-1",
      },
      {
        updated_at: "2026-11-27T18:02:00.000Z",
        file_path: null,
        status: "requested",
        drawing_id: "drawing-1",
      },
    ]);
    const deps = makeDeps();
    deps.attachPdf.mockRejectedValue(STALE_ATTACH);

    const outcome = await finishRoofReport(
      deps,
      { order: savedOrder(), drawingRow, customerName: "" },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("error");
    if (outcome.kind === "error") {
      expect(outcome.message).toContain("The report changed while it was finishing");
      expect(outcome.message).not.toBe("Reload the report request before attaching this PDF");
    }
    // The reconcile loop retried against fresh reads before giving
    // up — it never errors on the first stale rejection.
    expect(deps.attachPdf).toHaveBeenCalledTimes(4);
    // The failed chain still cleans up its own upload.
    expect(storageRemove).toHaveBeenCalledTimes(1);
  });

  it("keeps reconciling while another writer keeps the report moving, and lands done when that writer's PDF attaches", async () => {
    // Fredy's second live failure (2026-11-27 ~6:18 PM): the
    // workspace's own chain kept writing while the engine finished —
    // the report's version moved under the engine's first attach AND
    // under its single retry, so #247's recovery gave up with the
    // double-stale error even though the report finished a moment
    // later through the other writer. The attach must keep
    // reconciling against fresh reads until the report's state
    // settles: here the other writer attaches on the fourth read.
    stubOrderRowReads([
      {
        updated_at: "2026-11-27T18:29:40.000Z",
        file_path: null,
        status: "requested",
        drawing_id: "drawing-1",
      },
      {
        updated_at: "2026-11-27T18:30:00.000Z",
        file_path: null,
        status: "requested",
        drawing_id: "drawing-1",
      },
      {
        updated_at: "2026-11-27T18:30:20.000Z",
        file_path: null,
        status: "requested",
        drawing_id: "drawing-1",
      },
      {
        updated_at: "2026-11-27T18:30:40.000Z",
        file_path: null,
        status: "requested",
        drawing_id: "drawing-1",
      },
      {
        updated_at: "2026-11-27T18:31:00.000Z",
        file_path: `roof-report/${ORDER_ID}/workspace.pdf`,
        status: "received",
        drawing_id: "drawing-1",
      },
    ]);
    const deps = makeDeps();
    deps.attachPdf.mockRejectedValue(STALE_ATTACH);

    const outcome = await finishRoofReport(
      deps,
      { order: savedOrder(), drawingRow, customerName: "" },
      new AbortController().signal,
    );

    expect(outcome.kind).toBe("done");
    // Three attach attempts met the moving version; the fourth read
    // showed the finished report, so no fourth attach was needed —
    // and this chain's duplicate upload was cleaned up.
    expect(deps.attachPdf).toHaveBeenCalledTimes(3);
    expect(storageRemove).toHaveBeenCalledTimes(1);
  });
});

describe("the open workspace's claim on its report", () => {
  // A report's workspace claims the report with the shared engine
  // for as long as it is open — the engine never starts a claimed
  // report, whatever surface mounted it. The harness mirrors the
  // real mount order: the claim registers before the finisher's
  // mount sync runs.
  function WorkspaceHarness({
    orders,
    drawings = [],
    workspaceReportId,
  }: {
    orders: RoofReportOrderRow[];
    drawings?: RoofDrawingRow[];
    workspaceReportId: string | null;
  }) {
    useAutoFinishClaim(workspaceReportId);
    useAutoFinishReports(orders, drawings, []);
    return null;
  }

  function tree(client: QueryClient, children: ReactNode) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  }

  function newClient() {
    return new QueryClient({ defaultOptions: { queries: { retry: false } } });
  }

  const tick = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

  it("does not start a report whose workspace is open, and starts it when the workspace closes", async () => {
    const calls = mockDetectionService();
    const order = makeOrder({
      id: "66666666-6666-4666-8666-666666666601",
      updated_at: "2026-11-27T18:10:00.000Z",
    });
    const client = newClient();
    const view = render(
      tree(client, <WorkspaceHarness orders={[order]} workspaceReportId={order.id} />),
    );

    await tick(250);
    expect(calls.submits).toBe(0);
    expect(vi.mocked(saveRoofDrawing)).not.toHaveBeenCalled();
    expect(vi.mocked(attachRoofOrderPdf)).not.toHaveBeenCalled();

    view.rerender(tree(client, <WorkspaceHarness orders={[order]} workspaceReportId={null} />));
    await waitFor(() => expect(vi.mocked(attachRoofOrderPdf)).toHaveBeenCalledTimes(1));
    expect(calls.submits).toBe(1);
    expect(vi.mocked(saveRoofDrawing)).toHaveBeenCalledTimes(1);
  });

  it("hands off a finish already in flight when the workspace opens — no error, no duplicate attach", async () => {
    let released = false;
    const calls = { submits: 0 };
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/roof/analyze/jobs") && init?.method === "POST") {
        calls.submits += 1;
        return jsonResponse(202, { job_id: `job-${calls.submits}`, status: "queued" });
      }
      const match = url.match(/\/v1\/roof\/analyze\/jobs\/(job-\d+)$/);
      if (match) {
        if (!released) {
          return jsonResponse(200, {
            job_id: match[1],
            status: "running",
            stage: "fitting_planes",
            detail: "Fitting roof planes to the LiDAR points",
            download_fraction: null,
          });
        }
        return jsonResponse(200, { job_id: match[1], status: "complete", result: LIDAR_RESULT });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    resetMeasurementActivityForTests();
    const notices: MeasurementNotice[] = [];
    setMeasurementNotifier((notice) => notices.push(notice));
    const order = makeOrder({
      id: "66666666-6666-4666-8666-666666666602",
      updated_at: "2026-11-27T18:15:00.000Z",
    });
    const client = newClient();
    try {
      const view = render(
        tree(client, <WorkspaceHarness orders={[order]} workspaceReportId={null} />),
      );
      await waitFor(() => expect(calls.submits).toBe(1));

      // The workspace opens mid-measurement: the engine hands the
      // report over (aborts its chain) instead of racing it.
      view.rerender(
        tree(client, <WorkspaceHarness orders={[order]} workspaceReportId={order.id} />),
      );
      await tick(250);
      expect(
        getMeasurementActivitySnapshot().find((entry) => entry.id === order.id),
      ).toBeUndefined();
      expect(notices.filter((notice) => notice.id === order.id)).toEqual([]);
      expect(vi.mocked(attachRoofOrderPdf)).not.toHaveBeenCalled();

      // The workspace closes without finishing: the engine resumes
      // the report and completes it — exactly one attach overall.
      released = true;
      view.rerender(tree(client, <WorkspaceHarness orders={[order]} workspaceReportId={null} />));
      await waitFor(() => expect(vi.mocked(attachRoofOrderPdf)).toHaveBeenCalledTimes(1), {
        timeout: 15000,
      });
      expect(notices.filter((notice) => notice.id === order.id)).toEqual([
        { kind: "ready", id: order.id, address: order.address },
      ]);
    } finally {
      setMeasurementNotifier(null);
    }
  }, 20000);

  it("records a ready notification — not an error — when a PDF lands through another writer during the attach", async () => {
    resetMeasurementActivityForTests();
    const notices: MeasurementNotice[] = [];
    setMeasurementNotifier((notice) => notices.push(notice));
    stubOrderRowReads([
      {
        updated_at: "2026-11-27T18:20:00.000Z",
        file_path: null,
        status: "requested",
        drawing_id: "drawing-1",
      },
      {
        updated_at: "2026-11-27T18:20:00.000Z",
        file_path: null,
        status: "requested",
        drawing_id: "drawing-1",
      },
      {
        updated_at: "2026-11-27T18:21:00.000Z",
        file_path: "roof-report/66666666-6666-4666-8666-666666666603/workspace.pdf",
        status: "received",
        drawing_id: "drawing-1",
      },
    ]);
    vi.mocked(attachRoofOrderPdf).mockRejectedValueOnce(
      new Error("Reload the report request before attaching this PDF"),
    );
    const order = makeOrder({
      id: "66666666-6666-4666-8666-666666666603",
      updated_at: "2026-11-27T18:20:00.000Z",
      drawing_id: "drawing-1",
    });
    const drawingRow = {
      id: "drawing-1",
      geometry: roofPreset("gable"),
      media: [],
    } as unknown as RoofDrawingRow;
    const client = newClient();
    try {
      render(
        tree(
          client,
          <WorkspaceHarness orders={[order]} drawings={[drawingRow]} workspaceReportId={null} />,
        ),
      );
      await waitFor(() =>
        expect(
          getMeasurementActivitySnapshot().find((entry) => entry.id === order.id)?.status,
        ).toBe("ready"),
      );
      expect(vi.mocked(attachRoofOrderPdf)).toHaveBeenCalledTimes(1);
      expect(notices.filter((notice) => notice.id === order.id)).toEqual([
        { kind: "ready", id: order.id, address: order.address },
      ]);
    } finally {
      setMeasurementNotifier(null);
    }
  });

  it("regenerates the PDF when the workspace re-saves a drawing over an existing PDF", async () => {
    // The refresh hand-off: the workspace saved a new drawing
    // revision over a report that already carries a PDF and
    // registered the intent instead of attaching anything itself.
    // The engine rebuilds the PDF from the new drawing, replaces
    // the file, and removes the superseded one. The on-file PDF
    // here is already versioned to the current drawing, so the
    // stale-PDF safety net stays silent on mount — this test pins
    // the intent path itself, while the safety-net test below pins
    // the case where no intent was ever registered.
    resetMeasurementActivityForTests();
    const notices: MeasurementNotice[] = [];
    setMeasurementNotifier((notice) => notices.push(notice));
    const drawingId = "22222222-2222-4222-8222-222222222222";
    const oldPath = `roof-report/66666666-6666-4666-8666-666666666604/${drawingId}-5d93bc68-25df-4dfd-a5ee-bfc546701982.pdf`;
    const order = makeOrder({
      id: "66666666-6666-4666-8666-666666666604",
      updated_at: "2026-11-27T18:25:00.000Z",
      drawing_id: drawingId,
      file_path: oldPath,
      status: "received",
    });
    const drawingRow = {
      id: drawingId,
      geometry: roofPreset("gable"),
      media: [],
    } as unknown as RoofDrawingRow;
    const client = newClient();
    try {
      render(
        tree(
          client,
          <WorkspaceHarness orders={[order]} drawings={[drawingRow]} workspaceReportId={null} />,
        ),
      );
      // A finished report is not eligible on its own — nothing runs
      // until the workspace's refresh intent lands.
      await tick(200);
      expect(vi.mocked(attachRoofOrderPdf)).not.toHaveBeenCalled();
      act(() => requestReportPdfRefresh(order.id, drawingId));
      await waitFor(() => expect(vi.mocked(attachRoofOrderPdf)).toHaveBeenCalledTimes(1));
      const attached = vi.mocked(attachRoofOrderPdf).mock.calls[0]![0] as {
        data: { id: string; path: string };
      };
      expect(attached.data.id).toBe(order.id);
      expect(attached.data.path).toMatch(new RegExp(`^roof-report/${order.id}/`));
      expect(attached.data.path).not.toBe(oldPath);
      // The superseded file is removed; the refresh notifies once.
      expect(storageRemove).toHaveBeenCalledWith([oldPath]);
      expect(notices.filter((notice) => notice.id === order.id)).toEqual([
        { kind: "ready", id: order.id, address: order.address },
      ]);
      // No measurement was submitted and no drawing was re-saved.
      expect(fetch).not.toHaveBeenCalled();
      expect(vi.mocked(saveRoofDrawing)).not.toHaveBeenCalled();
    } finally {
      setMeasurementNotifier(null);
    }
  });

  it("regenerates the PDF when the on-file PDF predates the current drawing, with no refresh intent", async () => {
    // The stale-PDF safety net: a report whose on-file PDF was built
    // from an older drawing (here a legacy unversioned file, the
    // kind every report carried before PDFs were versioned to their
    // drawing) regenerates from the current drawing on list load
    // alone — no workspace save, no refresh intent. This is the
    // case a lost intent used to strand: the normal path only
    // enqueues reports with no PDF at all, so the old file stayed
    // on the row indefinitely.
    resetMeasurementActivityForTests();
    const notices: MeasurementNotice[] = [];
    setMeasurementNotifier((notice) => notices.push(notice));
    const oldPath =
      "roof-report/77777777-7777-4777-8777-777777777707/5d93bc68-25df-4dfd-a5ee-bfc546701982.pdf";
    const order = makeOrder({
      id: "77777777-7777-4777-8777-777777777707",
      updated_at: "2026-11-27T18:30:00.000Z",
      drawing_id: "drawing-2",
      file_path: oldPath,
      status: "received",
    });
    const drawingRow = {
      id: "drawing-2",
      geometry: roofPreset("gable"),
      media: [],
    } as unknown as RoofDrawingRow;
    const client = newClient();
    try {
      render(
        tree(
          client,
          <WorkspaceHarness orders={[order]} drawings={[drawingRow]} workspaceReportId={null} />,
        ),
      );
      // No intent was ever registered — the safety net alone must
      // rebuild the PDF from the current drawing.
      await waitFor(() => expect(vi.mocked(attachRoofOrderPdf)).toHaveBeenCalledTimes(1));
      const attached = vi.mocked(attachRoofOrderPdf).mock.calls[0]![0] as {
        data: { id: string; path: string };
      };
      expect(attached.data.id).toBe(order.id);
      // The new file is versioned to the drawing it was built from.
      expect(attached.data.path).toMatch(new RegExp(`^roof-report/${order.id}/drawing-2-`));
      expect(attached.data.path).not.toBe(oldPath);
      // The superseded file is removed; the refresh notifies once.
      expect(storageRemove).toHaveBeenCalledWith([oldPath]);
      expect(notices.filter((notice) => notice.id === order.id)).toEqual([
        { kind: "ready", id: order.id, address: order.address },
      ]);
      // No measurement was submitted and no drawing was re-saved.
      expect(fetch).not.toHaveBeenCalled();
      expect(vi.mocked(saveRoofDrawing)).not.toHaveBeenCalled();
    } finally {
      setMeasurementNotifier(null);
    }
  });

  it("wires the one-finisher claim into the workspace and keeps the shell on the runner only", () => {
    const shell = readFileSync(
      resolve(process.cwd(), "src/components/dashboard/CrmShell.tsx"),
      "utf8",
    );
    expect(shell).toContain("useMeasurementRunner()");
    expect(shell).not.toContain("useAutoFinishExclusions");
    const workspace = readFileSync(
      resolve(process.cwd(), "src/components/dashboard/RoofMeasurements.tsx"),
      "utf8",
    );
    expect(workspace).toContain("useAutoFinishClaim(");
    // The workspace never attaches a report PDF itself any more —
    // the background engine is the only finisher.
    expect(workspace).not.toContain("attachRoofOrderPdf");
  });
});

describe("useAutoFinishReports sweep — generation-2 aerial self-correction", () => {
  // Generation 2 is the report-aerial extent fix: a finished report
  // whose bookkeeping predates it redraws locally (PDF regenerated
  // from the stored drawing, its cover re-fetched through the fixed
  // fetch), and when the stored cover came from the affected
  // exportImage chain the workspace's cached copy of the photo is
  // dropped so the House photo view re-fetches the corrected one.
  function SweepHarness({
    orders,
    drawings,
  }: {
    orders: RoofReportOrderRow[];
    drawings: RoofDrawingRow[];
  }) {
    useAutoFinishReports(orders, drawings, []);
    return null;
  }

  function pipelineDrawingRow(id: string, latitude: number, longitude: number) {
    const geometry = drawingSchema.parse({
      roof_type: "Metal Roof",
      waste: 10,
      condition: "good",
      notes: "",
      verified: false,
      penetrations: [],
      planes: [
        {
          id: "p1",
          name: "p1",
          points: [
            { x: 0, y: 10, z: 0 },
            { x: 20, y: 10, z: 0 },
            { x: 20, y: 10, z: 20 },
            { x: 0, y: 10, z: 20 },
          ],
          edges: ["eave", "rake", "eave", "rake"],
        },
      ],
      geo_reference: {
        addressLatitude: latitude,
        addressLongitude: longitude,
        originLatitude: latitude,
        originLongitude: longitude,
      },
      pipeline: { version: 1, origin: "auto_measurement", drawing_ready: true },
    });
    return { id, geometry, media: [] } as unknown as RoofDrawingRow;
  }

  function finishedOrder(id: string, drawingId: string) {
    return makeOrder({
      id,
      status: "received",
      updated_at: "2026-11-27T12:00:00.000Z",
      drawing_id: drawingId,
      file_path: `roof-report/${id}/${drawingId}-12345678-1234-4234-8234-123456789abc.pdf`,
      refresh_generation: REPORT_PIPELINE_GENERATION - 1,
      refresh_measurement_version: 1,
      refresh_state: "current",
      refresh_attempted_at: null,
    });
  }

  function renderSweep(order: RoofReportOrderRow, drawing: RoofDrawingRow) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SweepHarness orders={[order]} drawings={[drawing]} />
      </QueryClientProvider>,
    );
  }

  it("redraws a generation-stale Miami-Dade report and drops its stretched cached cover", async () => {
    const orderId = "55555555-5555-4555-8555-555555555501";
    const drawingId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
    const order = finishedOrder(orderId, drawingId);
    // 2875 NW 4th St, Miami — Woolpert2025 exportImage chain.
    renderSweep(order, pipelineDrawingRow(drawingId, 25.7764444, -80.2427649));

    await waitFor(() => expect(vi.mocked(attachRoofOrderPdf)).toHaveBeenCalledTimes(1));
    // The redraw records the generation it brought the report
    // current under, so the sweep stops re-planning it.
    await waitFor(() =>
      expect(vi.mocked(recordReportRefresh)).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ refresh_generation: REPORT_PIPELINE_GENERATION }),
        }),
      ),
    );
    // And the workspace's cached cover — fetched before the fix —
    // is removed so the House photo re-fetches the corrected one.
    await waitFor(() =>
      expect(storageRemove).toHaveBeenCalledWith([`roof-report/${orderId}/aerial-cover.jpg`]),
    );
    // A redraw is local: no measurement was submitted, no drawing
    // was re-saved.
    expect(fetch).not.toHaveBeenCalled();
    expect(vi.mocked(saveRoofDrawing)).not.toHaveBeenCalled();
  });

  it("redraws a generation-stale Broward report but keeps its cached cover (tile stitch, unaffected)", async () => {
    const orderId = "55555555-5555-4555-8555-555555555502";
    const drawingId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
    const order = finishedOrder(orderId, drawingId);
    // 3062 SW 189th Ave, Miramar — inside the Broward tile extent.
    renderSweep(order, pipelineDrawingRow(drawingId, 25.9802281, -80.3997821));

    await waitFor(() => expect(vi.mocked(attachRoofOrderPdf)).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(vi.mocked(recordReportRefresh)).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ refresh_generation: REPORT_PIPELINE_GENERATION }),
        }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    for (const call of storageRemove.mock.calls) {
      const paths = (call as unknown as [string[]])[0];
      expect(paths).not.toContain(`roof-report/${orderId}/aerial-cover.jpg`);
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(vi.mocked(saveRoofDrawing)).not.toHaveBeenCalled();
  });
});
