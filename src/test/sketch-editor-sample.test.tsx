import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SketchEditor } from "@/components/dashboard/SketchEditor";
import type { DrawingSample, SampleStroke } from "@/lib/drawing-samples";
import type { RoofDrawing } from "@/lib/roof-geometry";

// jsdom's setPointerCapture throws for synthetic pointer ids; real
// browsers accept them (same stub as the alignment suite).
Element.prototype.setPointerCapture = () => {};

// Two gable facets sharing a ridge, geo-referenced (the
// sketch-editor-ui fixture).
const drawing: RoofDrawing = {
  planes: [
    {
      id: "south",
      name: "South slope",
      points: [
        { x: 0, y: 10, z: 0 },
        { x: 40, y: 10, z: 0 },
        { x: 40, y: 16, z: 15 },
        { x: 0, y: 16, z: 15 },
      ],
      edges: ["eave", "rake", "ridge", "rake"],
    },
    {
      id: "north",
      name: "North slope",
      points: [
        { x: 0, y: 16, z: 15 },
        { x: 40, y: 16, z: 15 },
        { x: 40, y: 10, z: 30 },
        { x: 0, y: 10, z: 30 },
      ],
      edges: ["ridge", "rake", "eave", "rake"],
    },
  ],
  penetrations: [],
  waste: 10,
  roof_type: "Shingle Roof",
  notes: "",
  condition: "",
  verified: true,
  geo_reference: {
    addressLatitude: 25.979306,
    addressLongitude: -80.186822,
    originLatitude: 25.979306,
    originLongitude: -80.186822,
  },
};

const savedSample: DrawingSample = {
  id: "sample-1",
  name: "Sample — earlier",
  strokes: [
    {
      id: "saved-1",
      type: "valley",
      tool: "segment",
      points: [
        { x: 5, z: 5 },
        { x: 20, z: 12 },
      ],
    },
  ],
  createdAt: "2026-12-08T12:00:00Z",
};

afterEach(cleanup);

// jsdom has no PointerEvent constructor, so Testing Library's
// pointer events lose clientX — dispatch real MouseEvents with a
// pinned pointerId instead (the house-photo-view pattern).
function pointer(el: Element, type: string, pointerId: number, init: MouseEventInit) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  fireEvent(el, event);
}

function renderWithSamples() {
  const onSave = vi.fn(async (_input: { name: string; strokes: SampleStroke[] }) => {});
  const onDelete = vi.fn(async (_id: string) => {});
  const utils = render(
    <SketchEditor
      drawing={drawing}
      onDone={vi.fn()}
      onCancel={vi.fn()}
      sampleTitle="Test measurement"
      samples={{ items: [savedSample], onSave, onDelete }}
    />,
  );
  return { ...utils, onSave, onDelete };
}

