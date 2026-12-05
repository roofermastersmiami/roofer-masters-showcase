import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RoofReports } from "@/components/dashboard/RoofReports";

const DRAWING_ID = "2436f615-adbe-4043-b866-9ebb7d84a886";
const CURRENT_ORDER_ID = "cb73ab94-3a43-46e9-8065-1b0dccd230d9";
const STALE_ORDER_ID = "19fa6f6a-4d53-40bb-8f6a-14f1e0c46c86";

const { openPdfStudio, storageDownload, orders, customers, drawings } = vi.hoisted(() => {
  const drawingId = "2436f615-adbe-4043-b866-9ebb7d84a886";
  const currentOrderId = "cb73ab94-3a43-46e9-8065-1b0dccd230d9";
  const staleOrderId = "19fa6f6a-4d53-40bb-8f6a-14f1e0c46c86";
  return {
    openPdfStudio: vi.fn(),
    storageDownload: vi.fn(async () => ({
      // Plain object, not a Blob: jsdom's Blob has no arrayBuffer.
      data: { arrayBuffer: async () => new TextEncoder().encode("%PDF-1.4 fake report").buffer },
      error: null,
    })),
    customers: [{ id: "cust-1", name: "West Park Owner" }],
    drawings: [
      {
        id: drawingId,
        geometry: {},
        media: [],
        // The current report's PDF was built from this drawing on
        // Dec 4 — after both the order's creation (Nov 28) and its
        // last generic update (Nov 30).
        created_at: "2026-12-04T15:00:00.000Z",
      },
    ],
    orders: [
      {
        id: currentOrderId,
        customer_id: "cust-1",
        property_id: "33333333-3333-4333-8333-333333333333",
        address: "4311 SW 32nd Dr, West Park, FL 33023",
        title: "4311 SW 32nd Dr, West Park, FL, 33023",
        provider: "manual",
        status: "received",
        provider_reference: "",
        file_path: `roof-report/${currentOrderId}/${drawingId}-5d93bc68-25df-4dfd-a5ee-bfc546701982.pdf`,
        measurements: null,
        notes: "",
        customer_phone: "",
        customer_email: "",
        drawing_id: drawingId,
        reviewed_at: null,
        created_at: "2026-11-28T00:42:45.885668+00",
        updated_at: "2026-11-30T17:35:33.486799+00",
      },
      {
        id: staleOrderId,
        customer_id: "cust-1",
        property_id: "44444444-4444-4444-8444-444444444444",
        address: "18100 SW 139th Ct, Miami, FL 33177",
        title: "18100 SW 139th Ct, Miami, FL, 33177",
        provider: "manual",
        status: "received",
        provider_reference: "",
        // Legacy unversioned PDF: built before PDFs were versioned
        // to their drawing, so the row must call it outdated.
        file_path: `roof-report/${staleOrderId}/08596162-e56c-43f1-beb9-d0f93d341e39.pdf`,
        measurements: null,
        notes: "",
        customer_phone: "",
        customer_email: "",
        drawing_id: drawingId,
        reviewed_at: null,
        created_at: "2026-11-27T23:52:35.988336+00",
        updated_at: "2026-11-29T07:26:58.379809+00",
      },
    ],
  };
});

// The engine is covered by auto-finish.test.tsx; the row test pins
// the rendered actions, so the finisher stays out of it.
vi.mock("@/components/dashboard/use-auto-finish", () => ({
  useAutoFinishReports: () => new Map(),
}));
vi.mock("@/components/dashboard/CrmContext", () => ({
  useCrm: () => ({ openPdfStudio }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: { from: () => ({ download: storageDownload }) },
    from: (table: string) => ({
      select: () => ({
        order: async () => ({
          data:
            table === "crm_customers" ? customers : table === "roof_drawings" ? drawings : orders,
          error: null,
        }),
      }),
    }),
  },
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
}));
vi.mock("@/lib/roof-orders.functions", () => ({
  deleteRoofOrder: vi.fn(async () => ({
    id: "report-1",
    drawingsDeleted: 0,
    fileCleanupPending: false,
    drawingsCleanupPending: false,
  })),
}));

