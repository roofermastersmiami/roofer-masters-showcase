import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RoofMeasurements } from "@/components/dashboard/RoofMeasurements";
import type { RoofOrder } from "@/components/dashboard/roof-orders-data";
import type { Database } from "@/integrations/supabase/types";
import type { RoofDrawing } from "@/lib/roof-geometry";

type RoofDrawingRow = Database["public"]["Tables"]["roof_drawings"]["Row"];

// ---------------------------------------------------------------------------
// Fredy's report, 2026-12-04: "when i go to the roof measurements and
// press edit sketch is not opening instead it opens in the same tab
// and i cant do anything since is not a workspace."
//
// The list's Edit sketch action now lands in the report's measurement
// workspace with the sketch editor open on that report's drawing, and
// the editor's Done saves through the workspace's own save path —
// the same saveRoofDrawing revision + PDF-refresh hand-off the list
// button's private save used to run (PR #255 behavior, kept).
// ---------------------------------------------------------------------------

const DRAWING_ID = "33333333-3333-4333-8333-333333333333";
const SAVED_ROW_ID = "44444444-4444-4444-8444-444444444444";
const ADDRESS = "4311 SW 32nd Dr, West Park, FL 33023";

const saveMock = vi.fn(
  async (_input: {
    data: {
      property_id: string;
      title: string;
      geometry: RoofDrawing;
      parent_id: string | null;
      media: unknown[];
      report_order_id?: string;
    };
  }) => ({ id: SAVED_ROW_ID, revision: 4 }),
);
const refreshMock = vi.fn((_reportId: string, _drawingId: string) => {});
const releaseMock = vi.fn();

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
}));

vi.mock("@/lib/drawing-samples.functions", () => ({
  listDrawingSamples: vi.fn(async () => []),
  saveDrawingSample: vi.fn(async () => ({})),
  deleteDrawingSample: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/lib/roof-drawing.functions", () => ({
  saveRoofDrawing: (input: unknown) => saveMock(input as never),
}));

vi.mock("@/lib/report-aerial.functions", () => ({
  loadReportAerial: vi.fn(async () => ({ error: "no imagery in test", stage: "imagery" })),
}));

vi.mock("@/components/dashboard/use-auto-finish", () => ({
  requestReportPdfRefresh: (reportId: string, drawingId: string) =>
    refreshMock(reportId, drawingId),
  useAutoFinishClaim: () => releaseMock,
}));

vi.mock("@/components/dashboard/foundation-data", () => ({
  propertiesQuery: {
    queryKey: ["properties"],
    queryFn: async () => [{ id: "property-1", customer_id: "customer-1", address: ADDRESS }],
  },
  customersQuery: {
    queryKey: ["customers"],
    queryFn: async () => [{ id: "customer-1", name: "West Park Owner", source_lead_id: "lead-1" }],
  },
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
        upload: vi.fn(async () => ({ error: null })),
        remove: vi.fn(async () => ({ data: [], error: null })),
      }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              updated_at: "2026-11-27T12:00:00.000Z",
              file_path: null,
              status: "received",
              drawing_id: DRAWING_ID,
            },
            error: null,
          }),
        }),
      }),
    }),
  },
}));

vi.mock("@/components/dashboard/AutomatedRoofReport", () => ({
  AutomatedRoofReport: () => null,
}));

