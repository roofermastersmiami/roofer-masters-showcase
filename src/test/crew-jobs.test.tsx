import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CrewJobs } from "@/components/dashboard/CrewJobs";

// The crew projection returns jobs in the stored shape: checklist items
// are { title, done } (the Jobs checklist schema) and the address is
// the stored spelling.
const crewJob = {
  id: "job-1",
  title: "Metal Roof Installation",
  address: "18100, Southwest 139th Court, Miami, Miami-Dade County",
  status: "in_progress",
  start_date: null,
  permit_status: "not_started",
  checklist: [
    { title: "Tear-off complete", done: true },
    { title: "Dry-in inspection", done: false },
  ],
};

vi.mock("@/lib/team.functions", () => ({
  myCrewJobs: async () => [crewJob],
}));
vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
}));

function renderCrewJobs() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CrewJobs />
    </QueryClientProvider>,
  );
}

afterEach(() => cleanup());

describe("CrewJobs (My assigned jobs)", () => {
  it("shows the checklist step names, not just check marks", async () => {
    renderCrewJobs();
    expect(await screen.findByText(/Tear-off complete/)).toBeTruthy();
    expect(screen.getByText(/Dry-in inspection/)).toBeTruthy();
  });

  it("prints the permit status as words, not the stored enum", async () => {
    renderCrewJobs();
    expect(await screen.findByText(/Permit Not started/)).toBeTruthy();
    expect(screen.queryByText(/not_started/)).toBeNull();
  });

  it("shows the address in the short form used everywhere else", async () => {
    renderCrewJobs();
    expect(await screen.findByText(/18100 SW 139th Ct, Miami/)).toBeTruthy();
    expect(screen.queryByText(/Miami-Dade County/)).toBeNull();
  });
});
