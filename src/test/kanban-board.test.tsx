import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Pipeline } from "@/components/dashboard/Pipeline";
import { JobsBoard } from "@/components/dashboard/JobsBoard";
import { JOB_STATUS_LABELS, PIPELINE_LABELS } from "@/lib/crm-foundation";
import type { Lead } from "@/components/dashboard/data";
import type { Job } from "@/components/dashboard/operations-data";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

function makeLead(overrides: Partial<Lead>): Lead {
  return {
    id: "lead-1",
    created_at: "2026-11-30T12:00:00.000Z",
    updated_at: "2026-11-30T12:00:00.000Z",
    name: "Annel G.",
    phone: "305-555-0100",
    email: "annel@example.com",
    address: "1 Main St",
    service: "Metal roof",
    message: "",
    source: "website",
    status: "new",
    notes: "",
    page: null,
    last_message_at: null,
    qualification: null,
    customer_id: null,
    pipeline_stage: "new",
    company_id: "company-1",
    ...overrides,
  } as Lead;
}

function makeJob(overrides: Partial<Job>): Job {
  return {
    id: "job-1",
    created_at: "2026-11-30T12:00:00.000Z",
    title: "Metal roof — Coral Gables",
    lead_id: "lead-1",
    proposal_id: null,
    status: "scheduled",
    crew: "Crew A",
    inspection_at: null,
    start_date: "2026-12-05",
    permit_status: "approved",
    notes: "",
    checklist: [
      { title: "Tear-off", done: true },
      { title: "Install", done: false },
    ],
    photos: [],
    material_order: null,
    property_id: null,
    drawing_id: null,
    estimate_id: null,
    budget_cents: 0,
    assigned_user_ids: [],
    company_id: "company-1",
    ...overrides,
  } as Job;
}

describe("leads kanban board", () => {
  it("renders every pipeline stage column with its leads", () => {
    const leads = [
      makeLead({ id: "lead-1", name: "Annel G.", pipeline_stage: "estimate_sent" }),
      makeLead({ id: "lead-2", name: "Pierre M.", pipeline_stage: "new", service: "" }),
    ];
    render(<Pipeline leads={leads} onOpen={vi.fn()} />, { wrapper });

    for (const label of Object.values(PIPELINE_LABELS)) {
      expect(screen.getByRole("heading", { name: label })).toBeInTheDocument();
    }
    expect(screen.getByText("Annel G.")).toBeInTheDocument();
    expect(screen.getByText("Pierre M.")).toBeInTheDocument();
    // Empty columns invite a drop.
    expect(screen.getAllByText("Drop leads here").length).toBeGreaterThan(0);
    // Cards are draggable (dnd-kit listeners) and open the lead on click.
    expect(screen.getByText("Annel G.").closest("button")).toHaveAttribute("type", "button");
  });
});

describe("jobs kanban board", () => {
  it("renders every job stage column with its jobs", () => {
    const jobs = [
      makeJob({ id: "job-1", title: "Metal roof — Coral Gables", status: "scheduled" }),
      makeJob({
        id: "job-2",
        title: "Tile repair — Homestead",
        status: "in_progress",
        start_date: "2026-12-06",
        checklist: [{ title: "Tear-off", done: false }],
      }),
    ];
    const leads = [makeLead({ id: "lead-1", name: "Annel G." })];
    render(<JobsBoard jobs={jobs} leads={leads} onOpen={vi.fn()} />, { wrapper });

    for (const label of Object.values(JOB_STATUS_LABELS)) {
      expect(screen.getByRole("heading", { name: label })).toBeInTheDocument();
    }
    expect(screen.getByText("Metal roof — Coral Gables")).toBeInTheDocument();
    expect(screen.getByText("Tile repair — Homestead")).toBeInTheDocument();
    expect(screen.getByText("1/2 · 2026-12-05")).toBeInTheDocument();
    expect(screen.getAllByText("Drop jobs here").length).toBeGreaterThan(0);
  });

  it("shows the customer name on each job card", () => {
    const jobs = [makeJob({})];
    render(<JobsBoard jobs={jobs} leads={[makeLead({})]} onOpen={vi.fn()} />, { wrapper });
    expect(screen.getByText("Annel G.")).toBeInTheDocument();
  });

  it("shows the property address on the job card", () => {
    const jobs = [makeJob({})];
    render(
      <JobsBoard
        jobs={jobs}
        leads={[makeLead({})]}
        onOpen={vi.fn()}
        addressForJob={() => "18100 SW 139th Ct, Miami, FL 33177"}
      />,
      { wrapper },
    );
    expect(screen.getByText("18100 SW 139th Ct, Miami, FL 33177")).toBeInTheDocument();
  });

  it("does not print the address twice when the customer name is the address", () => {
    const jobs = [makeJob({})];
    const address = "18100 SW 139th Ct, Miami, FL 33177";
    render(
      <JobsBoard
        jobs={jobs}
        leads={[makeLead({ name: address })]}
        onOpen={vi.fn()}
        addressForJob={() => address}
      />,
      { wrapper },
    );
    expect(screen.getAllByText(address)).toHaveLength(1);
  });
});
