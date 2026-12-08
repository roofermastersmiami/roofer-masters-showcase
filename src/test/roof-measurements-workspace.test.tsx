import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoofMeasurements } from "@/components/dashboard/RoofMeasurements";
import { useAutoFinishReports } from "@/components/dashboard/use-auto-finish";
import {
  getMeasurementActivitySnapshot,
  resetMeasurementActivityForTests,
  setMeasurementNotifier,
  type MeasurementNotice,
} from "@/lib/measurement-activity";
import type { RoofOrder } from "@/components/dashboard/roof-orders-data";

// Guards for the simplified workspace (PR following #232/#236):
//  - the old system's manual "Download PDF" header button is gone;
//  - the property address is rendered exactly once (address-created
//    reports are titled by their address, and the header subtitle
//    used to print it a second time — the tab header printed it
//    twice more on top of that);
//  - the hands-off chain still runs end to end: an applied automatic
//    measurement saves, generates + attaches the report PDF, and
//    builds the automatic material list with its Takeoff PDF export.
//  - while no measurement exists the workspace shows 0 / "—", never
//    the starter preset's numbers (1,341.6 sq ft, 6.00:12 pitch);
//    a failed measurement shows its reason with a retry instead.

const ADDRESS = "4311 SW 32nd Dr, West Park, FL 33023";

const saveDrawingMock = vi.fn(async (_input?: unknown) => ({ id: "drawing-2", revision: 2 }));
const attachPdfMock = vi.fn(async (_input?: unknown) => ({ id: "report-1" }));
const storageUploadMock = vi.fn(async (..._args: unknown[]) => ({ error: null }));

// A tiny fake of the report-order row + its drawings, shared by the
// workspace, the background engine and the order-row reads in the
// convergence test below. It mirrors the real write semantics:
// saving a drawing bumps updated_at and links the drawing; the
// attach guard rejects a stale updated_at exactly like
// attachRoofOrderPdf does.
type FakeOrderRow = {
  updated_at: string;
  file_path: string | null;
  status: string;
  drawing_id: string | null;
};
const fakeStore = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    order: null as FakeOrderRow | null,
    drawings: [] as Array<{ id: string; geometry: unknown; media: unknown[] }>,
    version: 0,
    listeners,
    emit() {
      for (const listener of listeners) listener();
    },
    nextVersion() {
      this.version += 1;
      return `2026-11-27T19:00:${String(this.version).padStart(2, "0")}.000Z`;
    },
  };
});

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
}));

vi.mock("@/lib/report-aerial.functions", () => ({
  loadReportAerial: vi.fn(async () => ({ error: "no imagery in test", stage: "imagery" })),
}));

vi.mock("@/lib/drawing-samples.functions", () => ({
  listDrawingSamples: vi.fn(async () => []),
  saveDrawingSample: vi.fn(async () => ({})),
  deleteDrawingSample: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/lib/roof-drawing.functions", () => ({
  saveRoofDrawing: (input: unknown) => saveDrawingMock(input),
}));

vi.mock("@/lib/roof-orders.functions", () => ({
  attachRoofOrderPdf: (input: unknown) => attachPdfMock(input),
  recordReportRefresh: vi.fn(async () => ({ id: "order-1" })),
  claimReportRefresh: vi.fn(async () => ({ claimed: true })),
  claimReportFinish: vi.fn(async () => ({ claimed: true })),
}));

vi.mock("@/lib/roof-drawing-pdf", () => ({
  roofDrawingPdf: vi.fn(async () => new Uint8Array([37, 80, 68, 70])),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: {
      from: () => ({
        createSignedUrl: vi.fn(async () => ({
          data: { signedUrl: "https://signed.example/aerial.jpg" },
          error: null,
        })),
        download: vi.fn(async () => ({ data: null, error: new Error("not stored in test") })),
        upload: storageUploadMock,
        remove: vi.fn(async () => ({ data: [], error: null })),
      }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: fakeStore.order
              ? { ...fakeStore.order }
              : {
                  updated_at: "2026-11-27T12:00:00.000Z",
                  file_path: null,
                  status: "requested",
                  drawing_id: null,
                },
            error: null,
          }),
        }),
      }),
    }),
  },
}));

