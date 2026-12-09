import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PermitRecords } from "@/components/dashboard/PermitRecords";
import { roofPreset } from "@/lib/roof-geometry";

/**
 * Flow test mirroring the live 2602 W 71st Pl records: the property has a
 * saved drawing and a proposal, its customer record is a placeholder
 * named with the property address itself, and NO job exists yet.
 */
const ADDRESS = "2602 W 71st Pl, Hialeah, FL 33012";
/** The property's stored address, in the geocoder format the live record uses. */
const STORED_ADDRESS =
  "2602, West 71st Place, Hialeah, Miami-Dade County, Florida, 33016, United States";
const PROPERTY_ID = "26020000-0000-4000-8000-000000000001";
const CUSTOMER_ID = "26020000-0000-4000-8000-000000000002";
const LEAD_ID = "26020000-0000-4000-8000-000000000003";
const NEW_JOB_ID = "26020000-0000-4000-8000-000000000004";
const MIAMI_JURISDICTION_ID = "26020000-0000-4000-8000-000000000008";

const workspaceFixture = {
  notifications: [],
  jurisdictions: [
    {
      id: "26020000-0000-4000-8000-000000000005",
      company_id: null,
      code: "hialeah",
      county: "Miami-Dade",
      municipality: "Hialeah",
      portal_name: "Hialeah portal",
      portal_url: "https://example.com/hialeah-portal",
      property_appraiser_url: null,
      inspection_url: null,
      noc_threshold_cents: 500000,
      notes: "",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
    {
      id: MIAMI_JURISDICTION_ID,
      company_id: null,
      // This record's code IS its researched checklist profile id.
      code: "miami-city-residential-roofing",
      county: "Miami-Dade",
      municipality: "City of Miami",
      portal_name: "Miami portal",
      portal_url: "https://example.com/miami-portal",
      property_appraiser_url: null,
      inspection_url: null,
      noc_threshold_cents: 500000,
      notes: "",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
  ],
  auditEntries: [],
  permitSettings: {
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
  },
  roofDrawings: [
    {
      id: "26020000-0000-4000-8000-000000000006",
      property_id: PROPERTY_ID,
      title: "2602 measurement",
      geometry: roofPreset("gable", 40, 30, 6),
      measurements: null,
      revision: 1,
      created_at: "2026-11-20T00:00:00Z",
    },
  ],
  applications: [],
  inspections: [],
  approvals: [],
  nocTracking: [],
  jobs: [],
  properties: [{ id: PROPERTY_ID, address: STORED_ADDRESS, customer_id: CUSTOMER_ID }],
  customers: [
    {
      id: CUSTOMER_ID,
      // Placeholder customer: its "name" is the property address itself
      // (exactly what the live 2602 customer record carries).
      name: STORED_ADDRESS,
      email: null,
      phone: null,
      billing_address: null,
      source_lead_id: LEAD_ID,
    },
  ],
  leads: [
    {
      id: LEAD_ID,
      name: "Real Homeowner",
      email: "homeowner@example.com",
      phone: "305-555-0142",
      address: ADDRESS,
      customer_id: CUSTOMER_ID,
    },
  ],
  proposals: [
    {
      id: "26020000-0000-4000-8000-000000000007",
      lead_id: LEAD_ID,
      property_id: PROPERTY_ID,
      amount: 26400,
      created_at: "2026-11-21T00:00:00Z",
    },
  ],
};

/**
 * Same property, but nothing is on file for it: the only customer record
 * is the address-named placeholder with no contact details, and there is
 * no lead, no proposal, and no job — every auto-fill field stays empty.
 */
const noSourceFixture = {
  ...workspaceFixture,
  customers: [
    {
      id: CUSTOMER_ID,
      name: STORED_ADDRESS,
      email: null,
      phone: null,
      billing_address: null,
      source_lead_id: null,
    },
  ],
  leads: [],
  proposals: [],
} as unknown as typeof workspaceFixture;

let activeFixture: typeof workspaceFixture = workspaceFixture;

const findOrCreatePermitJob = vi.fn(async (_input: unknown) => ({
  job: { id: NEW_JOB_ID, property_id: PROPERTY_ID, title: ADDRESS },
  created: true,
}));
const createPermitApplication = vi.fn(async (_input: unknown) => ({ id: "app-1" }));

vi.mock("@/lib/permitting.functions", () => ({
  createPermitApplication: (input: unknown) => createPermitApplication(input),
  createPermitInspection: vi.fn(async () => ({})),
  deletePermitApplication: vi.fn(async () => ({})),
  deletePermitInspection: vi.fn(async () => ({})),
  deletePermitJurisdiction: vi.fn(async () => ({})),
  deleteRoofProductApproval: vi.fn(async () => ({})),
  findOrCreatePermitJob: (input: unknown) => findOrCreatePermitJob(input),
  getPermitWorkspace: vi.fn(async () => activeFixture),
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
  saveCompanyPermitSettings: vi.fn(async () => ({})),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: {
      from: vi.fn(() => ({
        list: vi.fn(async () => ({ data: [], error: null })),
        upload: vi.fn(async () => ({ error: null })),
        download: vi.fn(async () => ({ data: null, error: null })),
        createSignedUrl: vi.fn(async () => ({ data: null, error: null })),
      })),
    },
  },
}));

vi.mock("@/components/dashboard/FolioLookup", () => ({
  FolioLookup: () => null,
}));

function renderRecords() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <PermitRecords />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  activeFixture = workspaceFixture;
  findOrCreatePermitJob.mockClear();
  createPermitApplication.mockClear();
});
afterEach(cleanup);