describe("SketchEditor Draw sample mode", () => {
  it("does not offer Draw sample when no samples wiring is provided", () => {
    render(<SketchEditor drawing={drawing} onDone={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Draw sample" })).toBeNull();
  });

  it("draws segment + freehand strokes with picked classes and saves them", async () => {
    const { container, onSave } = renderWithSamples();
    fireEvent.click(screen.getByRole("button", { name: "Draw sample" }));
    expect(screen.getByText("Draw Sample")).toBeTruthy();
    // The picker carries the full vocabulary, step included, and
    // Auto trace is present with its honest framing nearby.
    for (const label of ["Ridge", "Hip", "Valley", "Eave", "Rake", "Step"]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    expect(screen.getByRole("button", { name: "Auto trace" })).toBeTruthy();
    expect(screen.getByText(/Auto trace — check and adjust the lines/)).toBeTruthy();

    const svg = container.querySelector('svg[aria-label^="Roof sketch"]')!;
    // Straight-line step stroke.
    fireEvent.click(screen.getByRole("button", { name: "Straight line" }));
    fireEvent.click(screen.getByRole("button", { name: "Step" }));
    pointer(svg, "pointerdown", 1, { clientX: 100, clientY: 100 });
    pointer(svg, "pointermove", 1, { clientX: 300, clientY: 100 });
    pointer(svg, "pointerup", 1, { clientX: 300, clientY: 100 });
    expect(screen.getByText(/1 stroke · \d+ ft total/)).toBeTruthy();

    // Freehand ridge stroke.
    fireEvent.click(screen.getByRole("button", { name: "Freehand" }));
    fireEvent.click(screen.getByRole("button", { name: "Ridge" }));
    pointer(svg, "pointerdown", 2, { clientX: 100, clientY: 220 });
    pointer(svg, "pointermove", 2, { clientX: 160, clientY: 220 });
    pointer(svg, "pointermove", 2, { clientX: 220, clientY: 226 });
    pointer(svg, "pointermove", 2, { clientX: 280, clientY: 220 });
    pointer(svg, "pointerup", 2, { clientX: 280, clientY: 220 });
    expect(screen.getByText(/2 strokes · \d+ ft total/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Save sample" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const input = onSave.mock.calls[0]![0];
    expect(input.name).toMatch(/^Sample — /);
    expect(input.strokes).toHaveLength(2);
    expect(input.strokes[0]).toMatchObject({ type: "step", tool: "segment" });
    expect(input.strokes[0]!.points).toHaveLength(2);
    expect(input.strokes[1]).toMatchObject({ type: "ridge", tool: "freehand" });
    expect(input.strokes[1]!.points.length).toBeGreaterThanOrEqual(3);
    // After a successful save the draft clears.
    await waitFor(() => expect(screen.getByText(/0 strokes/)).toBeTruthy());
  });

  it("undo removes the last stroke and clear-all asks first", () => {
    const { container } = renderWithSamples();
    fireEvent.click(screen.getByRole("button", { name: "Draw sample" }));
    const svg = container.querySelector('svg[aria-label^="Roof sketch"]')!;
    pointer(svg, "pointerdown", 1, { clientX: 100, clientY: 100 });
    pointer(svg, "pointermove", 1, { clientX: 300, clientY: 100 });
    pointer(svg, "pointerup", 1, { clientX: 300, clientY: 100 });
    expect(screen.getByText(/1 stroke · \d+ ft total/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Undo stroke/ }));
    expect(screen.getByText(/0 strokes/)).toBeTruthy();

    pointer(svg, "pointerdown", 1, { clientX: 100, clientY: 100 });
    pointer(svg, "pointermove", 1, { clientX: 300, clientY: 100 });
    pointer(svg, "pointerup", 1, { clientX: 300, clientY: 100 });
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: /Clear all/ }));
    expect(confirmSpy).toHaveBeenCalled();
    expect(screen.getByText(/1 stroke · \d+ ft total/)).toBeTruthy();
    confirmSpy.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: /Clear all/ }));
    expect(screen.getByText(/0 strokes/)).toBeTruthy();
    confirmSpy.mockRestore();
  });

  it("views a saved sample over the aerial with download actions, and deletes it", async () => {
    const { container, onDelete } = renderWithSamples();
    fireEvent.click(screen.getByRole("button", { name: "Draw sample" }));
    expect(screen.getByText("Sample — earlier")).toBeTruthy();
    const polylinesBefore = container.querySelectorAll("polyline").length;
    fireEvent.click(screen.getByRole("button", { name: /View/ }));
    // The viewed sample renders its strokes and the open-sample
    // chip offers the same downloads as the list item.
    expect(container.querySelectorAll("polyline").length).toBeGreaterThan(polylinesBefore);
    expect(screen.getByText(/sample sketch — not the measured drawing/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /PNG/ }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByRole("button", { name: /Lines/ }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByRole("button", { name: /PDF/ }).length).toBeGreaterThanOrEqual(2);

    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Delete sample Sample — earlier" }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith("sample-1"));
    confirmSpy.mockRestore();
  });
});