vi.mock("@/components/dashboard/foundation-data", () => ({
  propertiesQuery: {
    queryKey: ["properties"],
    queryFn: async () => [
      {
        id: "property-1",
        customer_id: "customer-1",
        address: "4311 SW 32nd Dr, West Park, FL 33023",
      },
    ],
  },
  customersQuery: {
    queryKey: ["customers"],
    queryFn: async () => [{ id: "customer-1", name: "West Park Owner", source_lead_id: "lead-1" }],
  },
}));

// Stands in for the automatic measurement: one click applies a
// measured gable drawing, exactly like a finished LiDAR run does.
// A second button applies facets that fail validation (two planes
// on the same footprint), like the 2026-11-30 2875 run whose facets
// failed with "A roof edge cannot be shared by more than two
// planes" — the workspace must show the failure, not the preset.
vi.mock("@/components/dashboard/AutomatedRoofReport", async () => {
  const { createElement, Fragment } = await import("react");
  const plane = (id: string, name: string, points: { x: number; y: number; z: number }[]) => ({
    id,
    name,
    points,
    edges: ["eave", "rake", "ridge", "rake"],
  });
  const quad = [
    { x: 0, y: 0, z: 15 },
    { x: 40, y: 0, z: 15 },
    { x: 40, y: 7.5, z: 0 },
    { x: 0, y: 7.5, z: 0 },
  ];
  const detectedDrawing = {
    planes: [
      plane("front", "Front slope", quad),
      plane("back", "Back slope", [
        { x: 40, y: 0, z: -15 },
        { x: 0, y: 0, z: -15 },
        { x: 0, y: 7.5, z: 0 },
        { x: 40, y: 7.5, z: 0 },
      ]),
    ],
    penetrations: [],
    waste: 10,
    roof_type: "Shingle Roof",
    notes: "",
    condition: "",
    verified: false,
  };
  const brokenDrawing = {
    ...detectedDrawing,
    planes: [plane("front", "Front slope", quad), plane("back", "Back slope", quad)],
  };
  return {
    AutomatedRoofReport: ({ onApply }: { onApply: (drawing: typeof detectedDrawing) => boolean }) =>
      createElement(Fragment, null, [
        createElement(
          "button",
          { key: "apply", onClick: () => onApply(detectedDrawing) },
          "Apply automatic measurement",
        ),
        createElement(
          "button",
          { key: "broken", onClick: () => onApply(brokenDrawing) },
          "Apply broken measurement",
        ),
      ]),
  };
});

