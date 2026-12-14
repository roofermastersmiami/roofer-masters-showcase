import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LeadSheet } from "@/components/dashboard/LeadSheet";
import { leadsQuery } from "@/components/dashboard/data";

const LEAD_ID = "20000000-0000-4000-8000-000000000001";
const COMPANY_ID = "10000000-0000-4000-8000-000000000001";
const USER_ID = "90000000-0000-4000-8000-000000000001";
const ADDRESS = "18100 SW 139th Ct, Miami, FL 33177";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

const state = vi.hoisted(() => ({
  leadRow: null as Record<string, unknown> | null,
  member: true,
  patches: [] as Record<string, unknown>[],
}));

function addressOnlyLead(): Record<string, unknown> {
  return {
    id: LEAD_ID,
    created_at: "2026-12-14T15:00:00.000Z",
    updated_at: "2026-12-14T15:00:00.000Z",
    name: ADDRESS,
    phone: "",
    email: "",
    address: ADDRESS,
    service: "",
    message: "",
    source: "other",
    status: "new",
    notes: "",
    page: "",
    last_message_at: null,
    qualification: null,
    customer_id: null,
    pipeline_stage: null,
    company_id: COMPANY_ID,
  };
}

// Minimal PostgREST-style chain in the crm-calendar.test pattern:
// builder methods return the chain, awaiting it resolves the read,
// maybeSingle resolves the single-row read, and update() records the
// patch and applies it to the stored row so refetches see it.
function builder(table: string) {
  let patch: Record<string, unknown> | null = null;
  const chain: Record<string, unknown> = {};
  const resolveRead = () => {
    if (patch) return { data: null, error: null };
    if (table === "leads") return { data: state.leadRow ? [state.leadRow] : [], error: null };
    return { data: [], error: null };
  };
  const resolveSingle = () => {
    if (table === "leads") return { data: { id: LEAD_ID, company_id: COMPANY_ID }, error: null };
    if (table === "crm_company_memberships")
      return { data: state.member ? { company_id: COMPANY_ID } : null, error: null };
    return { data: null, error: null };
  };
  for (const method of ["select", "eq", "in", "order", "limit"]) {
    chain[method] = () => chain;
  }
  chain["update"] = (next: Record<string, unknown>) => {
    patch = next;
    state.patches.push(next);
    if (state.leadRow) state.leadRow = { ...state.leadRow, ...next };
    return chain;
  };
  chain["maybeSingle"] = async () => resolveSingle();
  chain["then"] = (
    onFulfilled: (value: unknown) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ) => Promise.resolve(resolveRead()).then(onFulfilled, onRejected);
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: { id: USER_ID } }, error: null }),
    },
    from: (table: string) => builder(table),
  },
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
}));

const ensureMock = vi.fn(async (_input: { data: { leadId: string } }) => ({
  customerId: LEAD_ID,
  action: "already_linked",
}));
vi.mock("@/lib/customers.functions", () => ({
  ensureCustomerForLead: (input: { data: { leadId: string } }) => ensureMock(input),
}));

vi.mock("@/components/dashboard/foundation-data", () => ({
  useMoveStage: () => ({ mutate: vi.fn() }),
}));
vi.mock("@/components/dashboard/CustomerActivity", () => ({
  CustomerActivity: () => null,
}));
vi.mock("@/components/dashboard/ClientPortalShare", () => ({
  ClientPortalShare: () => null,
}));
vi.mock("@/components/dashboard/DeleteRecord", () => ({
  DeleteLeadDialog: () => null,
}));

// Mirrors CrmShell: the open lead is derived from the leads query, so
// cache writes (optimistic or refetched) flow straight into the sheet.
function Harness() {
  const leads = useQuery(leadsQuery);
  return <LeadSheet lead={leads.data?.[0] ?? null} onClose={() => {}} />;
}

function renderSheet() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Harness />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  state.leadRow = addressOnlyLead();
  state.member = true;
  state.patches = [];
  toastSuccess.mockClear();
  toastError.mockClear();
  ensureMock.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("lead sheet contact editing", () => {
  it("completes an address-only lead's phone in place and the Call action appears", async () => {
    renderSheet();
    const editPhone = await screen.findByRole("button", { name: "Edit Phone" });
    // No Call action while the lead has no phone.
    expect(screen.queryByRole("link", { name: "Call" })).toBeNull();

    fireEvent.click(editPhone);
    const input = await screen.findByLabelText("Phone");
    fireEvent.change(input, { target: { value: "305-555-0123" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(state.patches).toContainEqual({ phone: "305-555-0123" }));
    // The saved phone flows straight back into the open sheet: the
    // Call action appears without reopening it, the save is confirmed,
    // and the customer guarantee re-ran for the lead.
    expect(await screen.findByRole("link", { name: "Call" })).toBeTruthy();
    expect(toastSuccess).toHaveBeenCalledWith("Contact details saved");
    expect(ensureMock).toHaveBeenCalledWith({ data: { leadId: LEAD_ID } });
  }, 20000);

  it("refuses the save and rolls back when the user is not a company member", async () => {
    state.member = false;
    renderSheet();
    fireEvent.click(await screen.findByRole("button", { name: "Edit Phone" }));
    const input = await screen.findByLabelText("Phone");
    fireEvent.change(input, { target: { value: "305-555-0123" } });
    fireEvent.keyDown(input, { key: "Enter" });

    // The membership check stops the mutation before any update runs,
    // the failure is surfaced, and the optimistic value is rolled back.
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(state.patches).toEqual([]);
    await waitFor(() => expect(screen.queryByRole("link", { name: "Call" })).toBeNull());
    expect(await screen.findByText("Add phone")).toBeTruthy();
  }, 20000);

  it("does not save an invalid email; Enter flags it and Esc reverts", async () => {
    renderSheet();
    fireEvent.click(await screen.findByRole("button", { name: "Edit Email" }));
    const input = await screen.findByLabelText("Email");
    fireEvent.change(input, { target: { value: "not-an-email" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(state.patches).toEqual([]);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(await screen.findByRole("button", { name: "Edit Email" })).toBeTruthy();
    expect(state.patches).toEqual([]);
  }, 20000);
});
