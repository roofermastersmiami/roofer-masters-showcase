import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CostCatalog } from "@/components/dashboard/CostCatalog";
import { PlatformOwnerContext } from "@/components/dashboard/platform-owner-context";

const catalogRows = [
  {
    id: "m1",
    system: "Metal Roof",
    item: "Metal underlayment",
    description: "Self-adhered underlayment for metal roofs.",
    category: "underlayment",
    unit: "roll",
    unit_cents: 18900,
    photo_url: "/materials/xfr-underlayment.jpg",
    created_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "m2",
    system: "Metal Roof",
    item: "Standing seam panels",
    description: null,
    category: "materials",
    unit: "square",
    unit_cents: 47500,
    photo_url: null,
    created_at: "2026-01-01T00:00:00Z",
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
    created_at: "2026-01-01T00:00:00Z",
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
    created_at: "2026-01-01T00:00:00Z",
  },
];

const insertMock = vi.fn(async () => ({ error: null }));
const updateMock = vi.fn().mockReturnThis();
let mockRows = catalogRows;

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      order: vi.fn(async () => ({ data: mockRows, error: null })),
      insert: insertMock,
      update: updateMock,
      eq: vi.fn(async () => ({ error: null })),
      delete: vi.fn().mockReturnThis(),
    })),
  },
}));

function renderCatalog() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // These tests exercise the platform owner's editor (Stage BV:
  // catalog writes are platform-gated), so render as the platform
  // company; the read-only tenant view has its own test file.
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
  insertMock.mockClear();
  updateMock.mockClear();
  mockRows = catalogRows;
});

describe("CostCatalog system tabs", () => {
  it("opens on the Metal tab showing only metal prices", async () => {
    renderCatalog();
    expect(await screen.findByText("Metal underlayment")).toBeTruthy();
    expect(screen.getByText("Standing seam panels")).toBeTruthy();
    expect(screen.queryByText("Concrete roof tile")).toBeNull();
    expect(screen.queryByText("Architectural shingles")).toBeNull();
    const metalTab = screen.getByRole("tab", { name: /metal/i });
    expect(metalTab.getAttribute("data-state")).toBe("active");
  }, 60000);

  it("labels every system tab with its price count", async () => {
    renderCatalog();
    await screen.findByText("Metal underlayment");
    expect(screen.getByRole("tab", { name: /metal/i }).textContent).toContain("2");
    expect(screen.getByRole("tab", { name: /tile/i }).textContent).toContain("1");
    expect(screen.getByRole("tab", { name: /shingle/i }).textContent).toContain("1");
    expect(screen.getByRole("tab", { name: /tpo/i }).textContent).toContain("0");
    expect(screen.getByRole("tab", { name: /flat/i }).textContent).toContain("0");
  }, 60000);

  it("switching tabs shows only that system's prices", async () => {
    renderCatalog();
    await screen.findByText("Metal underlayment");
    fireEvent.mouseDown(screen.getByRole("tab", { name: /tile/i }));
    expect(await screen.findByText("Concrete roof tile")).toBeTruthy();
    expect(screen.queryByText("Metal underlayment")).toBeNull();
    expect(screen.queryByText("Architectural shingles")).toBeNull();
    fireEvent.mouseDown(screen.getByRole("tab", { name: /shingle/i }));
    expect(await screen.findByText("Architectural shingles")).toBeTruthy();
    expect(screen.queryByText("Concrete roof tile")).toBeNull();
  });

  it("surfaces a price whose system matches no tab instead of hiding it", async () => {
    mockRows = [
      ...catalogRows,
      {
        id: "x1",
        system: "metal",
        item: "Mystery panels",
        description: null,
        category: "materials",
        unit: "square",
        unit_cents: 50000,
        photo_url: null,
        created_at: "2026-01-01T00:00:00Z",
      },
    ];
    renderCatalog();
    expect(await screen.findByText("Prices with an unrecognized roof system")).toBeTruthy();
    expect(screen.getByText("Mystery panels")).toBeTruthy();
    expect(screen.getByText(/recorded as “metal”/)).toBeTruthy();
    // The orphan is not silently counted into any system tab.
    expect(screen.getByRole("tab", { name: /metal/i }).textContent).toContain("2");
  });

  it("renders the material photo, or a placeholder when there is none", async () => {
    const { container } = renderCatalog();
    await screen.findByText("Metal underlayment");
    const photo = screen.getByAltText("Metal underlayment") as HTMLImageElement;
    expect(photo.getAttribute("src")).toBe("/materials/xfr-underlayment.jpg");
    expect(screen.queryByAltText("Standing seam panels")).toBeNull();
    expect(container.querySelector(".lucide-image-off")).not.toBeNull();
  });

  it("shows the material description under the item name", async () => {
    renderCatalog();
    expect(await screen.findByText("Self-adhered underlayment for metal roofs.")).toBeTruthy();
  });

  it("editing a price keeps its description and photo unless changed", async () => {
    renderCatalog();
    await screen.findByText("Metal underlayment");
    const editButton = screen.getAllByRole("button", { name: /^edit$/i })[0];
    if (!editButton) throw new Error("Edit button not found");
    fireEvent.click(editButton);
    const description = screen.getByLabelText(/description/i) as HTMLTextAreaElement;
    const photoUrl = screen.getByLabelText(/photo url/i) as HTMLInputElement;
    expect(description.value).toBe("Self-adhered underlayment for metal roofs.");
    expect(photoUrl.value).toBe("/materials/xfr-underlayment.jpg");
    fireEvent.click(screen.getByRole("button", { name: /update price/i }));
    await waitFor(() =>
      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          item: "Metal underlayment",
          description: "Self-adhered underlayment for metal roofs.",
          photo_url: "/materials/xfr-underlayment.jpg",
          unit_cents: 18900,
        }),
      ),
    );
  }, 60000);
});