vi.mock("@/components/dashboard/RoofScene", () => ({
  default: ({ view }: { view: string }) => <div data-testid="roof-scene">scene-{view}</div>,
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const SERVICE_TOTALS = { ridge: 111, hip: 222, valley: 333, eave: 444, rake: 55, pitch_change: 0 };

const drawing: RoofDrawing = {
  planes: [
    {
      id: "front-slope",
      name: "Front slope",
      points: [
        { x: 0, y: 10, z: 0 },
        { x: 40, y: 10, z: 0 },
        { x: 40, y: 16, z: 15 },
        { x: 0, y: 16, z: 15 },
      ],
      edges: ["eave", "rake", "ridge", "rake"],
    },
    {
      id: "back-slope",
      name: "Back slope",
      points: [
        { x: 0, y: 16, z: 15 },
        { x: 40, y: 16, z: 15 },
        { x: 40, y: 10, z: 30 },
        { x: 0, y: 10, z: 30 },
      ],
      edges: ["ridge", "rake", "eave", "rake"],
    },
  ],
  penetrations: [],
  waste: 10,
  roof_type: "Shingle Roof",
  notes: "",
  condition: "",
  verified: true,
  service_edge_lengths_lf: SERVICE_TOTALS,
};

const report = {
  id: "11111111-1111-4111-8111-111111111111",
  property_id: "property-1",
  title: "Roof measurement — 4311 SW 32nd Dr",
  address: ADDRESS,
  notes: "",
  status: "received",
  created_at: "2026-11-27T12:00:00.000Z",
  customer_phone: "",
  customer_email: "",
  file_path: "roof-report/11111111-1111-4111-8111-111111111111/report.pdf",
  drawing_id: DRAWING_ID,
} as unknown as RoofOrder;

const drawingRow = {
  id: DRAWING_ID,
  property_id: "property-1",
  revision: 3,
  geometry: drawing,
  media: [],
} as unknown as RoofDrawingRow;

afterEach(() => {
  cleanup();
  saveMock.mockClear();
  refreshMock.mockClear();
  releaseMock.mockClear();
});

function renderWorkspace(extra: { startInSketchEditor?: boolean; onHandled?: () => void } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RoofMeasurements
        report={report}
        initialDrawing={drawingRow}
        {...(extra.startInSketchEditor ? { startInSketchEditor: true } : {})}
        {...(extra.onHandled ? { onSketchEditorRequestHandled: extra.onHandled } : {})}
      />
    </QueryClientProvider>,
  );
}

function editorHitLines(container: HTMLElement) {
  return [...container.querySelectorAll("line")].filter(
    (line) => line.getAttribute("stroke") === "transparent",
  );
}

describe("Edit sketch inside the measurement workspace", () => {
  it("opens the workspace with the sketch editor already open on the report's drawing", () => {
    const onHandled = vi.fn();
    const { container } = renderWorkspace({ startInSketchEditor: true, onHandled });
    // The workspace itself is on screen (its measurements table)…
    expect(screen.getByText("Roof plane measurements")).toBeTruthy();
    // …and the sketch editor is open over it, loaded with THIS
    // report's drawing: both planes, all eight edges pickable.
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
    expect(editorHitLines(container).length).toBe(8);
    // The one-shot request is handed back so plain workspace visits
    // do not reopen the editor.
    expect(onHandled).toHaveBeenCalledTimes(1);
  });

  it("does not open the editor on a plain workspace visit; the workspace's own Edit sketch button opens it", () => {
    renderWorkspace();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /edit sketch/i }));
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    // Save with no edits closes without saving a revision.
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("Back closes the editor back into the workspace without saving", () => {
    renderWorkspace({ startInSketchEditor: true });
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(saveMock).not.toHaveBeenCalled();
    // Still in the workspace, not bounced back to a list.
    expect(screen.getByText("Roof plane measurements")).toBeTruthy();
  });

  it("Save saves the edit as a new unreviewed revision through the workspace save path and hands the PDF to the finisher", async () => {
    const { container } = renderWorkspace({ startInSketchEditor: true });
    fireEvent.click(screen.getByRole("button", { name: "Edges" }));
    const hitLines = editorHitLines(container);
    expect(hitLines.length).toBe(8);
    fireEvent.pointerDown(hitLines[0]!);
    fireEvent.click(screen.getByRole("button", { name: "Valley" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(1));
    const input = saveMock.mock.calls[0]![0] as {
      data: {
        property_id: string;
        title: string;
        geometry: RoofDrawing;
        parent_id: string | null;
        report_order_id?: string;
      };
    };
    expect(input.data.property_id).toBe(report.property_id);
    expect(input.data.title).toBe(report.title);
    expect(input.data.report_order_id).toBe(report.id);
    // New revision hangs off the drawing the workspace opened.
    expect(input.data.parent_id).toBe(DRAWING_ID);
    // Measurement edits clear review state, and the hand edit
    // retires the detection service's edge totals.
    expect(input.data.geometry.verified).toBe(false);
    expect(input.data.geometry.service_edge_lengths_lf).toBeUndefined();
    expect(input.data.geometry.planes[0]?.edges[0]).toBe("valley");
    // The report already carries a PDF: the save registers the
    // refresh intent and releases the workspace's finisher claim so
    // the one engine regenerates the PDF from the edited drawing.
    expect(refreshMock).toHaveBeenCalledWith(report.id, SAVED_ROW_ID);
    expect(releaseMock).toHaveBeenCalled();
    // Editor closed; Fredy is back in the workspace.
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
    expect(screen.getByText("Roof plane measurements")).toBeTruthy();
  });

  // Fredy, 2026-12-08: "When I click Draw Sample, it doesn't take
  // me to another tab. It stays in the same one, so it's not
  // working." The editor's Draw sample button now leaves the editor
  // for the dedicated Draw sample screen, and that screen's Back
  // returns to the workspace — no sketch save on either leg.
  it("Draw sample navigates out of the editor into the dedicated Draw sample screen; Back returns to the workspace", () => {
    renderWorkspace({ startInSketchEditor: true });
    const editor = screen.getByRole("dialog", { name: "Edit roof sketch" });
    fireEvent.click(within(editor).getByRole("button", { name: "Draw sample" }));

    // The editor screen is gone; the Draw sample screen is up.
    expect(screen.queryByRole("dialog", { name: "Edit roof sketch" })).toBeNull();
    const studio = screen.getByRole("dialog", { name: "Draw sample" });
    // The editor's toolbar is gone with the editor (the studio's
    // own header Save is a different button, for the sample).
    expect(screen.queryByRole("button", { name: "Edges" })).toBeNull();
    expect(
      within(studio).getByText("Pick a line type, then draw on the roof. Save when done."),
    ).toBeTruthy();
    // Its drawing controls are right there, labelled.
    expect(within(studio).getByRole("button", { name: "Auto trace" })).toBeTruthy();
    expect(within(studio).getByRole("button", { name: "Save sample" })).toBeTruthy();

    fireEvent.click(within(studio).getByRole("button", { name: "Back" }));
    expect(screen.queryByRole("dialog", { name: "Draw sample" })).toBeNull();
    expect(screen.getByText("Roof plane measurements")).toBeTruthy();
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("the workspace header's Draw sample button opens the same dedicated screen directly", () => {
    renderWorkspace();
    fireEvent.click(screen.getByRole("button", { name: "Draw sample" }));
    expect(screen.getByRole("dialog", { name: "Draw sample" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Edit roof sketch" })).toBeNull();
  });
});
