import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MaterialsTemplates } from "@/components/dashboard/MaterialsTemplates";
import { PlatformOwnerContext } from "@/components/dashboard/platform-owner-context";

const catalogRows = [
  {
    id: "m1",
    system: "Metal Roof",
    item: "Metal underlayment",
    description: "Underlayment for metal roofs.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 18900,
    photo_url: "/materials/xfr-underlayment.jpg",
  },
  {
    id: "m2",
    system: "Metal Roof",
    item: "Standing seam panels",
    description: "Panels for metal roofs.",
    category: "materials",
    unit: "square",
    unit_cents: 47500,
    photo_url: "/materials/metal-panels.jpg",
  },
  {
    id: "t1",
    system: "Tile Roof",
    item: "Concrete roof tile",
    description: "Tile for tile roofs.",
    category: "materials",
    unit: "square",
    unit_cents: 32000,
    photo_url: "/materials/concrete-tiles.jpg",
  },
  {
    id: "s1",
    system: "Shingle Roof",
    item: "Architectural shingles",
    description: "Shingles for shingle roofs.",
    category: "materials",
    unit: "bundle",
    unit_cents: 4200,
    photo_url: "/materials/shingles-bundle.jpg",
  },
];

const insertMock = vi.fn(async () => ({ error: null }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      order: vi.fn(async () => ({ data: catalogRows, error: null })),
      insert: insertMock,
      update: vi.fn().mockReturnThis(),
      eq: vi.fn(async () => ({ error: null })),
      delete: vi.fn().mockReturnThis(),
    })),
  },
}));

function renderTemplates() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // Platform owner's editor (see cost-catalog.test.tsx).
  return render(
    <QueryClientProvider client={queryClient}>
      <PlatformOwnerContext.Provider value={true}>
        <MaterialsTemplates />
      </PlatformOwnerContext.Provider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  insertMock.mockClear();
});

describe("MaterialsTemplates system tabs", () => {
  it("opens on the Metal tab showing only metal materials", async () => {
    renderTemplates();
    expect(await screen.findByText("Metal underlayment")).toBeTruthy();
    expect(screen.getByText("Standing seam panels")).toBeTruthy();
    expect(screen.queryByText("Concrete roof tile")).toBeNull();
    expect(screen.queryByText("Architectural shingles")).toBeNull();
    const metalTab = screen.getByRole("tab", { name: /metal/i });
    expect(metalTab.getAttribute("data-state")).toBe("active");
  });

  it("labels every system tab with its material count", async () => {
    renderTemplates();
    await screen.findByText("Metal underlayment");
    expect(screen.getByRole("tab", { name: /metal/i }).textContent).toContain("2");
    expect(screen.getByRole("tab", { name: /tile/i }).textContent).toContain("1");
    expect(screen.getByRole("tab", { name: /shingle/i }).textContent).toContain("1");
    expect(screen.getByRole("tab", { name: /tpo/i }).textContent).toContain("0");
    expect(screen.getByRole("tab", { name: /flat/i }).textContent).toContain("0");
  });

  it("switching tabs shows only that system's materials", async () => {
    renderTemplates();
    await screen.findByText("Metal underlayment");
    fireEvent.mouseDown(screen.getByRole("tab", { name: /tile/i }));
    expect(await screen.findByText("Concrete roof tile")).toBeTruthy();
    expect(screen.queryByText("Metal underlayment")).toBeNull();
    expect(screen.queryByText("Architectural shingles")).toBeNull();
    fireEvent.mouseDown(screen.getByRole("tab", { name: /shingle/i }));
    expect(await screen.findByText("Architectural shingles")).toBeTruthy();
    expect(screen.queryByText("Concrete roof tile")).toBeNull();
  });

  it("adding a material from a system tab files it under that system", async () => {
    renderTemplates();
    await screen.findByText("Metal underlayment");
    fireEvent.mouseDown(screen.getByRole("tab", { name: /tile/i }));
    await screen.findByText("Concrete roof tile");
    fireEvent.click(screen.getByRole("button", { name: /add a material/i }));
    fireEvent.change(screen.getByLabelText(/material name/i), {
      target: { value: "Tile ridge caps" },
    });
    fireEvent.change(screen.getByLabelText(/price per unit/i), { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: /^add material$/i }));
    await waitFor(() =>
      expect(insertMock).toHaveBeenCalledWith(
        expect.objectContaining({ system: "Tile Roof", item: "Tile ridge caps" }),
      ),
    );
  });
});
