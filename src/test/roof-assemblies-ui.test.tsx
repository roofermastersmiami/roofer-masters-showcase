import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RoofAssemblies } from "@/components/dashboard/RoofAssemblies";

const state = vi.hoisted(() => ({
  assemblies: [] as Array<Record<string, unknown>>,
  catalog: [] as Array<Record<string, unknown>>,
}));

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

const insertMock = vi.hoisted(() => vi.fn(async (_payload: unknown) => ({ error: null })));
const updateMock = vi.hoisted(() => vi.fn((_table: string, _payload: unknown) => undefined));

const catalogEntry = (id: string, system: string, item: string, unit: string) => ({
  id,
  system,
  item,
  description: "",
  category: "materials",
  unit,
  unit_cents: 1000,
  photo_url: null,
});

const item = (id: string, catalogId: string) => ({
  id,
  catalog_id: catalogId,
  qty_kind: "per_square",
  qty_factor: 1,
  edge: null,
  waste: false,
  note: "",
});

function seedState() {
  state.catalog = [
    catalogEntry(
      "ca700000-0000-4000-8000-000000000001",
      "Metal Roof",
      "Metal-roof approved underlayment",
      "roll",
    ),
    catalogEntry(
      "ca700000-0000-4000-8000-000000000002",
      "Metal Roof",
      "Standing seam metal panels",
      "square",
    ),
    catalogEntry(
      "ca700000-0000-4000-8000-000000000003",
      "Tile Roof",
      "Concrete Roof Field Tiles",
      "piece",
    ),
  ];
  state.assemblies = [
    {
      id: "asm-xfr",
      company_id: "co-1",
      name: "Metal — Polyglass XFR",
      system: "Metal Roof",
      description: "Standing-seam metal over Polystick XFR.",
      items: [
        item("item-1", "ca700000-0000-4000-8000-000000000001"),
        item("item-2", "ca700000-0000-4000-8000-000000000002"),
      ],
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
    {
      id: "asm-versa",
      company_id: "co-1",
      name: "Metal — VersaShield + 30 lb felt",
      system: "Metal Roof",
      description: "",
      items: [item("item-1", "ca700000-0000-4000-8000-000000000002")],
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
    {
      id: "asm-tile",
      company_id: "co-1",
      name: "Tile — Polystick",
      system: "Tile Roof",
      description: "",
      items: [item("item-1", "ca700000-0000-4000-8000-000000000003")],
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
  ];
}

vi.mock("@/integrations/supabase/client", () => {
  const tables: Record<string, () => Array<Record<string, unknown>>> = {
    roof_assemblies: () => state.assemblies,
    roof_cost_catalog: () => state.catalog,
    crm_company_memberships: () => [{ company_id: "co-1", role: "owner" }],
  };
  const makeBuilder = (table: string): Record<string, unknown> => {
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: () => builder,
      order: () => builder,
      insert: (payload: unknown) => insertMock(payload),
      update: (payload: unknown) => {
        updateMock(table, payload);
        return builder;
      },
      delete: () => builder,
      then: (resolve: (value: { data: unknown; error: null }) => void) =>
        resolve({ data: tables[table]?.() ?? [], error: null }),
    };
    return builder;
  };
  return {
    supabase: {
      auth: { getUser: async () => ({ data: { user: { id: "user-1" } } }) },
      from: (table: string) => makeBuilder(table),
    },
  };
});

function renderAssemblies() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <RoofAssemblies />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  insertMock.mockClear();
  updateMock.mockClear();
});

describe("RoofAssemblies settings", () => {
  it("opens on the Metal tab with resolved material names and prices", async () => {
    seedState();
    renderAssemblies();
    expect(await screen.findByText("Metal — Polyglass XFR")).toBeTruthy();
    expect(screen.getByText("Metal — VersaShield + 30 lb felt")).toBeTruthy();
    expect(screen.getByText("Metal-roof approved underlayment")).toBeTruthy();
    // Both metal assemblies list the panels in their covering stack.
    expect(screen.getAllByText("Standing seam metal panels").length).toBe(2);
    expect(screen.queryByText("Tile — Polystick")).toBeNull();
    expect(screen.getByRole("tab", { name: /metal/i }).textContent).toContain("2");
    expect(screen.getByRole("tab", { name: /tile/i }).textContent).toContain("1");
  }, 30000);

  it("switching tabs shows only that system's assemblies", async () => {
    seedState();
    renderAssemblies();
    await screen.findByText("Metal — Polyglass XFR");
    fireEvent.mouseDown(screen.getByRole("tab", { name: /tile/i }));
    expect(await screen.findByText("Tile — Polystick")).toBeTruthy();
    expect(screen.getByText("Concrete Roof Field Tiles")).toBeTruthy();
    expect(screen.queryByText("Metal — Polyglass XFR")).toBeNull();
  }, 30000);

  it("saves an edited assembly name through the update path", async () => {
    seedState();
    renderAssemblies();
    await screen.findByText("Metal — Polyglass XFR");
    fireEvent.click(screen.getByLabelText("Edit Metal — Polyglass XFR"));
    const nameInput = (await screen.findByDisplayValue(
      "Metal — Polyglass XFR",
    )) as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "Metal — XFR (revised)" } });
    fireEvent.click(screen.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(updateMock).toHaveBeenCalled());
    const payload = updateMock.mock.calls[0]?.[1] as { name: string };
    expect(payload.name).toBe("Metal — XFR (revised)");
  }, 30000);

  it("creates all eight starter assemblies from the empty state", async () => {
    seedState();
    state.assemblies = [];
    // A catalog rich enough for every seed item to resolve is not needed:
    // starters are created per assembly even when a line is dropped.
    renderAssemblies();
    const button = await screen.findByRole("button", { name: /create starter assemblies/i });
    fireEvent.click(button);
    await waitFor(() => expect(insertMock).toHaveBeenCalled());
    const payload = insertMock.mock.calls[0]?.[0] as unknown as Array<{ name: string }>;
    expect(payload.map((row) => row.name)).toEqual([
      "Metal — Polyglass XFR",
      "Metal — VersaShield + 30 lb felt",
      "Tile — Polystick",
      "Tile — Base sheet + cap sheet",
      "Shingle — Peel-and-stick (Polystick)",
      "Shingle — Synthetic",
      "TPO — Mechanically attached",
      "Flat — Torch",
    ]);
  }, 30000);
});