describe("permit auto-fill flow — 2602 W 71st Pl records", () => {
  it("address-first start fills fields from the right sources and creates the job on save", async () => {
    renderRecords();
    const addressInput = await screen.findByLabelText("Property address");
    fireEvent.change(addressInput, { target: { value: ADDRESS } });

    // No job exists for the property: the form says one will be created on save.
    expect(await screen.findByText(/A job will be created for this property on save/)).toBeTruthy();

    // Placeholder guard: the owner name comes from the lead, never from the
    // customer record whose name is the property address.
    const ownerName = screen.getByLabelText("Property owner name") as HTMLInputElement;
    await waitFor(() => expect(ownerName.value).toBe("Real Homeowner"));
    expect(screen.getAllByText("from lead record").length).toBeGreaterThan(0);

    // Contact + contract value sourcing.
    expect((screen.getByLabelText("Owner email") as HTMLInputElement).value).toBe(
      "homeowner@example.com",
    );
    expect((screen.getByLabelText("Owner phone") as HTMLInputElement).value).toBe("305-555-0142");
    expect((screen.getAllByLabelText("Contract value (USD)")[0] as HTMLInputElement).value).toBe(
      "26400",
    );
    expect(screen.getByText("from proposal")).toBeTruthy();

    // Measured squares/pitch are shown read-only from the saved drawing.
    expect(screen.getByText(/from the saved measurement/)).toBeTruthy();

    // Jurisdiction suggestion names the Hialeah record (city match).
    expect(screen.getByText(/Suggested jurisdiction:/)).toBeTruthy();
    expect(screen.getByText(/the address city matches this jurisdiction record/)).toBeTruthy();

    // No portal input remains in the create form.
    expect(screen.queryByLabelText(/Official portal link/)).toBeNull();
    expect(screen.getByText(/From the city — after you file/)).toBeTruthy();

    // Save: a job is created for the property first, then the application
    // is saved against that job.
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(findOrCreatePermitJob).toHaveBeenCalledTimes(1));
    expect(findOrCreatePermitJob).toHaveBeenCalledWith({
      data: { property_id: PROPERTY_ID },
    });
    await waitFor(() => expect(createPermitApplication).toHaveBeenCalledTimes(1));
    expect(createPermitApplication).toHaveBeenCalledWith({
      data: expect.objectContaining({
        roof_job_id: NEW_JOB_ID,
        permit_type: "Roof replacement",
        owner_name: "Real Homeowner",
        contract_value_cents: 2640000,
      }),
    });
  }, 60000);
});