afterEach(() => {
  cleanup();
  openPdfStudio.mockClear();
  storageDownload.mockClear();
});

function renderReports() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RoofReports onOpenMeasurement={() => {}} />
    </QueryClientProvider>,
  );
}

describe("RoofReports row actions", () => {
  // Rendering the full reports list pulls in the CRM shell's
  // controls; give the first render room on a loaded runner.
  const timeout = 15_000;

  it(
    "offers exactly View PDF, Open measurements and Delete on a finished report",
    async () => {
      renderReports();
      await screen.findByText("4311 SW 32nd Dr, West Park, FL 33023");

      // One of each per report card (two cards render here).
      expect(screen.getAllByRole("button", { name: "View PDF" })).toHaveLength(2);
      expect(screen.getAllByRole("button", { name: /Open measurements/ })).toHaveLength(2);
      expect(screen.getAllByRole("button", { name: "Delete" })).toHaveLength(2);
      // The removed row actions are gone entirely.
      expect(screen.queryByRole("button", { name: /Fill & Sign/i })).toBeNull();
      expect(screen.queryByRole("button", { name: /Download/i })).toBeNull();
      expect(screen.queryByRole("button", { name: /Edit sketch/i })).toBeNull();
    },
    timeout,
  );

  it(
    "opens View PDF in PDF Studio with the report's bytes",
    async () => {
      renderReports();
      await screen.findByText("4311 SW 32nd Dr, West Park, FL 33023");

      fireEvent.click(screen.getAllByRole("button", { name: "View PDF" })[0]!);
      await waitFor(() => expect(storageDownload).toHaveBeenCalledTimes(1));
      expect(storageDownload).toHaveBeenCalledWith(
        `roof-report/${CURRENT_ORDER_ID}/${DRAWING_ID}-5d93bc68-25df-4dfd-a5ee-bfc546701982.pdf`,
      );
      await waitFor(() => expect(openPdfStudio).toHaveBeenCalledTimes(1));
      const doc = openPdfStudio.mock.calls[0]![0] as { name: string; bytes: Uint8Array };
      expect(doc.name).toBe("4311 SW 32nd Dr, West Park, FL, 33023.pdf");
      expect(doc.bytes).toBeInstanceOf(Uint8Array);
      expect(doc.bytes.length).toBeGreaterThan(0);
    },
    timeout,
  );

  it(
    "labels a PDF built from an older drawing as outdated, and a current one as generated",
    async () => {
      renderReports();
      await screen.findByText("4311 SW 32nd Dr, West Park, FL 33023");
      await screen.findByText("18100 SW 139th Ct, Miami, FL 33177");

      expect(screen.getByText(/PDF outdated — regenerating from the latest drawing/)).toBeTruthy();
      expect(
        screen.getByText(/PDF generated from the saved roof measurement drawing/),
      ).toBeTruthy();
    },
    timeout,
  );

  it(
    "dates a generated PDF by the day it was generated, not the day the report was requested",
    async () => {
      renderReports();
      await screen.findByText("4311 SW 32nd Dr, West Park, FL 33023");

      // 2875 NW 4th St, 2026-12-04: the refresh landed a new
      // drawing + PDF, but the card kept showing the order's
      // November creation date, so the update looked like it never
      // happened. The date beside "PDF generated…" is the creation
      // date of the drawing the on-file PDF was built from.
      const pdfDate = new Date("2026-12-04T15:00:00.000Z").toLocaleDateString();
      const requestedDate = new Date("2026-11-28T00:42:45.885668+00").toLocaleDateString();
      expect(pdfDate).not.toBe(requestedDate);
      expect(
        screen.getByText(
          new RegExp(`PDF generated from the saved roof measurement drawing · ${pdfDate}`),
        ),
      ).toBeTruthy();
      expect(
        screen.queryByText(
          new RegExp(`PDF generated from the saved roof measurement drawing · ${requestedDate}`),
        ),
      ).toBeNull();
    },
    timeout,
  );
});
