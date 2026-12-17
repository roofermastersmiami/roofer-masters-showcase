import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CostCatalog } from "@/components/dashboard/CostCatalog";
import { InstantEstimateSettings } from "@/components/dashboard/InstantEstimateSettings";
import { MaterialsTemplates } from "@/components/dashboard/MaterialsTemplates";
import { PlatformOwnerContext } from "@/components/dashboard/platform-owner-context";

// jsdom has no ResizeObserver; the Radix controls on these pages need
// the stub other dashboard UI tests use.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

/**
 * Stage BV: the shared pricing catalog (roof_cost_catalog,
 * instant_roof_rates) is platform reference data whose writes are
 * gated to the platform company (migration 0127). A tenant company
 * keeps the full read views — prices, history, the price watch, the
 * rates — but every write affordance hides. These renders are the
 * tenant view (PlatformOwnerContext false, the fail-closed default
 * CrmShell provides for non-platform companies).
 */

const catalogRow = {
  id: "a",
  system: "Metal Roof",
  item: "Polystick underlayment",
  description: "Self-adhered underlayment.",
  category: "underlayment",
  unit: "roll",
  unit_cents: 16500,
  photo_url: null,
  price_verified_at: null,
  created_at: "2026-01-01T00:00:00Z",
};

function rowsFor(table: string): Record<string, unknown>[] {
  if (table === "roof_cost_catalog") return [catalogRow];
  if (table === "instant_roof_rates")
    return [
      {
        category: "Metal Roof",
        low_cents: 80000,
        high_cents: 120000,
        enabled: true,
        updated_at: "2026-01-01T00:00:00Z",
      },
    ];
  return [];
}

function chainFor(table: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "in", "neq", "limit"]) {
    chain[method] = () => chain;
  }
  chain["insert"] = () => chain;
  chain["update"] = () => chain;
  chain["upsert"] = () => chain;
  chain["delete"] = () => chain;
  chain["then"] = (resolve: (value: unknown) => void) =>
    resolve({ data: [...rowsFor(table)], error: null });
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => chainFor(table),
    rpc: async () => ({ data: null, error: null }),
  },
}));

// Roof assemblies are company-scoped and stay fully editable; they
// are covered by their own UI tests. Stubbed here so this file stays
// about the catalog surfaces InstantEstimateSettings composes.
vi.mock("@/components/dashboard/RoofAssemblies", () => ({
  RoofAssemblies: () => <div>Roof assemblies</div>,
}));

function renderAsTenant(node: React.ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <PlatformOwnerContext.Provider value={false}>{node}</PlatformOwnerContext.Provider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
});

describe("tenant (non-platform) catalog views are read-only", () => {
  it("cost catalog: prices and history stay readable, every write control hides", async () => {
    renderAsTenant(<CostCatalog />);
    expect(await screen.findByText("Polystick underlayment")).toBeTruthy();
    expect(screen.getByText(/shared platform price catalog/)).toBeTruthy();
    // The read paths still work: price history expands, the watch shows.
    expect(screen.getByRole("button", { name: /price history/i })).toBeTruthy();
    expect(screen.getByText("Supplier price watch")).toBeTruthy();
    // No write affordance anywhere.
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: /delete catalog item/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /new catalog item/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /mark verified/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /record price/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /save price/i })).toBeNull();
  });

  it("materials templates: cards stay readable, add/edit/delete hide", async () => {
    renderAsTenant(<MaterialsTemplates />);
    expect(await screen.findByText("Polystick underlayment")).toBeTruthy();
    expect(screen.getByText(/shared platform catalog, maintained by Roofer Masters/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /add a material/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /edit Polystick underlayment/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /delete Polystick underlayment/i })).toBeNull();
  });

  it("instant rates: values show disabled with no save, assemblies stay present", async () => {
    const { container } = renderAsTenant(<InstantEstimateSettings />);
    expect(await screen.findByText(/platform's installed rates/)).toBeTruthy();
    // The rate cards render once the rates query resolves.
    await waitFor(() => {
      const inputs = [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')];
      expect(inputs.some((input) => input.value === "800")).toBe(true);
    });
    const numberInputs = [...container.querySelectorAll<HTMLInputElement>('input[type="number"]')];
    const minInput = numberInputs.find((input) => input.value === "800");
    expect(minInput).toBeTruthy();
    expect(minInput!.disabled).toBe(true);
    expect(numberInputs.every((input) => input.disabled)).toBe(true);
    expect(screen.queryByRole("button", { name: /^save$/i })).toBeNull();
    // The company-scoped surface on the same page is untouched.
    expect(screen.getByText("Roof assemblies")).toBeTruthy();
  });
});
