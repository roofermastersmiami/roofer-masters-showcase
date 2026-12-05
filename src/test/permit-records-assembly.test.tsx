import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PermitRecords } from "@/components/dashboard/PermitRecords";

const createMock = vi.hoisted(() =>
  vi.fn(async (_input: { data: Record<string, unknown> }) => ({})),
);

const workspaceFixture = vi.hoisted(() => {
  const assemblyItem = (id: string, catalogId: string) => ({
    id,
    catalog_id: catalogId,
    qty_kind: "per_square",
    qty_factor: 0.5,
    edge: null,
    waste: true,
    note: "",
  });
  return {
    notifications: [],
    permitSettings: {
      company_name: "Roofer Masters",
      qualifier_name: "",
      ccc_license_number: "",
      qualifier_phone: "",
      qualifier_email: "",
    },
    roofDrawings: [],
    applications: [],
    inspections: [],
    approvals: [],
    nocTracking: [],
    jobs: [
      {
        id: "job-1",
        title: "Roof replacement — Smith",
        status: "scheduled",
        property_id: "prop-1",
        company_id: "co-1",
        drawing_id: null,
        address: "100 Example Street, Miami, FL",
      },
    ],
    assemblies: [
      {
        id: "asm-metal",
        company_id: "co-1",
        name: "Metal — Polyglass XFR",
        system: "Metal Roof",
        description: "Standing-seam metal over Polystick XFR.",
        items: [assemblyItem("item-1", "cat-xfr")],
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
      {
        id: "asm-tile",
        company_id: "co-1",
        name: "Tile — Polystick",
        system: "Tile Roof",
        description: "",
        items: [assemblyItem("item-1", "cat-tile")],
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    ],
    catalog: [
      {
        id: "cat-xfr",
        system: "Metal Roof",
        item: "Metal-roof approved underlayment",
        unit: "roll",
        unit_cents: 18900,
        description: "Polystick XFR. Miami-Dade NOA 23-1115.06.",
      },
      {
        id: "cat-tile",
        system: "Tile Roof",
        item: "Polystick TU Plus Tile Underlayment (2 Sq)",
        unit: "roll",
        unit_cents: 16500,
        description: "",
      },
    ],
  };
});

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
}));

vi.mock("@/lib/permit-parcel.functions", () => ({
  lookupMiamiDadeFolio: vi.fn(async () => ({})),
}));

vi.mock("@/lib/permitting.functions", () => ({
  getPermitWorkspace: vi.fn(async () => workspaceFixture),
  createPermitApplication: createMock,
  createPermitInspection: vi.fn(async () => ({})),
  updatePermitApplication: vi.fn(async () => ({})),
  updatePermitInspection: vi.fn(async () => ({})),
  recordPermitRejection: vi.fn(async () => ({})),
  recordPermitDocumentUpload: vi.fn(async () => ({})),
  markPermitNotificationRead: vi.fn(async () => ({})),
  createRoofProductApproval: vi.fn(async () => ({})),
  verifyRoofProductApproval: vi.fn(async () => ({})),
  savePermitNocTracking: vi.fn(async () => ({})),
  saveCompanyPermitSettings: vi.fn(async () => ({})),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: {
      from: () => ({
        list: async () => ({ data: [], error: null }),
        createSignedUrl: async () => ({ data: null, error: null }),
        download: async () => ({ data: null, error: new Error("not used") }),
        upload: async () => ({ error: null }),
      }),
    },
  },
}));

function renderPermits() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <PermitRecords />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  createMock.mockClear();
});

// The permitting-completion merge made PermitRecords a much larger
// component; its first jsdom render takes several seconds on a loaded
// machine, so these integration tests get explicit timeouts. The
// assertions are unchanged.
describe("PermitRecords roof assembly picker", () => {
  it("offers only the selected roof system's assemblies", async () => {
    renderPermits();
    const picker = (await screen.findByLabelText("Roof assembly")) as HTMLSelectElement;
    // Default permit roof system is metal.
    expect(within(picker).getByRole("option", { name: "Metal — Polyglass XFR" })).toBeTruthy();
    expect(within(picker).queryByRole("option", { name: "Tile — Polystick" })).toBeNull();
  }, 30000);

  it("clears a mismatched assembly when the roof system changes", async () => {
    renderPermits();
    const picker = (await screen.findByLabelText("Roof assembly")) as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: "asm-metal" } });
    expect(picker.value).toBe("asm-metal");
    fireEvent.change(screen.getByLabelText("Roof system"), { target: { value: "tile" } });
    expect(picker.value).toBe("");
    expect(within(picker).getByRole("option", { name: "Tile — Polystick" })).toBeTruthy();
    expect(within(picker).queryByRole("option", { name: "Metal — Polyglass XFR" })).toBeNull();
  }, 30000);

  it("persists the chosen assembly_id through the create mutation", async () => {
    renderPermits();
    const jobSelect = (await screen.findByLabelText("Roofing job")) as HTMLSelectElement;
    fireEvent.change(jobSelect, { target: { value: "job-1" } });
    fireEvent.change(screen.getByLabelText("Roof system"), { target: { value: "tile" } });
    const picker = screen.getByLabelText("Roof assembly") as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: "asm-tile" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(createMock).toHaveBeenCalled());
    const call = createMock.mock.calls[0]?.[0] as unknown as {
      data: { roof_job_id: string; assembly_id: string };
    };
    expect(call.data.roof_job_id).toBe("job-1");
    expect(call.data.assembly_id).toBe("asm-tile");
  }, 30000);
});
