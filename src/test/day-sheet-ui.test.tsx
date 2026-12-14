import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DaySheet } from "@/components/dashboard/DaySheet";
import type { Lead } from "@/components/dashboard/data";
import type { Job } from "@/components/dashboard/operations-data";
import { localDayKey, shiftDay } from "@/lib/day-sheet";

// CRM improvement #9: the crew day sheet renders the day's jobs from
// the RLS-scoped jobs/properties queries — grouped by crew, with the
// short-form address linked to Google Maps, stored materials, and
// the inspection time when it falls on the chosen day.

const TODAY = localDayKey(new Date());
const LEAD_ID = "9cd4c25c-2e5e-41d7-928c-0a39c0a047f5";
const PROPERTY_ID = "2b7a1c5e-4f6d-4a8b-9c0d-1e2f3a4b5c6d";
const COMPANY_ID = "b54b9973-66bc-4cc9-aa33-5020d6f8a7e1";
const RAW_ADDRESS = "18100 SW 139TH CT, MIAMI, FL, 33177";

const inspectionToday = (() => {
  const now = new Date();
  now.setHours(9, 30, 0, 0);
  return now.toISOString();
})();

function jobRow(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    assigned_user_ids: [],
    budget_cents: 0,
    checklist: [],
    company_id: COMPANY_ID,
    created_at: "2026-12-05T10:00:00.000Z",
    crew: "",
    drawing_id: null,
    estimate_id: null,
    id: "job-x",
    inspection_at: null,
    lead_id: LEAD_ID,
    material_order: null,
    notes: "",
    permit_status: "approved",
    photos: [],
    property_id: PROPERTY_ID,
    proposal_id: null,
    start_date: TODAY,
    status: "scheduled",
    title: "TEST job",
    ...overrides,
  };
}

const jobs = [
  jobRow({
    id: "job-alpha",
    title: "TEST Day Sheet Alpha",
    crew: "Alpha crew",
    inspection_at: inspectionToday,
    checklist: [
      { title: "Tear-off complete", done: true },
      { title: "Roof installation", done: false },
    ],
    material_order: {
      lines: [{ item: "Standing seam panels", qty: 42, unit: "pcs" }],
      source: "report",
    },
  }),
  jobRow({ id: "job-solo", title: "TEST Day Sheet Solo", created_at: "2026-12-05T11:00:00.000Z" }),
  jobRow({ id: "job-later", title: "TEST Day Sheet Later", start_date: shiftDay(TODAY, 2) }),
  jobRow({ id: "job-done", title: "TEST Day Sheet Done", status: "completed" }),
] as unknown as Job[];

const propertyRow = {
  id: PROPERTY_ID,
  address: RAW_ADDRESS,
  company_id: COMPANY_ID,
  created_at: "2026-12-01T00:00:00.000Z",
  customer_id: "cust-1",
  label: "",
  notes: "",
};

const lead = { id: LEAD_ID, name: "TEST Customer", company_id: COMPANY_ID } as Lead;

function thenableChain(table: string) {
  const result =
    table === "roof_jobs"
      ? { data: jobs, error: null }
      : table === "crm_properties"
        ? { data: [propertyRow], error: null }
        : { data: [], error: null };
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "in", "insert", "delete", "neq", "filter"]) {
    chain[method] = () => chain;
  }
  chain["update"] = () => chain;
  chain["single"] = async () => result;
  chain["maybeSingle"] = async () => result;
  chain["then"] = (resolve: (value: unknown) => void) => resolve(result);
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => thenableChain(table),
    storage: { from: () => ({}) },
  },
}));

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
  createMiddleware: () => ({ server: (fn: unknown) => fn }),
  getRequest: () => undefined,
  createServerFn: () => {
    const chain: Record<string, unknown> = {};
    chain["middleware"] = () => chain;
    chain["inputValidator"] = () => chain;
    chain["handler"] = (fn: unknown) => fn;
    return chain;
  },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderSheet() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <DaySheet leads={[lead]} />
    </QueryClientProvider>,
  );
}

describe("crew day sheet", () => {
  it("shows today's jobs grouped by crew, and hides other days and completed jobs", async () => {
    renderSheet();
    expect(await screen.findByText("TEST Day Sheet Alpha")).toBeTruthy();
    expect(screen.getByText("TEST Day Sheet Solo")).toBeTruthy();
    expect(screen.getByText("Alpha crew")).toBeTruthy();
    expect(screen.getByText("No crew assigned")).toBeTruthy();
    expect(screen.queryByText("TEST Day Sheet Later")).toBeNull();
    expect(screen.queryByText("TEST Day Sheet Done")).toBeNull();
  }, 60000);

  it("shows the customer, short-form address as a map link, inspection, next step, and materials", async () => {
    renderSheet();
    expect(await screen.findByText("TEST Day Sheet Alpha")).toBeTruthy();
    expect(screen.getAllByText("TEST Customer").length).toBeGreaterThan(0);
    const link = screen.getAllByRole("link", { name: /18100 SW 139th Ct, Miami, FL 33177/ })[0];
    expect(link?.getAttribute("href")).toBe(
      `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(RAW_ADDRESS)}`,
    );
    expect(screen.getByText(/Inspection: 9:30 AM/)).toBeTruthy();
    expect(screen.getAllByText(/Permit: Approved/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Checklist: 1 of 2 done/)).toBeTruthy();
    expect(screen.getByText("Roof installation")).toBeTruthy();
    expect(screen.getByText(/Standing seam panels — 42 pcs/)).toBeTruthy();
  }, 60000);

  it("explains what the day sheet is and how a job gets onto it", async () => {
    renderSheet();
    expect(await screen.findByText("TEST Day Sheet Alpha")).toBeTruthy();
    expect(screen.getByText(/Your crew's day on one page/)).toBeTruthy();
    expect(screen.getByText(/grouped by crew/)).toBeTruthy();
    expect(screen.getByText(/open the job and set its start date/)).toBeTruthy();
  }, 60000);

  it("moves to the next day, which has nothing scheduled", async () => {
    renderSheet();
    expect(await screen.findByText("TEST Day Sheet Alpha")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(
      await screen.findByText(/No jobs start on this day\. A job lands here when its start date/),
    ).toBeTruthy();
    expect(screen.queryByText("TEST Day Sheet Alpha")).toBeNull();
  }, 60000);
});
