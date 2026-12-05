import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Pipeline } from "@/components/dashboard/Pipeline";
import { PIPELINE_LABELS, PIPELINE_STAGES } from "@/lib/crm-foundation";
import type { Lead } from "@/components/dashboard/data";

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

describe("leads pipeline responsive board", () => {
  const leads = [
    makeLead({ id: "lead-1", name: "Annel G.", pipeline_stage: "new" }),
    makeLead({ id: "lead-2", name: "Pierre M.", pipeline_stage: "new" }),
    makeLead({ id: "lead-3", name: "Maria P.", pipeline_stage: "paid" }),
  ];

  it("renders a stage-jump chip per stage with label and card count", () => {
    render(<Pipeline leads={leads} onOpen={vi.fn()} />, { wrapper });
    const chipBar = screen.getByTestId("pipeline-stage-chips");
    for (const stage of PIPELINE_STAGES) {
      const chip = chipBar.querySelector(`[data-chip="${stage}"]`);
      expect(chip, `chip for ${stage}`).not.toBeNull();
      expect(chip?.textContent).toContain(PIPELINE_LABELS[stage]);
    }
    // Counts: two leads in "new", one in "paid", none in "lost".
    expect(
      chipBar.querySelector('[data-chip="new"]')?.textContent,
    ).toContain("2");
    expect(
      chipBar.querySelector('[data-chip="paid"]')?.textContent,
    ).toContain("1");
    expect(
      chipBar.querySelector('[data-chip="lost"]')?.textContent,
    ).toContain("0");
    // The chip bar is hidden once the desktop layout takes over at 1200px.
    expect(chipBar.className).toContain("min-[1200px]:hidden");
  });

  it("marks the tapped chip active and keeps every stage column addressable", () => {
    render(<Pipeline leads={leads} onOpen={vi.fn()} />, { wrapper });
    const chipBar = screen.getByTestId("pipeline-stage-chips");
    const board = screen.getByTestId("pipeline-board");
    for (const stage of PIPELINE_STAGES) {
      expect(board.querySelector(`[data-stage="${stage}"]`)).not.toBeNull();
    }
    const paidChip = chipBar.querySelector<HTMLButtonElement>('[data-chip="paid"]');
    expect(paidChip).not.toBeNull();
    fireEvent.click(paidChip!);
    expect(paidChip).toHaveAttribute("aria-current", "true");
  });

  it("sizes columns to the viewport below desktop and snaps the board", () => {
    render(<Pipeline leads={leads} onOpen={vi.fn()} />, { wrapper });
    const board = screen.getByTestId("pipeline-board");
    expect(board.className).toContain("snap-mandatory");
    expect(board.className).toContain("min-[1200px]:snap-proximity");
    const column = board.querySelector('[data-stage="new"]');
    expect(column?.className).toContain("w-[85vw]");
    expect(column?.className).toContain("md:w-[44vw]");
    expect(column?.className).toContain("min-[1200px]:w-64");
    expect(column?.className).toContain("snap-start");
  });

  it("still renders every stage heading for the desktop board", () => {
    render(<Pipeline leads={leads} onOpen={vi.fn()} />, { wrapper });
    const board = screen.getByTestId("pipeline-board");
    for (const label of Object.values(PIPELINE_LABELS)) {
      expect(within(board).getByRole("heading", { name: label })).toBeInTheDocument();
    }
  });
});
