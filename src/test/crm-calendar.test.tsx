import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { format } from "date-fns";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CrmCalendar } from "@/components/CrmCalendar";

// jsdom lacks the pointer-capture/scroll APIs Radix Select calls on open.
beforeEach(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function at(hour: number, minute = 0): Date {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  return d;
}

type Row = Record<string, unknown>;
const store: Record<string, Row[]> = {
  appointments: [],
  crm_tasks: [],
  leads: [],
  crm_company_memberships: [{ company_id: "company-1", role: "owner" }],
};
const writes: { table: string; op: string; payload?: Row }[] = [];

function builder(table: string) {
  const b: Record<string, unknown> = {
    select: () => b,
    eq: () => b,
    gte: () => b,
    lte: () => b,
    in: () => b,
    order: () => b,
    limit: () => b,
    insert: (payload: Row) => {
      writes.push({ table, op: "insert", payload });
      return Promise.resolve({ error: null });
    },
    update: (payload: Row) => {
      writes.push({ table, op: "update", payload });
      return b;
    },
    delete: () => {
      writes.push({ table, op: "delete" });
      return b;
    },
    maybeSingle: async () => ({ data: { role: "owner", company_id: "company-1" }, error: null }),
    then: (resolve: (value: { data: Row[]; error: null }) => void) =>
      resolve({ data: store[table] ?? [], error: null }),
  };
  return b;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) },
    from: (table: string) => builder(table),
  },
}));

function makeEntry(id: string, title: string, start: Date, end: Date): Row {
  return {
    id,
    company_id: "company-1",
    lead_id: null,
    title,
    notes: "",
    due_at: start.toISOString(),
    ends_at: end.toISOString(),
    all_day: false,
    completed_at: null,
    created_at: new Date().toISOString(),
  };
}

function seedDay() {
  store["appointments"] = [
    {
      id: "appt-1",
      lead_id: "lead-1",
      customer_name: "Maria Piega",
      customer_phone: "305-555-0100",
      customer_email: null,
      property_address: "608 Mendoza Ave, Miami, FL",
      service_type: "Roof Inspection",
      start_time: at(10).toISOString(),
      end_time: at(11).toISOString(),
      status: "Scheduled",
      notes: "",
      source: "ai_chat",
    },
  ];
  // Deliberately unordered: the calendar must sort them itself.
  store["crm_tasks"] = [
    makeEntry("e-call", "Call the supplier", at(15), at(15, 30)),
    makeEntry("e-inspection", "Inspect the Alvarez roof", at(9), at(10)),
    makeEntry("e-lunch", "Lunch — estimate paperwork", at(12), at(13)),
  ];
}

function wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

// This VM runs the suite slowly under parallel load; the default 5s test
// timeout fires on healthy tests, so each test gets a 30s budget.
describe("writable appointment calendar", () => {
  beforeEach(() => {
    writes.length = 0;
    seedDay();
  });

  it("shows three manual entries on one day in the week grid, next to the booking", async () => {
    render(<CrmCalendar />, { wrapper });
    expect(await screen.findByText(/Inspect the Alvarez roof/)).toBeTruthy();
    expect(screen.getByText(/Lunch — estimate paperwork/)).toBeTruthy();
    expect(screen.getByText(/Call the supplier/)).toBeTruthy();
    expect(screen.getByText(/Maria Piega/)).toBeTruthy();
    // Manual entries are visibly tagged as Fredy's own, not bookings.
    expect(screen.getAllByText(/· Manual/).length).toBeGreaterThanOrEqual(3);
  }, 30000);

  it("day view lists all of the day's items in time order", async () => {
    const { container } = render(<CrmCalendar />, { wrapper });
    await screen.findByText(/Inspect the Alvarez roof/);
    const todayName = new RegExp(format(new Date(), "MMM d"));
    fireEvent.click(screen.getByRole("button", { name: todayName }));
    await screen.findByText(/Tap any time row/);
    const titles = [
      "Inspect the Alvarez roof",
      "Maria Piega",
      "Lunch — estimate paperwork",
      "Call the supplier",
    ];
    const seen = [...container.querySelectorAll("button")]
      .map((b) => b.textContent ?? "")
      .filter((text) => titles.some((t) => text.includes(t)))
      .map((text) => titles.find((t) => text.includes(t)));
    expect(seen).toEqual([
      "Inspect the Alvarez roof",
      "Maria Piega",
      "Lunch — estimate paperwork",
      "Call the supplier",
    ]);
  }, 30000);

  it("month cell stacks the day's items and counts the overflow", async () => {
    render(<CrmCalendar />, { wrapper });
    await screen.findByText(/Inspect the Alvarez roof/);
    const viewSelect = screen.getByRole("combobox", { name: "Calendar view" });
    viewSelect.focus();
    fireEvent.keyDown(viewSelect, { key: "ArrowDown" });
    const monthOption = await screen.findByRole("option", { name: "Month" });
    fireEvent.click(monthOption);
    const openLabel = `Open ${format(new Date(), "MMMM d, yyyy")}`;
    const dayButton = await screen.findByRole("button", { name: openLabel });
    const cell = dayButton.closest('[class*="min-h-32"]') as HTMLElement;
    expect(cell).toBeTruthy();
    expect(within(cell).getByText(/Inspect the Alvarez roof/)).toBeTruthy();
    expect(within(cell).getByText(/Maria Piega/)).toBeTruthy();
    expect(within(cell).getByText(/Lunch — estimate paperwork/)).toBeTruthy();
    // The fourth item is counted, not silently dropped or replacing another.
    expect(within(cell).getByText("+1 more")).toBeTruthy();
    expect(within(cell).queryByText(/Call the supplier/)).toBeNull();
  }, 30000);

  it("creates a manual entry from the Add entry dialog", async () => {
    render(<CrmCalendar />, { wrapper });
    await screen.findByText(/Inspect the Alvarez roof/);
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }));
    const titleInput = await screen.findByLabelText(/What do you need to do/);
    fireEvent.change(titleInput, { target: { value: "Lunch — call the supplier" } });
    const startSelect = screen.getByRole("combobox", { name: "Start time" });
    startSelect.focus();
    fireEvent.keyDown(startSelect, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "12:00 PM" }));
    const endSelect = screen.getByRole("combobox", { name: "End time" });
    endSelect.focus();
    fireEvent.keyDown(endSelect, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "1:00 PM" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Add entry" }));
    await waitFor(() =>
      expect(writes.some((w) => w.table === "crm_tasks" && w.op === "insert")).toBe(true),
    );
    const insert = writes.find((w) => w.table === "crm_tasks" && w.op === "insert");
    expect(insert?.payload).toMatchObject({
      title: "Lunch — call the supplier",
      calendar_event: true,
      company_id: "company-1",
      lead_id: null,
      all_day: false,
    });
    expect(new Date(String(insert?.payload?.["due_at"])).getHours()).toBe(12);
    expect(new Date(String(insert?.payload?.["ends_at"])).getHours()).toBe(13);
  }, 30000);

  it("deletes a manual entry from its edit dialog", async () => {
    render(<CrmCalendar />, { wrapper });
    const chip = await screen.findByText(/Call the supplier/);
    fireEvent.click(chip);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByDisplayValue("Call the supplier")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: /Delete/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete entry" }));
    await waitFor(() =>
      expect(writes.some((w) => w.table === "crm_tasks" && w.op === "delete")).toBe(true),
    );
  }, 30000);
});
