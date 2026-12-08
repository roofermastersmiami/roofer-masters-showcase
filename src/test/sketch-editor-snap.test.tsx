import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SketchEditor } from "@/components/dashboard/SketchEditor";
import type { RoofDrawing } from "@/lib/roof-geometry";

// RoofSnap-workspace rebuild: snapping to existing geometry, Step /
// Wall line types, and touch-sized handles. Same test rig as
// sketch-editor-line.test.tsx: a non-geo 40x30 facet at 10ft
// elevation, fit scale 640·0.72/40 = 11.52 px/ft, canvas centre
// (480, 320), so the facet corners project to (249.6, 147.2),
// (710.4, 147.2), (710.4, 492.8), (249.6, 492.8).
const drawing: RoofDrawing = {
  planes: [
    {
      id: "main",
      name: "Main",
      points: [
        { x: 0, y: 10, z: 0 },
        { x: 40, y: 10, z: 0 },
        { x: 40, y: 10, z: 30 },
        { x: 0, y: 10, z: 30 },
      ],
      edges: ["eave", "rake", "eave", "rake"],
    },
  ],
  penetrations: [],
  waste: 10,
  roof_type: "Shingle Roof",
  notes: "",
  condition: "",
  verified: true,
};

// Same drawing plus a standalone ridge line across the middle —
// its ends are snap targets for a dragged facet corner.
const drawingWithLine: RoofDrawing = {
  ...drawing,
  sketch_lines: [
    {
      id: "line-1",
      type: "ridge",
      a: { x: 20, y: 10, z: 15 },
      b: { x: 30, y: 10, z: 15 },
    },
  ],
};

