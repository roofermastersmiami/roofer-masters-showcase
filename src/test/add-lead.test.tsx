import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LeadsTable } from "@/components/dashboard/LeadsTable";
import { Pipeline } from "@/components/dashboard/Pipeline";
import type { Lead } from "@/components/dashboard/data";

const LEAD_ID = "20000000-0000-4000-8000-000000000001";
const CUSTOMER_ID = "30000000-0000-4000-8000-000000000001";
const PROPERTY_ID = "40000000-0000-4000-8000-000000000001";
const ORDER_ID = "50000000-0000-4000-8000-000000000001";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

type CreateResult = {
  lead_id: string;
  customer_id: string;
  property_id: string;
  order_id: string | null;
  created: boolean;
};

const createMock = vi.fn(
  async (_input: { data: Record<string, unknown> }): Promise<CreateResult> => ({
    lead_id: LEAD_ID,
    customer_id: CUSTOMER_ID,
    property_id: PROPERTY_ID,
    order_id: ORDER_ID,
    created: true,
  }),
);
const toastSuccess = vi.fn();
const toastError = vi.fn();

vi.mock("@/lib/manual-leads.functions", () => ({
  createManualLead: (input: { data: Record<string, unknown> }) => createMock(input),
}));

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
}));

vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

vi.mock("@/components/dashboard/DeleteRecord", () => ({
  DeleteLeadDialog: () => null,
}));

afterEach(() => {
  cleanup();
  createMock.mockClear();
  toastSuccess.mockClear();
  toastError.mockClear();
  createMock.mockResolvedValue({
    lead_id: LEAD_ID,
    customer_id: CUSTOMER_ID,
    property_id: PROPERTY_ID,
    order_id: ORDER_ID,
    created: true,
  });
});

function makeLead(): Lead {
  return {
    id: LEAD_ID,
    created_at: "2026-12-05T12:00:00.000Z",
    updated_at: "2026-12-05T12:00:00.000Z",
    name: "Test Person",
    phone: "3055550100",
    email: "test@example.com",
    address: "123 Main Street, Miami, FL 33101",
    service: "Metal Roofing",
    message: null,
    source: "referral",
    status: "new",
    notes: "Gate code 1234",
    page: "owner-crm",
    last_message_at: null,
    qualification: null,
    customer_id: CUSTOMER_ID,
    pipeline_stage: "new",
    company_id: "10000000-0000-0000-0000-000000000001",
  } as unknown as Lead;
}

function renderWithClient(children: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["leads"], [makeLead()]);
  return render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
}

async function fillAndSubmit() {
  fireEvent.click(screen.getByRole("button", { name: "Add lead" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText(/Client name/), {
    target: { value: "Test Person" },
  });
  fireEvent.change(within(dialog).getByLabelText(/Property address/), {
    target: { value: "123 Main Street, Miami, FL 33101" },
  });
  return dialog;
}

describe("Add lead", () => {
  it("is visible in both the Submissions and Pipeline headers", () => {
    const onOpen = vi.fn();
    const first = renderWithClient(<LeadsTable leads={[]} onOpen={onOpen} />);
    expect(screen.getByRole("button", { name: "Add lead" })).toBeTruthy();
    first.unmount();
    renderWithClient(<Pipeline leads={[]} onOpen={onOpen} />);
    expect(screen.getByRole("button", { name: "Add lead" })).toBeTruthy();
  });

  it("starts the measurement by default, reports it, and opens the new lead", async () => {
    const onOpen = vi.fn();
    renderWithClient(<LeadsTable leads={[]} onOpen={onOpen} />);
    const dialog = await fillAndSubmit();

    fireEvent.click(within(dialog).getByRole("button", { name: "Add lead" }));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: "Test Person",
        address: "123 Main Street, Miami, FL 33101",
        source: "other",
        start_measurement: true,
      }),
    });
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(
        "Lead added — measurement started",
        expect.anything(),
      ),
    );
    await waitFor(() =>
      expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: LEAD_ID })),
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it("can save without starting a measurement", async () => {
    createMock.mockResolvedValue({
      lead_id: LEAD_ID,
      customer_id: CUSTOMER_ID,
      property_id: PROPERTY_ID,
      order_id: null,
      created: true,
    });
    const onOpen = vi.fn();
    renderWithClient(<Pipeline leads={[]} onOpen={onOpen} />);
    const dialog = await fillAndSubmit();

    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: /Start the roof measurement now/ }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Add lead" }));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(createMock).toHaveBeenCalledWith({
      data: expect.objectContaining({ start_measurement: false }),
    });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Lead added", expect.anything()));
    await waitFor(() =>
      expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: LEAD_ID })),
    );
  });
});
