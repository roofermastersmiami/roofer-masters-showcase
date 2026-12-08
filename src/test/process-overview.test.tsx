import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProcessOverview } from "@/components/dashboard/ProcessOverview";
import { CrmContext, type CrmState } from "@/components/dashboard/CrmContext";
import { uiText } from "@/lib/ui-language";

const rowsByTable: Record<string, unknown[]> = {
  roof_report_orders: [
    { id: "o1", address: "10 Pine St", status: "requested", created_at: "2026-12-03T10:00:00Z" },
  ],
  roof_estimates: [
    {
      id: "e1",
      title: "Metal roof — Ana",
      total_cents: 2500000,
      created_at: "2026-12-03T10:00:00Z",
    },
  ],
  proposals: [
    {
      id: "p1",
      title: "Ana — metal",
      amount: 25000,
      is_template: false,
      updated_at: "2026-12-03T10:00:00Z",
    },
  ],
  proposal_shares: [],
  roof_jobs: [
    {
      id: "j1",
      title: "Ana roof job",
      status: "in_progress",
      created_at: "2026-12-03T10:00:00Z",
      inspection_at: null,
      start_date: null,
    },
  ],
  roof_permit_applications: [
    {
      id: "pm1",
      permit_type: "Roofing",
      jurisdiction_name: "Miami-Dade",
      application_status: "submitted",
      created_at: "2026-12-03T10:00:00Z",
      updated_at: "2026-12-03T10:00:00Z",
    },
  ],
  crm_invoices: [
    {
      id: "i1",
      number: 101,
      customer_name: "Ana",
      status: "issued",
      total_cents: 100000,
      paid_cents: 0,
      created_at: "2026-12-03T10:00:00Z",
    },
  ],
  crm_tasks: [
    { id: "t1", title: "Follow up with Ana", due_at: "2999-01-05T10:00:00Z", completed_at: null },
  ],
};

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: vi.fn((table: string) => {
      const result = { data: rowsByTable[table] ?? [], error: null };
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        order: () => Promise.resolve(result),
        then: (resolve: (value: typeof result) => unknown) => resolve(result),
      };
      return builder;
    }),
  },
}));

const go = vi.fn();

function renderOverview() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const crm: CrmState = {
    language: "en",
    t: (key) => uiText("en", key),
    leads: [
      {
        id: "l1",
        name: "Ana Newlead",
        address: "10 Pine St",
        created_at: "2026-12-03T10:00:00Z",
        status: "new",
        pipeline_stage: "new",
      } as CrmState["leads"][number],
    ],
    onOpen: vi.fn(),
    openProposals: vi.fn(),
    proposalLeadId: null,
    clearProposalLead: vi.fn(),
    go,
    roofReportRequest: null,
    clearRoofReportRequest: vi.fn(),
    selectedRoofReportId: null,
    openRoofMeasurements: vi.fn(),
    pdfStudioRequest: null,
    openPdfStudio: vi.fn(),
    clearPdfStudioRequest: vi.fn(),
  };
  return render(
    <QueryClientProvider client={client}>
      <CrmContext.Provider value={crm}>
        <ProcessOverview />
      </CrmContext.Provider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  go.mockClear();
});

describe("ProcessOverview", () => {
  it("renders the nine stages top to bottom with honest automation badges", async () => {
    const { container } = renderOverview();
    await screen.findByText("10 Pine St");
    const headings = [...container.querySelectorAll("h3")].map((h) => h.textContent);
    expect(headings).toEqual([
      "Lead arrives",
      "Roof measurement",
      "Estimate",
      "Proposal",
      "Job",
      "Permitting",
      "Production",
      "Invoice & payment",
      "Follow-up",
    ]);
    expect(screen.getAllByText("Automated")).toHaveLength(2);
    expect(screen.getAllByText("Partly automated")).toHaveLength(6);
    expect(screen.getAllByText("Manual for now")).toHaveLength(1);
  });

  it("shows live counts and recent items from the real tables", async () => {
    renderOverview();
    await screen.findByText("Measuring automatically");
    expect(screen.getByText("Ana Newlead")).toBeTruthy();
    expect(screen.getByText("Metal roof — Ana")).toBeTruthy();
    expect(screen.getByText("Miami-Dade — Roofing")).toBeTruthy();
    expect(screen.getByText("#101 · Ana")).toBeTruthy();
    expect(screen.getByText("Follow up with Ana")).toBeTruthy();
    // Every stage has exactly one item in it in this fixture.
    await waitFor(() => expect(screen.getAllByText("1")).toHaveLength(9));
  });

  it("navigates to the owning section when a stage button is clicked", async () => {
    renderOverview();
    await screen.findByText("10 Pine St");
    fireEvent.click(screen.getByRole("button", { name: /Open Measurements/ }));
    expect(go).toHaveBeenCalledWith("measurements");
    fireEvent.click(screen.getByRole("button", { name: /Open Permitting/ }));
    expect(go).toHaveBeenCalledWith("permitting");
    fireEvent.click(screen.getByRole("button", { name: /Open Follow-ups/ }));
    expect(go).toHaveBeenCalledWith("followups");
  });
});
