import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PermitRecords } from "@/components/dashboard/PermitRecords";

/**
 * Permitting dropdown rework (Fredy, 2026-12-06):
 *  - Jurisdiction records are browsed one at a time through a searchable
 *    picker instead of a page-long list of every record.
 *  - The jurisdiction-override form picks code / municipality / portal
 *    name from the existing records, and picking a jurisdiction fills
 *    the rest of the form from that record.
 *  - Underlayment and attachment method are dropdowns populated from
 *    the materials catalog and the assemblies; picking a roof assembly
 *    fills both in automatically, and both stay changeable.
 *  - The roof-assembly picker only ever offers the selected roofing
 *    system's assemblies.
 */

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

const jurisdictionFixture = [
  {
    id: "jur-md",
    company_id: null,
    code: "miami-dade-unincorporated",
    county: "Miami-Dade",
    municipality: "Miami-Dade County — unincorporated area",
    portal_name: "Miami-Dade County Portal",
    portal_url: "https://www.miamidade.gov/permits",
    property_appraiser_url: "https://www.miamidadepa.gov",
    inspection_url: "",
    noc_threshold_cents: 250000,
    notes: "County record.",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "jur-miami",
    company_id: null,
    code: "city-of-miami",
    county: "Miami-Dade",
    municipality: "Miami",
    portal_name: "City of Miami ePlan",
    portal_url: "https://www.miami.gov/eplan",
    property_appraiser_url: "",
    inspection_url: "",
    noc_threshold_cents: 500000,
    notes: "",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "jur-miami-override",
    company_id: "co-1",
    code: "city-of-miami",
    county: "Miami-Dade",
    municipality: "Miami",
    portal_name: "City of Miami ePlan",
    portal_url: "https://example.com/company-portal",
    property_appraiser_url: "",
    inspection_url: "",
    noc_threshold_cents: 500000,
    notes: "Our version.",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const assemblyItem = (id: string, catalogId: string | null) => ({
  id,
  catalog_id: catalogId,
  qty_kind: "per_square",
  qty_factor: 0.5,
  edge: null,
  waste: true,
  note: "",
});

const assemblyFixture = (
  id: string,
  name: string,
  system: string,
  description: string,
  items: ReturnType<typeof assemblyItem>[],
) => ({
  id,
  company_id: "co-1",
  name,
  system,
  description,
  items,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});

const workspaceFixture = {
  notifications: [],
  permitSettings: settingsFixture,
  roofDrawings: [],
  applications: [
    {
      id: "app-1",
      company_id: "co-1",
      roof_job_id: "job-1",
      jurisdiction_name: "Miami-Dade County — unincorporated area",
      jurisdiction_code: null,
      jurisdiction_id: null,
      permit_type: "Roof replacement",
      permit_number: "TEST-2026-0001",
      process_number: null,
      portal_url: null,
      application_status: "submitted",
      submitted_at: "2026-12-01T12:00:00.000Z",
      issued_at: null,
      expires_at: null,
      fee_cents: 0,
      notes: "",
      roof_system: "metal",
      underlayment: "Polystick XFR Underlayment (1.5 Sq)",
      attachment_method: "Self-adhered",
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
    },
  ],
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
  jurisdictions: jurisdictionFixture,
  auditEntries: [],
  // Mirrors the workspace query's ordering (system, then name).
  assemblies: [
    assemblyFixture(
      "asm-flat-torch",
      "Flat — Torch",
      "Flat Roof",
      "Torch-applied SBS modified bitumen.",
      [],
    ),
    assemblyFixture(
      "asm-metal-xfr",
      "Metal — Polyglass XFR",
      "Metal Roof",
      "Standing-seam metal over a full deck of Polystick XFR self-adhered underlayment.",
      [assemblyItem("item-1", "cat-xfr")],
    ),
    assemblyFixture("asm-metal-versa", "Metal — VersaShield + 30 lb felt", "Metal Roof", "", [
      assemblyItem("item-1", "cat-felt"),
      assemblyItem("item-2", "cat-versa"),
    ]),
    assemblyFixture("asm-shingle-ps", "Shingle — Peel-and-stick", "Shingle Roof", "", []),
    assemblyFixture("asm-shingle-synth", "Shingle — Synthetic", "Shingle Roof", "", []),
    assemblyFixture("asm-tpo", "TPO — Mechanically attached", "TPO", "", []),
    assemblyFixture("asm-tile-basecap", "Tile — Base + cap sheet", "Tile Roof", "", []),
    assemblyFixture("asm-tile-poly", "Tile — Polystick", "Tile Roof", "", [
      assemblyItem("item-1", "cat-tu"),
    ]),
  ],
  catalog: [
    {
      id: "cat-xfr",
      system: "Metal Roof",
      item: "Polystick XFR Underlayment (1.5 Sq)",
      unit: "roll",
      unit_cents: 18900,
      description: "",
      category: "underlayment",
    },
    {
      id: "cat-felt",
      system: "Metal Roof",
      item: "ASTM #30 Felt Underlayment — D226 Type II (2 Sq)",
      unit: "roll",
      unit_cents: 3900,
      description: "",
      category: "underlayment",
    },
    {
      id: "cat-versa",
      system: "Metal Roof",
      item: "GAF VersaShield Fire-Resistant Underlayment (3.5 Sq)",
      unit: "roll",
      unit_cents: 20500,
      description: "",
      category: "underlayment",
    },
    {
      id: "cat-tu",
      system: "Tile Roof",
      item: "Polystick TU Plus Tile Underlayment (2 Sq)",
      unit: "roll",
      unit_cents: 16500,
      description: "",
      category: "underlayment",
    },
    {
      id: "cat-panel",
      system: "Metal Roof",
      item: "Standing seam metal panels",
      unit: "square",
      unit_cents: 47500,
      description: "",
      category: "materials",
    },
  ],
};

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

vi.mock("@/lib/permit-parcel.functions", () => ({
  lookupMiamiDadeFolio: vi.fn(async () => ({})),
}));

vi.mock("@/lib/permitting.functions", () => ({
  getPermitWorkspace: vi.fn(async () => workspaceFixture),
  createPermitApplication: vi.fn(async () => ({})),
  createPermitInspection: vi.fn(async () => ({})),
  deletePermitApplication: vi.fn(async () => ({})),
  deletePermitInspection: vi.fn(async () => ({})),
  deletePermitJurisdiction: vi.fn(async () => ({})),
  deleteRoofProductApproval: vi.fn(async () => ({})),
  recordPermitEvent: vi.fn(async () => ({})),
  savePermitJurisdiction: vi.fn(async () => ({})),
  updatePermitApplication: vi.fn(async () => ({})),
  updatePermitInspection: vi.fn(async () => ({})),
  recordPermitRejection: vi.fn(async () => ({})),
  recordPermitDocumentUpload: vi.fn(async () => ({})),
  markPermitNotificationRead: vi.fn(async () => ({})),
  createRoofProductApproval: vi.fn(async () => ({})),
  verifyRoofProductApproval: vi.fn(async () => ({})),
  savePermitNocTracking: vi.fn(async () => ({})),
  savePermitAffidavitTracking: vi.fn(async () => ({})),
  saveCompanyPermitSettings: vi.fn(async () => ({})),
  findOrCreatePermitJob: vi.fn(async () => ({})),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: {
      from: () => ({
        list: async () => ({ data: [], error: null }),
        createSignedUrl: async () => ({ data: null, error: null }),
        download: async () => ({ data: null, error: null }),
        upload: async () => ({ error: null }),
        remove: async () => ({ error: null }),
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

/** The create form's assembly picker, by id: the application register
 *  renders its own "Roof assembly" select per saved application. */
async function createFormAssemblyPicker(): Promise<HTMLSelectElement> {
  let picker: HTMLElement | null = null;
  await waitFor(() => {
    picker = document.getElementById("permit-assembly");
    expect(picker).toBeTruthy();
  });
  return picker as unknown as HTMLSelectElement;
}

afterEach(() => {
  cleanup();
});

describe("jurisdiction records browser", () => {
  it("shows one picked record's details instead of a list of every record", async () => {
    renderPermits();
    const picker = (await screen.findByLabelText("Jurisdiction")) as HTMLSelectElement;

    // Nothing is expanded up front: no record's detail line is on the page.
    expect(screen.queryByText(/Code: city-of-miami/)).toBeNull();
    expect(screen.queryByText(/Code: miami-dade-unincorporated/)).toBeNull();

    fireEvent.change(picker, { target: { value: "jur-miami" } });
    expect(screen.getByText(/Code: city-of-miami/)).toBeTruthy();
    expect(screen.queryByText(/Code: miami-dade-unincorporated/)).toBeNull();

    // Switching the pick replaces the details — still exactly one record.
    fireEvent.change(picker, { target: { value: "jur-md" } });
    expect(screen.getByText(/Code: miami-dade-unincorporated/)).toBeTruthy();
    expect(screen.queryByText(/Code: city-of-miami/)).toBeNull();
  }, 30000);

  it("narrows the picker options with the search box", async () => {
    renderPermits();
    const picker = (await screen.findByLabelText("Jurisdiction")) as HTMLSelectElement;
    // Placeholder + all three records.
    expect(within(picker).getAllByRole("option")).toHaveLength(4);

    fireEvent.change(screen.getByLabelText("Search jurisdictions"), {
      target: { value: "unincorporated" },
    });
    const options = within(picker).getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[1]?.textContent).toContain("miami-dade-unincorporated");
  }, 30000);
});

describe("jurisdiction override form", () => {
  it("picks code, municipality, and portal name from the records and prefills the rest", async () => {
    renderPermits();
    const codeSelect = (await screen.findByLabelText("Jurisdiction code")) as HTMLSelectElement;
    const form = codeSelect.closest("form");
    expect(form).toBeTruthy();
    const inForm = within(form as HTMLElement);

    // The code options come from the records, with names attached.
    expect(
      inForm.getByRole("option", {
        name: "miami-dade-unincorporated — Miami-Dade County — unincorporated area, Miami-Dade County",
      }),
    ).toBeTruthy();

    fireEvent.change(codeSelect, { target: { value: "miami-dade-unincorporated" } });

    // Everything already known about the jurisdiction arrives on its own.
    expect((inForm.getByLabelText("Municipality") as HTMLSelectElement).value).toBe(
      "Miami-Dade County — unincorporated area",
    );
    expect((inForm.getByLabelText("Portal name") as HTMLSelectElement).value).toBe(
      "Miami-Dade County Portal",
    );
    expect((inForm.getByLabelText("Portal URL") as HTMLInputElement).value).toBe(
      "https://www.miamidade.gov/permits",
    );
    expect((inForm.getByLabelText("Property appraiser URL") as HTMLInputElement).value).toBe(
      "https://www.miamidadepa.gov",
    );
    expect((inForm.getByLabelText("NOC threshold (USD)") as HTMLInputElement).value).toBe("2500");
    expect((inForm.getByLabelText("County") as HTMLSelectElement).value).toBe("Miami-Dade");
  }, 30000);
});

describe("permit form underlayment and attachment dropdowns", () => {
  it("populates underlayment from the catalog and attachment from the assemblies", async () => {
    renderPermits();
    const underlayment = (await screen.findByLabelText("Underlayment")) as HTMLSelectElement;
    expect(underlayment.tagName).toBe("SELECT");
    expect(
      within(underlayment).getByRole("option", {
        name: "Polystick TU Plus Tile Underlayment (2 Sq)",
      }),
    ).toBeTruthy();
    // A covering product is not an underlayment option.
    expect(
      within(underlayment).queryByRole("option", { name: "Standing seam metal panels" }),
    ).toBeNull();

    const attachment = screen.getByLabelText("Attachment method") as HTMLSelectElement;
    expect(attachment.tagName).toBe("SELECT");
    for (const method of ["Self-adhered", "Mechanically attached", "Torch-applied"]) {
      expect(within(attachment).getByRole("option", { name: method })).toBeTruthy();
    }
  }, 30000);

  it("fills underlayment and attachment from the picked assembly, and both stay changeable", async () => {
    renderPermits();
    const picker = await createFormAssemblyPicker();
    fireEvent.change(picker, { target: { value: "asm-metal-xfr" } });

    const underlayment = screen.getByLabelText("Underlayment") as HTMLSelectElement;
    expect(underlayment.value).toBe("Polystick XFR Underlayment (1.5 Sq)");
    const attachment = screen.getByLabelText("Attachment method") as HTMLSelectElement;
    expect(attachment.value).toBe("Self-adhered");

    // The automatic values are a starting point, not a lock.
    fireEvent.change(underlayment, {
      target: { value: "ASTM #30 Felt Underlayment — D226 Type II (2 Sq)" },
    });
    expect(underlayment.value).toBe("ASTM #30 Felt Underlayment — D226 Type II (2 Sq)");
  }, 30000);

  it("offers only the selected roofing system's assemblies", async () => {
    renderPermits();
    const picker = await createFormAssemblyPicker();
    const system = screen.getByLabelText("Roof system") as HTMLSelectElement;
    const optionNames = () =>
      within(picker)
        .getAllByRole("option")
        .map((option) => option.textContent);

    // Default system is metal: exactly the two metal assemblies.
    expect(optionNames()).toEqual([
      "No assembly — decide later",
      "Metal — Polyglass XFR",
      "Metal — VersaShield + 30 lb felt",
    ]);

    fireEvent.change(system, { target: { value: "tile" } });
    expect(optionNames()).toEqual([
      "No assembly — decide later",
      "Tile — Base + cap sheet",
      "Tile — Polystick",
    ]);

    fireEvent.change(system, { target: { value: "asphalt_shingle" } });
    expect(optionNames()).toEqual([
      "No assembly — decide later",
      "Shingle — Peel-and-stick",
      "Shingle — Synthetic",
    ]);

    // Low slope covers both flat and TPO assemblies.
    fireEvent.change(system, { target: { value: "low_slope" } });
    expect(optionNames()).toEqual([
      "No assembly — decide later",
      "Flat — Torch",
      "TPO — Mechanically attached",
    ]);
  }, 30000);

  it("edits an existing application's underlayment and attachment through dropdowns", async () => {
    renderPermits();
    await screen.findByDisplayValue("TEST-2026-0001");
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit details" }));

    const heading = await screen.findByText("Edit permit application");
    const form = heading.closest("form") as HTMLElement;
    const inForm = within(form);
    const underlayment = inForm.getByLabelText("Underlayment") as HTMLSelectElement;
    expect(underlayment.tagName).toBe("SELECT");
    expect(underlayment.value).toBe("Polystick XFR Underlayment (1.5 Sq)");
    const attachment = inForm.getByLabelText("Attachment method") as HTMLSelectElement;
    expect(attachment.tagName).toBe("SELECT");
    expect(attachment.value).toBe("Self-adhered");

    fireEvent.change(attachment, { target: { value: "Torch-applied" } });
    expect(attachment.value).toBe("Torch-applied");
  }, 30000);
});
