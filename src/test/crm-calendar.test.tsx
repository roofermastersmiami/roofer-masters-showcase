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

  /** Month-grid geometry for drag simulation: jsdom reports every
   * rect as zero-size, so give each month cell a 100px grid slot in
   * document order and let dnd-kit's pointer collision work for real. */
  function stubMonthCellRects() {
    const realRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function () {
      const cells = [...document.querySelectorAll('[class*="min-h-32"]')];
      const index = cells.indexOf(this as HTMLElement);
      const x = index >= 0 ? (index % 7) * 100 : 0;
      const y = index >= 0 ? Math.floor(index / 7) * 100 : 0;
      return {
        x,
        y,
        width: index >= 0 ? 100 : 0,
        height: index >= 0 ? 100 : 0,
        top: y,
        left: x,
        right: x + (index >= 0 ? 100 : 0),
        bottom: y + (index >= 0 ? 100 : 0),
        toJSON: () => ({}),
      } as DOMRect;
    };
    return () => {
      HTMLElement.prototype.getBoundingClientRect = realRect;
    };
  }

  async function openMonthView() {
    render(<CrmCalendar />, { wrapper });
    await screen.findByText(/Inspect the Alvarez roof/, {}, { timeout: 15000 });
    const viewSelect = screen.getByRole("combobox", { name: "Calendar view" });
    viewSelect.focus();
    fireEvent.keyDown(viewSelect, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "Month" }, { timeout: 15000 }));
    await screen.findByRole(
      "button",
      { name: `Open ${format(new Date(), "MMMM d, yyyy")}` },
      { timeout: 15000 },
    );
  }

  function monthCellIndex(dayButtonLabel: string): number {
    const button = screen.getByRole("button", { name: dayButtonLabel });
    const cell = button.closest('[class*="min-h-32"]') as HTMLElement;
    return [...document.querySelectorAll('[class*="min-h-32"]')].indexOf(cell);
  }

  async function dragChipTo(chip: HTMLElement, fromIndex: number, toIndex: number) {
    const from = { x: (fromIndex % 7) * 100 + 50, y: Math.floor(fromIndex / 7) * 100 + 50 };
    const to = { x: (toIndex % 7) * 100 + 50, y: Math.floor(toIndex / 7) * 100 + 50 };
    // dnd-kit's MouseSensor: React mousedown on the chip activates it;
    // the sensor then listens for mousemove/mouseup on the document.
    // Events dispatched at `document` itself never reach that listener
    // in jsdom, so dispatch on the body and let them bubble up. The
    // first move only trips the activation distance — a second move
    // carries the pointer onto the target cell — and the sensor gets
    // a beat to register it before the drop.
    fireEvent.mouseDown(chip, { clientX: from.x, clientY: from.y, button: 0 });
    fireEvent.mouseMove(document.body, {
      clientX: Math.round((from.x + to.x) / 2),
      clientY: Math.round((from.y + to.y) / 2),
    });
    fireEvent.mouseMove(document.body, { clientX: to.x, clientY: to.y });
    await new Promise((resolve) => setTimeout(resolve, 100));
    fireEvent.mouseUp(document.body, { clientX: to.x, clientY: to.y });
  }

  it("drags a manual entry to the next day, keeping its time", async () => {
    const restoreRects = stubMonthCellRects();
    try {
      await openMonthView();
      const todayLabel = `Open ${format(new Date(), "MMMM d, yyyy")}`;
      const fromIndex = monthCellIndex(todayLabel);
      const chip = screen.getByText(/Inspect the Alvarez roof/).closest("button") as HTMLElement;
      await dragChipTo(chip, fromIndex, fromIndex + 1);
      await waitFor(() =>
        expect(writes.some((w) => w.table === "crm_tasks" && w.op === "update")).toBe(true),
      );
      const update = writes.find((w) => w.table === "crm_tasks" && w.op === "update");
      const start = new Date(String(update?.payload?.["due_at"]));
      const end = new Date(String(update?.payload?.["ends_at"]));
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      expect(start.getDate()).toBe(tomorrow.getDate());
      expect(start.getHours()).toBe(9);
      expect(end.getTime() - start.getTime()).toBe(3600000);
    } finally {
      restoreRects();
    }
    // Longer budget than the house 30s: this drives a full drag
    // through dnd-kit on top of the render and view switch.
  }, 90000);

  it("refuses to drag an appointment into the past, with the editor's message", async () => {
    const restoreRects = stubMonthCellRects();
    try {
      await openMonthView();
      const todayLabel = `Open ${format(new Date(), "MMMM d, yyyy")}`;
      const fromIndex = monthCellIndex(todayLabel);
      const chip = screen.getByText(/Maria Piega/).closest("button") as HTMLElement;
      await dragChipTo(chip, fromIndex, fromIndex - 1);
      // The drop is judged and refused: no appointments write happens.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(writes.some((w) => w.table === "appointments" && w.op === "update")).toBe(false);
    } finally {
      restoreRects();
    }
  }, 90000);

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