function pointer(el: Element, type: string, init: MouseEventInit) {
  fireEvent(el, new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
}

Element.prototype.setPointerCapture = () => {};
Element.prototype.releasePointerCapture = () => {};

afterEach(cleanup);

function renderEditor(next: RoofDrawing = drawing) {
  const onDone = vi.fn();
  const onCancel = vi.fn();
  const utils = render(<SketchEditor drawing={next} onDone={onDone} onCancel={onCancel} />);
  return { ...utils, onDone, onCancel };
}

function canvas(container: HTMLElement) {
  const svg = container.querySelector('svg[aria-label^="Roof sketch"]');
  if (!svg) throw new Error("editor canvas svg not found");
  return svg;
}

function canvasClick(container: HTMLElement, x: number, y: number) {
  const svg = canvas(container);
  pointer(svg, "pointerdown", { clientX: x, clientY: y });
  pointer(svg, "pointerup", { clientX: x, clientY: y });
}

/** The visible green handle (the 40px touch target is the canvas
 * nearest-handle hit-test now, not a twin circle). */
function greenHandles(container: HTMLElement) {
  return [...container.querySelectorAll("circle")].filter(
    (circle) => circle.getAttribute("fill") === "#22C55E" && circle.getAttribute("r") === "5.5",
  );
}

function handleAt(container: HTMLElement, px: number, py: number) {
  const handle = greenHandles(container).find(
    (circle) =>
      Math.abs(Number(circle.getAttribute("cx")) - px) < 1 &&
      Math.abs(Number(circle.getAttribute("cy")) - py) < 1,
  );
  if (!handle) throw new Error(`no green handle at (${px}, ${py})`);
  return handle;
}

describe("snapping to existing geometry", () => {
  it("a draw click near a facet corner lands exactly on the corner", () => {
    const { container, onDone } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Draw" }));
    // 7.6px from the (0,0) corner at (249.6,147.2): inside the 14px
    // snap radius, so the first draft point is the corner itself.
    canvasClick(container, 255, 152);
    canvasClick(container, 595, 205);
    expect(screen.getByText("Label this line")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ridge" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const [next] = onDone.mock.calls[0] as [RoofDrawing, boolean];
    expect(next.sketch_lines?.[0]?.a.x).toBeCloseTo(0, 4);
    expect(next.sketch_lines?.[0]?.a.z).toBeCloseTo(0, 4);
    expect(next.sketch_lines?.[0]?.a.y).toBe(10);
  });

  it("hovering in Draw mode previews the snap with the yellow ring", () => {
    const { container } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Draw" }));
    const svg = canvas(container);
    expect(container.querySelector('circle[stroke="#FACC15"]')).toBeNull();
    pointer(svg, "pointermove", { clientX: 255, clientY: 152 });
    const ring = container.querySelector('circle[stroke="#FACC15"]');
    expect(ring).toBeTruthy();
    expect(Number(ring?.getAttribute("cx"))).toBeCloseTo(249.6, 0);
    expect(Number(ring?.getAttribute("cy"))).toBeCloseTo(147.2, 0);
    // Moving away clears the ring.
    pointer(svg, "pointermove", { clientX: 480, clientY: 320 });
    expect(container.querySelector('circle[stroke="#FACC15"]')).toBeNull();
  });

  it("a dragged facet corner snaps exactly onto a line end", () => {
    const { container, onDone } = renderEditor(drawingWithLine);
    const svg = canvas(container);
    // Corner (0,30) sits at (249.6,492.8); the line's a-end (20,15)
    // sits at (480,320). Drop 6px short of it: inside the radius.
    const handle = handleAt(container, 249.6, 492.8);
    pointer(handle, "pointerdown", { clientX: 250, clientY: 493 });
    pointer(svg, "pointermove", { clientX: 474, clientY: 314 });
    pointer(svg, "pointerup", { clientX: 474, clientY: 314 });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const [next] = onDone.mock.calls[0] as [RoofDrawing, boolean];
    expect(next.planes[0]?.points[3]?.x).toBeCloseTo(20, 4);
    expect(next.planes[0]?.points[3]?.z).toBeCloseTo(15, 4);
    expect(next.planes[0]?.points[3]?.y).toBe(10);
  });

  it("dragging a whole line snaps its end onto a facet edge", () => {
    const { container, onDone } = renderEditor(drawingWithLine);
    const svg = canvas(container);
    // The ridge line runs (20,15)→(30,15), on screen (480,320)→
    // (595.2,320). Drag its body straight up so end a lands 5.8px
    // short of the top facet edge (z=0, screen y=147.2): inside the
    // 14px radius, so the whole line snaps up onto the edge — both
    // ends at z=0, length still 10 ft, direction unchanged.
    const hit = [...container.querySelectorAll("line")].find(
      (line) =>
        line.getAttribute("stroke") === "transparent" &&
        Math.abs(Number(line.getAttribute("y1")) - 320) < 1 &&
        Math.abs(Number(line.getAttribute("x1")) - 480) < 1,
    );
    if (!hit) throw new Error("line body hit target not found");
    pointer(hit, "pointerdown", { clientX: 537, clientY: 320 });
    pointer(svg, "pointermove", { clientX: 537, clientY: 153 });
    pointer(svg, "pointerup", { clientX: 537, clientY: 153 });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const [next] = onDone.mock.calls[0] as [RoofDrawing, boolean];
    const line = next.sketch_lines?.[0];
    expect(line?.a.x).toBeCloseTo(20, 4);
    expect(line?.a.z).toBeCloseTo(0, 4);
    expect(line?.b.x).toBeCloseTo(30, 4);
    expect(line?.b.z).toBeCloseTo(0, 4);
    expect(line!.b.x - line!.a.x).toBeCloseTo(10, 4);
  });

  it("a dragged corner does not snap onto its own facet", () => {
    const { container, onDone } = renderEditor();
    const svg = canvas(container);
    // Drag corner (0,30) toward the opposite corner (40,0) at
    // (710.4,147.2) — same facet, so no snap: the corner lands
    // where it was dropped, not on the opposite corner.
    const handle = handleAt(container, 249.6, 492.8);
    pointer(handle, "pointerdown", { clientX: 250, clientY: 493 });
    pointer(svg, "pointermove", { clientX: 704, clientY: 153 });
    pointer(svg, "pointerup", { clientX: 704, clientY: 153 });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const [next] = onDone.mock.calls[0] as [RoofDrawing, boolean];
    const moved = next.planes[0]?.points[3];
    expect(moved?.x).not.toBeCloseTo(40, 4);
    expect(moved?.z).not.toBeCloseTo(0, 4);
  });
});

describe("Step and Wall line types (RoofSnap labels)", () => {
  it("the type picker offers Step and Wall, and a Step line saves", () => {
    const { container, onDone } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Draw" }));
    canvasClick(container, 365, 205);
    canvasClick(container, 595, 205);
    expect(screen.getByText("Label this line")).toBeTruthy();
    for (const label of ["Step", "Wall"]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("button", { name: "Step" }));
    expect(screen.getByText(/Line · 20.0ft · Step/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const [next] = onDone.mock.calls[0] as [RoofDrawing, boolean];
    expect(next.sketch_lines?.[0]?.type).toBe("step");
  });

  it("Edge Actions re-types a facet edge to Wall", () => {
    const { container, onDone } = renderEditor();
    const svg = canvas(container);
    // Click the middle of the bottom edge (eave, z=30) to select it.
    pointer(svg, "pointerdown", { clientX: 480, clientY: 493 });
    pointer(svg, "pointerup", { clientX: 480, clientY: 493 });
    expect(screen.getByText(/Edge 3 · Main ·/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Wall" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const [next] = onDone.mock.calls[0] as [RoofDrawing, boolean];
    expect(next.planes[0]?.edges[2]).toBe("wall");
  });
});

describe("touch-sized handles and hover feedback", () => {
  it("a press near a corner handle starts its drag (40px touch target)", () => {
    const { container, onDone } = renderEditor();
    // Press on the canvas 15.4px from the (0,0) corner at
    // (249.6,147.2): outside the 5.5px dot, inside the 20px
    // canvas hit-test radius — the nearest handle's drag starts,
    // and the corner lands exactly under the pointer on the move.
    const svg = canvas(container);
    pointer(svg, "pointerdown", { clientX: 265, clientY: 147 });
    pointer(svg, "pointermove", { clientX: 300, clientY: 200 });
    pointer(svg, "pointerup", { clientX: 300, clientY: 200 });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const [next] = onDone.mock.calls[0] as [RoofDrawing, boolean];
    expect(next.planes[0]?.points[0]?.x).toBeCloseTo(4.375, 1);
    expect(next.planes[0]?.points[0]?.z).toBeCloseTo(4.583, 1);
    expect(next.planes[0]?.points[0]?.y).toBe(10);
  });

  it("hovering a handle lights it up, and a drag grows it", () => {
    const { container } = renderEditor();
    const handle = handleAt(container, 249.6, 147.2);
    // Hover lives on the visible handle itself now (the touch
    // target is the canvas hit-test, not a twin circle).
    fireEvent.pointerEnter(handle);
    // The handle lights up: bigger, brighter.
    const lit = [...container.querySelectorAll("circle")].find(
      (circle) =>
        Number(circle.getAttribute("cx")) === Number(handle.getAttribute("cx")) &&
        Number(circle.getAttribute("cy")) === Number(handle.getAttribute("cy")) &&
        circle.getAttribute("fill") === "#4ADE80",
    );
    expect(lit?.getAttribute("r")).toBe("7.5");
    fireEvent.pointerLeave(handle);
    expect(handleAt(container, 249.6, 147.2).getAttribute("r")).toBe("5.5");
    // Pressing the handle starts its drag: the active handle grows.
    pointer(handle, "pointerdown", { clientX: 250, clientY: 147 });
    const active = [...container.querySelectorAll("circle")].find(
      (circle) =>
        Number(circle.getAttribute("cx")) === Number(handle.getAttribute("cx")) &&
        Number(circle.getAttribute("cy")) === Number(handle.getAttribute("cy")) &&
        circle.getAttribute("fill") === "#16A34A",
    );
    expect(active?.getAttribute("r")).toBe("8.5");
    pointer(canvas(container), "pointerup", { clientX: 250, clientY: 147 });
    expect(handleAt(container, 249.6, 147.2).getAttribute("r")).toBe("5.5");
  });
});
