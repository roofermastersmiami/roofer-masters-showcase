import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoofMeasurementsTab } from "@/components/dashboard/RoofMeasurementsTab";

// Stage BQ: the measurement-order form must never demote silently
// to the Census lookup when the detection service cannot answer
// (the Dec 14 staging incident: Fredy's 18100 SW 139th Ct pin
// landed on the street, four houses away, from a Census
// interpolation while the service was merely cold). The Census
// lookup runs only when the user, having seen the failure,
// explicitly chooses it — and its pin never verifies.

const censusLookupMock = vi.hoisted(() =>
  vi.fn(async (_input: { data: { address: string } }) => ({
    matchedAddress: "18100 SW 139TH CT, MIAMI, FL, 33177",
    lat: 25.5993,
    lon: -80.4183,
  })),
);

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
}));

vi.mock("@/lib/roof-orders.functions", () => ({
  createRoofOrder: vi.fn(async () => ({ id: "order-1" })),
}));

vi.mock("@/lib/roof-address.functions", () => ({
  lookupRoofAddress: (input: { data: { address: string } }) => censusLookupMock(input),
}));

vi.mock("@/components/dashboard/foundation-data", () => ({
  customersQuery: { queryKey: ["crm-customers"], queryFn: async () => [] },
}));
vi.mock("@/components/dashboard/roof-data", () => ({
  drawingsQuery: { queryKey: ["roof-drawings"], queryFn: async () => [] },
}));
vi.mock("@/components/dashboard/roof-orders-data", () => ({
  roofOrdersQuery: { queryKey: ["roof-report-orders"], queryFn: async () => [] },
}));
vi.mock("@/components/dashboard/trial-status-data", () => ({
  trialStatusQuery: { queryKey: ["trial-status"], queryFn: async () => null },
}));

vi.mock("@/components/dashboard/RoofMeasurements", () => ({
  RoofMeasurements: () => null,
}));
vi.mock("@/components/dashboard/SatelliteMap", () => ({
  SatelliteMap: () => null,
}));
vi.mock("@/components/dashboard/use-auto-finish", () => ({
  useAutoFinishReports: () => new Map(),
}));
vi.mock("@/components/dashboard/AutoFinishStatus", () => ({
  AutoFinishStatus: () => null,
}));
vi.mock("@/components/dashboard/DeleteRoofReport", () => ({
  DeleteRoofReportButton: () => null,
}));
vi.mock("@/components/dashboard/EditSketchButton", () => ({
  EditSketchButton: () => null,
}));
vi.mock("@/components/dashboard/SwipeToDelete", () => ({
  SwipeToDelete: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RoofMeasurementsTab
        selectedReportId={null}
        onSelectReport={() => {}}
        onRequestHandled={() => {}}
      />
    </QueryClientProvider>,
  );
}

async function openDialogAndLocate(address: string) {
  fireEvent.click(screen.getByRole("button", { name: /Create report by address/ }));
  const input = await screen.findByLabelText("Customer property address");
  fireEvent.change(input, { target: { value: address } });
  fireEvent.click(screen.getByRole("button", { name: "Locate" }));
}

const FREDY_ADDRESS = "18100 SW 139th Ct, Miami, FL 33177";

describe("RoofMeasurementsTab locate flow (Stage BQ)", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    // jsdom has no ResizeObserver; Radix's use-size (dialog/progress)
    // requires one to mount.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    censusLookupMock.mockClear();
  });

  it("surfaces a service failure with a retry and places NO Census pin silently", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(503, { detail: "service unavailable" }));
    renderTab();

    await openDialogAndLocate(FREDY_ADDRESS);

    // The failure is surfaced, in plain language, with a retry.
    expect(await screen.findByText(/could not locate this address/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry locate" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Use the Census lookup/ })).toBeTruthy();
    // The Census lookup was never touched, and no address was
    // "matched" behind the user's back.
    expect(censusLookupMock).not.toHaveBeenCalled();
    expect(screen.queryByText("Address matched")).toBeNull();
  });

  it("runs the Census lookup only on the user's explicit choice, and its pin never verifies — even inside a footprint", async () => {
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      const body = JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>;
      if ("lat" in body) {
        // The pin lookup for the Census point: the service selects
        // Fredy's footprint 423240 and the point lies INSIDE it.
        // A Census point still must not verify (Stage BQ rule).
        return jsonResponse(200, {
          status: "found",
          location: { lat: body["lat"], lon: body["lon"] },
          footprint: {
            candidate_id: "a423240",
            provider: "Miami-Dade County Building Footprints",
            source_id: 423240,
            area_sqft: 2359.5,
            centroid: { lat: 25.5990956, lon: -80.4181262 },
            address_point_inside_footprint: true,
            address_to_footprint_distance_m: 0.0,
          },
        });
      }
      // The primary service locate fails (cold/unreachable).
      return jsonResponse(503, { detail: "service unavailable" });
    });
    renderTab();

    await openDialogAndLocate(FREDY_ADDRESS);
    expect(await screen.findByText(/could not locate this address/)).toBeTruthy();
    expect(censusLookupMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Use the Census lookup/ }));

    expect(await screen.findByText("Address matched")).toBeTruthy();
    expect(censusLookupMock).toHaveBeenCalledTimes(1);
    // Honest labelling: the warning names the Census street
    // records, the pin line says unverified, and Create stays
    // disabled until the user drags the pin.
    expect(screen.getByText(/US Census street records/)).toBeTruthy();
    expect(screen.getByText(/pin not verified on a building outline/)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: /Create and measure roof/ }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("verifies Fredy's address on the primary path when the county point lands inside footprint 423240", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(200, {
        status: "found",
        location: { lat: 25.5991315, lon: -80.4181188 },
        matched_address: "18100 SW 139TH CT, MIAMI, FL, 33177",
        geocode_source: "Miami-Dade County Address Points",
        geocode_source_id: 432136,
        footprint: {
          candidate_id: "a423240",
          provider: "Miami-Dade County Building Footprints",
          source_id: 423240,
          area_sqft: 2359.5,
          centroid: { lat: 25.5990956, lon: -80.4181262 },
          address_point_inside_footprint: true,
          address_to_footprint_distance_m: 0.0,
        },
      }),
    );
    renderTab();

    await openDialogAndLocate(FREDY_ADDRESS);

    expect(await screen.findByText("Address matched")).toBeTruthy();
    expect(screen.getByText(/on the building outline \(verified\)/)).toBeTruthy();
    expect(censusLookupMock).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: /Create and measure roof/ }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
  });

  it("verifies the NW60 county point via corroboration (1.58 m outside footprint 166603)", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(200, {
        status: "found",
        location: { lat: 25.7958, lon: -80.2395 },
        matched_address: "2280 NW 60TH ST, MIAMI, FL, 33142",
        geocode_source: "Miami-Dade County Address Points",
        geocode_source_id: 166531,
        footprint: {
          candidate_id: "a166603",
          provider: "Miami-Dade County Building Footprints",
          source_id: 166603,
          area_sqft: 2232.6,
          centroid: { lat: 25.7959, lon: -80.2394 },
          address_point_inside_footprint: false,
          address_to_footprint_distance_m: 1.58,
        },
      }),
    );
    renderTab();

    await openDialogAndLocate("2280 NW 60th St, Miami, FL 33142");

    expect(await screen.findByText("Address matched")).toBeTruthy();
    expect(screen.getByText(/on the building outline \(verified\)/)).toBeTruthy();
    expect(screen.queryByText(/pin could not be verified/)).toBeNull();
  });
});
