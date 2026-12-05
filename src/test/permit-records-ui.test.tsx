import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PermitRecords } from "@/components/dashboard/PermitRecords";

/**
 * Regression coverage for the defects found by the 2026-12-04 live
 * permitting walkthrough:
 *  - "Delete application" relied on window.confirm, which never appeared,
 *    so the click was a dead end (no prompt, no deletion, no feedback).
 *    The same applied to "Cancel permit" and the jurisdiction-override,
 *    product-approval, and inspection delete controls, which shared the
 *    window.confirm mechanism and dead-ended the same way.
 *  - Status actions did not refresh the register until a manual reload.
 */

const jobFixture = {
  id: "job-1",
  title: "TEST Metal Roof Installation - Muse Walkthrough",
  status: "scheduled",
  property_id: null,
  company_id: "company-1",
  drawing_id: null,
  address: "2602 W 71st Pl, Hialeah, FL 33016",
};

const settingsFixture = {
  company_name: "Roofer Masters",
  company_legal_name: "",
  company_address_line: "",
  company_city: "",
  company_state: "",
  company_zip: "",
  company_phone: "",
  company_email: "",
  qualifier_name: "",
  ccc_license_number: "",
  qualifier_phone: "",
  qualifier_email: "",
};

function applicationFixture(status: string) {
  return {
    id: "app-1",
    company_id: "company-1",
    roof_job_id: "job-1",
    jurisdiction_name: "Miami-Dade County — unincorporated area",
    jurisdiction_code: null,
    jurisdiction_id: null,
    permit_type: "Roof replacement",
    permit_number: "TEST-2026-0001",
    process_number: null,
    portal_url: null,
    application_status: status,
    submitted_at: "2026-12-01T12:00:00.000Z",
    issued_at: null,
    expires_at: null,
    fee_cents: 0,
    notes: "",
    roof_system: "metal",
    underlayment: null,
    attachment_method: null,
    folio_number: null,
    legal_description: null,
    parcel_source: null,
    parcel_reviewed_at: null,
    contract_value_cents: null,
    owner_name: "Test Owner",
    owner_email: null,
    owner_phone: null,
    owner_mailing_address: null,
    corrections_note: null,
    created_by: null,
    created_at: "2026-12-01T12:00:00.000Z",
    updated_at: "2026-12-01T12:00:00.000Z",
  };
}

const h = vi.hoisted(() => ({
  applications: [] as ReturnType<typeof applicationFixture>[],
  getWorkspace: vi.fn(),
  deleteApp: vi.fn(),
  updateApp: vi.fn(),
}));