vi.mock("@/components/dashboard/RoofScene", () => ({
  default: ({ view }: { view: string }) => <div data-testid="roof-scene">scene-{view}</div>,
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

// An address-created report: its title IS the property address.
const report = {
  id: "report-1",
  title: ADDRESS,
  property_id: "property-1",
  address: ADDRESS,
  notes: "",
  status: "requested",
  created_at: "2026-11-27T12:00:00.000Z",
  customer_phone: "",
  customer_email: "",
  file_path: null,
} as unknown as RoofOrder;

function renderWorkspace(reportOverride?: RoofOrder) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RoofMeasurements report={reportOverride ?? report} initialDrawing={null} />
    </QueryClientProvider>,
  );
}

function countOccurrences(container: HTMLElement, text: string) {
  return (container.textContent ?? "").split(text).length - 1;
}

function addressOccurrences(container: HTMLElement) {
  return (container.textContent ?? "").split(ADDRESS).length - 1;
}

const confirmSpy = vi.fn(() => true);

beforeEach(() => {
  saveDrawingMock.mockClear();
  attachPdfMock.mockClear();
  storageUploadMock.mockClear();
  confirmSpy.mockClear();
  // Replacing the starter preset needs no confirmation: the preset
  // is a blank canvas, not existing work. The spy pins that the
  // hands-off apply never asks.
  vi.stubGlobal("confirm", confirmSpy);
  URL.createObjectURL = vi.fn(() => "blob:test");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RoofMeasurements workspace header", () => {
  it("renders no Download PDF action and shows the address exactly once", async () => {
    const { container } = renderWorkspace();
    // The views still render.
    expect(
      screen
        .getAllByRole("button", { name: /^(House photo|3D House|2D Plan)$/ })
        .map((button) => button.textContent),
    ).toEqual(["House photo", "3D House", "2D Plan"]);
    // The old system's manual download is gone.
    expect(screen.queryByRole("button", { name: /Download PDF/i })).toBeNull();
    // The title is the address; the subtitle must not repeat it.
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(ADDRESS);
    await waitFor(() => expect(addressOccurrences(container)).toBe(1));
  });

  it("shows 0 while the measurement is pending, never the preset's numbers", async () => {
    const { container } = renderWorkspace();
    await waitFor(() => expect(screen.getByText("0.0 sq ft")).toBeTruthy());
    // No prose banner while pending: the 0s are the state, and the
    // "Not yet measured" explainer is gone too.
    expect(screen.queryByText("Waiting for the automatic measurement")).toBeNull();
    expect(screen.queryByText("Not yet measured")).toBeNull();
    // The starter preset is a 40×30 gable at 6:12 — its numbers must
    // never read as a measurement while the run is still pending.
    expect(container.textContent).not.toContain("1341.6");
    expect(container.textContent).not.toContain("670.8");
    expect(container.textContent).not.toContain("6.00:12");
    expect(screen.getByText("0.0 sq ft")).toBeTruthy();
    expect(screen.getByText("0.00")).toBeTruthy();
    expect(screen.getByText("0.0 / 0.0 / 0.0 ft")).toBeTruthy();
    expect(screen.getByText("0.0 / 0.0 ft")).toBeTruthy();
    // No plane table and no waste-derived order squares either.
    expect(screen.queryByText("Roof plane measurements")).toBeNull();
    expect(container.textContent).not.toContain("order squares");
  });

  it("shows a failed measurement with its reason and a retry, never the preset's numbers", async () => {
    const { container } = renderWorkspace();
    fireEvent.click(screen.getByRole("button", { name: "Apply broken measurement" }));
    // The failure is a persistent state with its reason — not a
    // toast over the preset's numbers.
    expect(await screen.findByText("Measurement failed")).toBeTruthy();
    expect(screen.getByText(/overlaps .* in plan/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry measurement" })).toBeTruthy();
    expect(container.textContent).not.toContain("1341.6");
    expect(container.textContent).not.toContain("670.8");
    expect(container.textContent).not.toContain("6.00:12");
    expect(screen.getByText("0.0 sq ft")).toBeTruthy();
    expect(screen.queryByText("Roof plane measurements")).toBeNull();
    // Retry clears the failure back to the pending state — 0s, no
    // banner, no failure message.
    fireEvent.click(screen.getByRole("button", { name: "Retry measurement" }));
    await waitFor(() => expect(screen.getByText("0.0 sq ft")).toBeTruthy());
    expect(screen.queryByText("Measurement failed")).toBeNull();
    expect(screen.queryByText("Waiting for the automatic measurement")).toBeNull();
  });

  it("dedupes the address when title and address differ only by format", async () => {
    // Fredy's 2875 report: the title is the geocoder's matched
    // address, the address the CRM-entered one — same property,
    // different case and a comma before the ZIP. The heading shows
    // the address once, in its short form; the raw title never prints.
    const divergent = {
      ...report,
      title: "2875 NW 4TH ST, MIAMI, FL, 33125",
      address: "2875 NW 4th St, Miami, FL 33125",
    } as unknown as RoofOrder;
    const { container } = renderWorkspace(divergent);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "2875 NW 4th St, Miami, FL 33125",
    );
    await waitFor(() =>
      expect(countOccurrences(container, "2875 NW 4th St, Miami, FL 33125")).toBe(1),
    );
    expect(countOccurrences(container, "2875 NW 4TH ST, MIAMI, FL, 33125")).toBe(0);
  });

  it("dedupes the address when the title is the Nominatim full-word form", async () => {
    // The geocoder can title a report "Southwest 16th Street" with
    // the county inserted, while the CRM address reads "SW 16th St".
    // Same house — the heading shows the short form exactly once;
    // the long form with "Miami-Dade County" never prints.
    const nominatim = {
      ...report,
      title: "608, Southwest 16th Street, Coral Gables, Miami-Dade County, Florida, 33134",
      address: "608 SW 16th St, Coral Gables, FL 33134",
    } as unknown as RoofOrder;
    const { container } = renderWorkspace(nominatim);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      "608 SW 16th St, Coral Gables, FL 33134",
    );
    await waitFor(() =>
      expect(countOccurrences(container, "608 SW 16th St, Coral Gables, FL 33134")).toBe(1),
    );
    expect(
      countOccurrences(
        container,
        "608, Southwest 16th Street, Coral Gables, Miami-Dade County, Florida, 33134",
      ),
    ).toBe(0);
  });

  it("applies the automatic measurement over the untouched preset without asking for confirmation", async () => {
    // Miramar: a fresh report has no saved drawing and no user edits,
    // so there is nothing to protect — the replacement warning must
    // not appear at all, and a failed measurement must never leave
    // the user answering it in a loop.
    renderWorkspace();
    fireEvent.click(screen.getByRole("button", { name: "Apply automatic measurement" }));
    expect(await screen.findByText("Material list — generated automatically")).toBeTruthy();
    await waitFor(() => expect(saveDrawingMock).toHaveBeenCalledTimes(1));
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("still finishes hands-off: saves the drawing, hands the PDF step to the engine, and builds the material list", async () => {
    const { container } = renderWorkspace();
    fireEvent.click(screen.getByRole("button", { name: "Apply automatic measurement" }));
    // The automatic chain runs without any further click.
    expect(await screen.findByText("Material list — generated automatically")).toBeTruthy();
    await waitFor(() => expect(saveDrawingMock).toHaveBeenCalledTimes(1));
    // Applying over the starter preset asks nobody: the preset is
    // a blank canvas, not existing work.
    expect(confirmSpy).not.toHaveBeenCalled();
    // One finisher: the workspace itself never attaches a report
    // PDF — that step belongs to the background engine (mounted
    // alongside in the convergence describe below, where the single
    // attach is pinned).
    expect(attachPdfMock).not.toHaveBeenCalled();
    // The material list's own Takeoff PDF export survives.
    await waitFor(() => expect(screen.getByRole("button", { name: /Takeoff PDF/i })).toBeTruthy());
    // And still: no workspace Download PDF, address shown once.
    expect(screen.queryByRole("button", { name: /Download PDF/i })).toBeNull();
    expect(addressOccurrences(container)).toBe(1);
  });
});

describe("workspace + background engine convergence (Fredy's 2026-11-27 ~6:18 PM sequence)", () => {
  // Fredy watched the workspace's automatic measurement finish; at
  // the finish moment the card recorded the engine's double-stale
  // terminal error and the finisher kept cycling. The two chains —
  // the workspace's own save+attach and the background engine's —
  // wrote the same report row and staled each other. This harness
  // mounts BOTH in one tree over a fake order store with the real
  // write semantics, and pins the one-finisher architecture: the
  // workspace measures and saves its drawing, the engine alone
  // generates + attaches the PDF, exactly once, with no duplicate
  // measurement submission and no error outcome.
  const fetchMock = vi.fn(async (input: unknown, init?: { method?: string }) => {
    const url = String(input);
    if (url.includes("/v1/roof/analyze/jobs") && init?.method === "POST") {
      return {
        ok: true,
        status: 202,
        json: async () => ({ job_id: "job-1", status: "queued" }),
      } as Response;
    }
    // A job that never completes: any chain that submits a duplicate
    // measurement just sits there — the assertions count submissions.
    return {
      ok: true,
      status: 200,
      json: async () => ({
        job_id: "job-1",
        status: "running",
        stage: "fitting_planes",
        detail: "Fitting roof planes",
        download_fraction: null,
      }),
    } as Response;
  });

  function EngineHarness() {
    const [, setTick] = useState(0);
    useEffect(() => {
      const listener = () => setTick((tick) => tick + 1);
      fakeStore.listeners.add(listener);
      return () => {
        fakeStore.listeners.delete(listener);
      };
    }, []);
    const order = {
      ...report,
      provider: "manual",
      customer_id: "customer-1",
      updated_at: fakeStore.order?.updated_at ?? "2026-11-27T19:00:00.000Z",
      file_path: fakeStore.order?.file_path ?? null,
      status: fakeStore.order?.status ?? "requested",
      drawing_id: fakeStore.order?.drawing_id ?? null,
    } as unknown as RoofOrder;
    useAutoFinishReports([order], fakeStore.drawings as never, []);
    return null;
  }

  beforeEach(() => {
    fakeStore.order = {
      updated_at: "2026-11-27T19:00:00.000Z",
      file_path: null,
      status: "requested",
      drawing_id: null,
    };
    fakeStore.drawings = [];
    fakeStore.version = 0;
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
    // The fake store's write semantics, shared by both chains.
    saveDrawingMock.mockImplementation(async (input?: unknown) => {
      const geometry = (input as { data: { geometry: unknown } }).data.geometry;
      fakeStore.order = {
        ...fakeStore.order!,
        drawing_id: "drawing-2",
        updated_at: fakeStore.nextVersion(),
      };
      fakeStore.drawings = [{ id: "drawing-2", geometry, media: [] }];
      fakeStore.emit();
      return { id: "drawing-2", revision: 2 };
    });
    attachPdfMock.mockImplementation(async (input?: unknown) => {
      const data = (input as { data: { id: string; path: string; updated_at: string } }).data;
      if (!fakeStore.order || data.updated_at !== fakeStore.order.updated_at) {
        throw new Error("Reload the report request before attaching this PDF");
      }
      fakeStore.order = {
        ...fakeStore.order,
        file_path: data.path,
        status: "received",
        updated_at: fakeStore.nextVersion(),
      };
      fakeStore.emit();
      return { id: "report-1" };
    });
  });

  afterEach(() => {
    saveDrawingMock.mockReset();
    saveDrawingMock.mockImplementation(async () => ({ id: "drawing-2", revision: 2 }));
    attachPdfMock.mockReset();
    attachPdfMock.mockImplementation(async () => ({ id: "report-1" }));
    fakeStore.order = null;
    fakeStore.drawings = [];
    setMeasurementNotifier(null);
  });

  it("converges: the workspace saves once, the engine attaches exactly one PDF, nothing re-measures, no error is recorded", async () => {
    resetMeasurementActivityForTests();
    const notices: MeasurementNotice[] = [];
    setMeasurementNotifier((notice) => notices.push(notice));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // The workspace mounts first — mirroring the real order-form
    // flow, where creating a report opens its workspace (claiming
    // it) before the background engine ever sees the new order.
    render(
      <QueryClientProvider client={client}>
        <RoofMeasurements report={report} initialDrawing={null} />
        <EngineHarness />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Apply automatic measurement" }));

    // The finish lands on the fake order exactly once.
    await waitFor(() => expect(fakeStore.order?.file_path).toMatch(/^roof-report\/report-1\//), {
      timeout: 10000,
    });
    expect(fakeStore.order?.status).toBe("received");
    // One drawing save (the workspace's), one attach (the engine's),
    // and no measurement job was ever submitted to the service.
    expect(saveDrawingMock).toHaveBeenCalledTimes(1);
    expect(attachPdfMock).toHaveBeenCalledTimes(1);
    const jobPosts = fetchMock.mock.calls.filter(
      ([input, init]) =>
        String(input).includes("/v1/roof/analyze/jobs") &&
        (init as { method?: string } | undefined)?.method === "POST",
    );
    expect(jobPosts).toHaveLength(0);
    // Exactly one ready notification, and no failure was recorded.
    expect(notices.filter((notice) => notice.id === "report-1")).toEqual([
      { kind: "ready", id: "report-1", address: ADDRESS },
    ]);
    expect(getMeasurementActivitySnapshot().find((entry) => entry.id === "report-1")?.status).toBe(
      "ready",
    );
  }, 20000);
});
