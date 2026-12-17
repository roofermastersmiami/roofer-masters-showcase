import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CostCatalog } from "@/components/dashboard/CostCatalog";
import { PlatformOwnerContext } from "@/components/dashboard/platform-owner-context";

// Mutable per-test database state behind the supabase mock.
const state = {
  catalog: [] as Record<string, unknown>[],
  history: [] as Record<string, unknown>[],
  catalogUpdates: [] as Record<string, unknown>[],
  rpcCalls: [] as { fn: string; args: Record<string, unknown> }[],
};

function rowsFor(table: string): Record<string, unknown>[] {
  if (table === "roof_cost_catalog") return state.catalog;
  if (table === "roof_cost_catalog_price_history") return state.history;
  return [];
}

function chainFor(table: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "in", "neq", "limit"]) {
    chain[method] = () => chain;
  }
  chain["insert"] = () => chain;
  chain["update"] = (value: Record<string, unknown>) => {
    if (table === "roof_cost_catalog") state.catalogUpdates.push(value);
    return chain;
  };
  chain["delete"] = () => chain;
  chain["then"] = (resolve: (value: unknown) => void) =>
    resolve({ data: [...rowsFor(table)], error: null });
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => chainFor(table),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ fn, args });
      return { data: "entry-1", error: null };
    },
  },
}));

const recent = new Date(Date.now() - 5 * 86_400_000).toISOString();
const older = new Date(Date.now() - 40 * 86_400_000).toISOString();

function seed() {
  state.catalog = [
    {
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
    },
    {
      id: "b",
      system: "Metal Roof",
      item: "Standing seam panels",
      description: null,
      category: "materials",
      unit: "square",
      unit_cents: 45000,
      photo_url: null,
      price_verified_at: recent,
      created_at: "2026-01-01T00:00:00Z",
    },
  ];
  state.history = [
    {
      id: "b2",
      catalog_item_id: "b",
      unit_cents: 45000,
      source: "Metal Mart quote",
      entered_by: "owner-1",
      recorded_at: recent,
    },
    {
      id: "b1",
      catalog_item_id: "b",
      unit_cents: 47500,
      source: "",
      entered_by: "owner-1",
      recorded_at: older,
    },
  ];
  state.catalogUpdates = [];
  state.rpcCalls = [];
}

function renderCatalog() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Platform owner's editor (see cost-catalog.test.tsx).
  return render(
    <QueryClientProvider client={queryClient}>
      <PlatformOwnerContext.Provider value={true}>
        <CostCatalog />
      </PlatformOwnerContext.Provider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  seed();
});
seed();

describe("Supplier price watch", () => {
  it("shows the watch summary, the flagged price change and the unverified price", async () => {
    renderCatalog();
    expect(await screen.findByText("Supplier price watch")).toBeTruthy();
    expect(screen.getByText(/1 never checked against an invoice/)).toBeTruthy();
    // B dropped 47500 → 45000 (−5.3%) on the last check: flagged in the
    // changes list and as the row's last-check badge.
    expect(screen.getByText(/Standing seam panels \(Metal Roof\):/)).toBeTruthy();
    expect(screen.getAllByText(/-5\.3%/)).toHaveLength(2);
    // A has never been checked: it is listed for verification and badged in the table.
    expect(screen.getByText(/Polystick underlayment — Metal Roof/)).toBeTruthy();
    expect(screen.getByText("Not verified")).toBeTruthy();
  });

  it("marks a price verified through the catalog row", async () => {
    renderCatalog();
    await screen.findByText("Supplier price watch");
    fireEvent.click(screen.getByRole("button", { name: /mark verified/i }));
    await waitFor(() => expect(state.catalogUpdates).toHaveLength(1));
    expect(typeof state.catalogUpdates[0]?.["price_verified_at"]).toBe("string");
  });

  it("records a checked price through the RPC with supplier and amount", async () => {
    renderCatalog();
    await screen.findByText("Supplier price watch");
    fireEvent.click(
      screen.getByRole("button", { name: /price history for standing seam panels/i }),
    );
    const price = (await screen.findByLabelText(/checked price/i)) as HTMLInputElement;
    fireEvent.change(price, { target: { value: "440" } });
    fireEvent.change(screen.getByLabelText(/supplier \/ source/i), {
      target: { value: "ABC Supply" },
    });
    const form = price.closest("form");
    if (!form) throw new Error("Record price form not found");
    fireEvent.click(within(form).getByRole("button", { name: /record price/i }));
    await waitFor(() => expect(state.rpcCalls).toHaveLength(1));
    expect(state.rpcCalls[0]?.fn).toBe("record_catalog_price");
    expect(state.rpcCalls[0]?.args).toMatchObject({
      p_item_id: "b",
      p_unit_cents: 44000,
      p_source: "ABC Supply",
      p_mark_verified: false,
    });
  });
});