vi.mock("@/lib/permitting.functions", () => ({
  getPermitWorkspace: () => h.getWorkspace(),
  deletePermitApplication: (input: unknown) => h.deleteApp(input),
  updatePermitApplication: (input: unknown) => h.updateApp(input),
  createPermitApplication: async () => ({}),
  createPermitInspection: async () => ({}),
  deletePermitInspection: async () => ({}),
  deletePermitJurisdiction: async () => ({}),
  deleteRoofProductApproval: async () => ({}),
  recordPermitEvent: async () => ({}),
  savePermitJurisdiction: async () => ({}),
  updatePermitInspection: async () => ({}),
  recordPermitRejection: async () => ({}),
  recordPermitDocumentUpload: async () => ({}),
  markPermitNotificationRead: async () => ({}),
  createRoofProductApproval: async () => ({}),
  verifyRoofProductApproval: async () => ({}),
  savePermitNocTracking: async () => ({}),
  saveCompanyPermitSettings: async () => ({}),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: {
      from: () => ({
        list: async () => ({ data: [], error: null }),
        download: async () => ({ data: null, error: null }),
        upload: async () => ({ error: null }),
        remove: async () => ({ error: null }),
      }),
    },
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

function renderRecords() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PermitRecords />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  h.applications = [applicationFixture("submitted")];
  h.getWorkspace.mockImplementation(async () => ({
    applications: h.applications,
    inspections: [],
    approvals: [],
    nocTracking: [],
    jobs: [jobFixture],
    jurisdictions: [],
    auditEntries: [],
    notifications: [],
    roofDrawings: [],
    permitSettings: settingsFixture,
  }));
  h.deleteApp.mockImplementation(async () => {
    h.applications = [];
    return { ok: true };
  });
  h.updateApp.mockImplementation(
    async (input: { data: { id: string; changes: { application_status?: string } } }) => {
      const next = input.data.changes.application_status;
      if (next) {
        h.applications = h.applications.map((item) =>
          item.id === input.data.id ? { ...item, application_status: next } : item,
        );
      }
      return {};
    },
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  h.getWorkspace.mockReset();
  h.deleteApp.mockReset();
  h.updateApp.mockReset();
});

describe("PermitRecords walkthrough regressions", () => {
  it("deletes an application through the in-app confirmation dialog, without window.confirm", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderRecords();

    await screen.findByDisplayValue("TEST-2026-0001");
    fireEvent.click(screen.getByRole("button", { name: "Details" }));

    const deleteButton = await screen.findByRole("button", { name: "Delete application" });
    fireEvent.click(deleteButton);

    // The confirmation is an in-app dialog; the native confirm is never used
    // and nothing is deleted until the dialog is confirmed.
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Delete this permit application?")).toBeTruthy();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(h.deleteApp).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Delete application" }));
    await waitFor(() => expect(h.deleteApp).toHaveBeenCalledTimes(1));
    expect(h.deleteApp).toHaveBeenCalledWith({ data: { id: "app-1" } });

    // The register refreshes from the workspace query: the row is gone
    // without a reload or remount.
    await waitFor(() => expect(screen.queryByDisplayValue("TEST-2026-0001")).toBeNull());
  }, 60000);

  it("does not delete when the confirmation dialog is cancelled", async () => {
    renderRecords();

    await screen.findByDisplayValue("TEST-2026-0001");
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete application" }));

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(h.deleteApp).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("TEST-2026-0001")).toBeTruthy();
  }, 60000);

  it("cancels an application through the in-app confirmation dialog, without window.confirm", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderRecords();

    const permitCell = await screen.findByDisplayValue("TEST-2026-0001");
    const row = permitCell.closest("tr");
    expect(row?.textContent).toContain("Submitted");
    expect(row?.textContent).not.toContain("Cancelled");

    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel permit" }));

    // The confirmation is an in-app dialog; the native confirm is never used
    // and nothing changes until the dialog is confirmed.
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Cancel this permit application?")).toBeTruthy();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(h.updateApp).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel permit" }));
    await waitFor(() => expect(h.updateApp).toHaveBeenCalledTimes(1));
    expect(h.updateApp).toHaveBeenCalledWith({
      data: { id: "app-1", changes: { application_status: "cancelled" } },
    });

    // The dialog closes on success and the register shows the new status
    // without a reload or remount.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(row?.textContent).toContain("Cancelled"));
  }, 60000);

  it("does not cancel when the cancel-permit dialog is dismissed", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    renderRecords();

    await screen.findByDisplayValue("TEST-2026-0001");
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel permit" }));

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep permit" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(h.updateApp).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("TEST-2026-0001")).toBeTruthy();
  }, 60000);

  it("reflects a status action in the register immediately, without a reload", async () => {
    renderRecords();

    const permitCell = await screen.findByDisplayValue("TEST-2026-0001");
    const row = permitCell.closest("tr");
    expect(row?.textContent).toContain("Submitted");
    expect(row?.textContent).not.toContain("Under Review");

    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    fireEvent.click(await screen.findByRole("button", { name: "Mark under review" }));

    await waitFor(() => expect(h.updateApp).toHaveBeenCalledTimes(1));
    expect(h.updateApp).toHaveBeenCalledWith({
      data: { id: "app-1", changes: { application_status: "under_review" } },
    });
    // Same mounted component, same row: the status now reads Under Review.
    await waitFor(() => expect(row?.textContent).toContain("Under Review"));
    expect(screen.queryByRole("button", { name: "Mark under review" })).toBeNull();
  }, 60000);
});