describe("permit intake click-through fixes — checklist, confirmation, empty fields", () => {
  it("starts from the city suggestion: the checklist falls back with a plain label and the confirmation speaks for the city", async () => {
    renderRecords();
    const addressInput = await screen.findByLabelText("Property address");
    fireEvent.change(addressInput, { target: { value: ADDRESS } });

    // The city suggestion is the starting state — applied without a
    // click, so the form never sits on the unincorporated default for a
    // Hialeah address.
    const jurisdictionName = screen.getByLabelText("Jurisdiction name") as HTMLInputElement;
    await waitFor(() => expect(jurisdictionName.value).toBe("Hialeah, Miami-Dade County"));

    // Hialeah has no researched checklist of its own: the county list is
    // shown, headed by the plain fallback label.
    expect(
      screen.getByText(
        /No checklist on file yet for Hialeah — showing the Miami-Dade County list as a starting point\. Its warnings apply\./,
      ),
    ).toBeTruthy();

    // The confirmation checkbox speaks for Hialeah. The folio-30 /
    // unincorporated wording must not appear (a Hialeah folio is 04…).
    const confirmation = screen.getByText(
      (_content, element) =>
        element?.tagName === "SPAN" &&
        (element.textContent ?? "").startsWith("I checked the property record"),
    );
    expect(confirmation.textContent).toContain("inside Hialeah, Miami-Dade County");
    expect(confirmation.textContent).toContain("the folio matches the county property record");
    expect(confirmation.textContent).not.toContain("starts with 30");
    expect(confirmation.textContent).not.toContain("unincorporated");

    // Every field here has a source, so no "nothing on file" notes show.
    await waitFor(() =>
      expect((screen.getByLabelText("Owner email") as HTMLInputElement).value).toBe(
        "homeowner@example.com",
      ),
    );
    expect(screen.queryByText("No email on file for this property yet")).toBeNull();
    expect(screen.queryByText("No phone on file for this property yet")).toBeNull();
    expect(
      screen.queryByText("No proposal or budget on file — enter the contract value"),
    ).toBeNull();
  }, 60000);

  it("follows a manually picked jurisdiction record to its own checklist profile", async () => {
    renderRecords();
    const addressInput = await screen.findByLabelText("Property address");
    fireEvent.change(addressInput, { target: { value: ADDRESS } });
    await waitFor(() =>
      expect((screen.getByLabelText("Jurisdiction name") as HTMLInputElement).value).toBe(
        "Hialeah, Miami-Dade County",
      ),
    );

    fireEvent.change(screen.getByLabelText("Jurisdiction record"), {
      target: { value: MIAMI_JURISDICTION_ID },
    });
    expect((screen.getByLabelText("Jurisdiction name") as HTMLInputElement).value).toBe(
      "City of Miami, Miami-Dade County",
    );
    expect((screen.getByLabelText("Permit office / checklist") as HTMLSelectElement).value).toBe(
      "miami-city-residential-roofing",
    );
    expect(screen.queryByText(/No checklist on file yet/)).toBeNull();
  }, 60000);

  it("explains fields that stay empty because nothing is on file", async () => {
    activeFixture = noSourceFixture;
    renderRecords();
    const addressInput = await screen.findByLabelText("Property address");
    fireEvent.change(addressInput, { target: { value: ADDRESS } });

    expect(await screen.findByText("No email on file for this property yet")).toBeTruthy();
    expect(screen.getByText("No phone on file for this property yet")).toBeTruthy();
    expect(screen.getByText("No owner name on file for this property yet")).toBeTruthy();
    expect(screen.getByText("No mailing address on file for this property yet")).toBeTruthy();
    expect(
      screen.getByText("No proposal or budget on file — enter the contract value"),
    ).toBeTruthy();
    // The placeholder guard still holds: the owner name was NOT filled
    // from the customer record named with the property address.
    expect((screen.getByLabelText("Property owner name") as HTMLInputElement).value).toBe("");
  }, 60000);
});
