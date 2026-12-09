import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SketchEditor } from "@/components/dashboard/SketchEditor";
import type { RoofDrawing } from "@/lib/roof-geometry";

// Fredy's exact failing action, replayed: draw ONE line for a Ridge
// (two clicks) and label it Ridge. The editor used to have no way to
// do this — a facet needs ≥3 corners, so two clicks left a draft
// that could never be finished or labelled.
//
// Non-geo drawing: one flat 40x30 facet at 10ft elevation. Screen
// coordinates are derived from the rendered facet polygon (the
// canvas size in jsdom is whatever layout gives it) and are always
// integers: MouseEvent clientX/clientY are WebIDL longs, so a
// fractional click coordinate is silently truncated.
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

// jsdom has no PointerEvent constructor and RTL's fireEvent drops
// clientX; dispatch MouseEvents under the pointer type names (same
// quirk the rotation/keyboard editor tests work around).
function pointer(el: Element, type: string, init: MouseEventInit) {
  fireEvent(el, new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
}

// jsdom's setPointerCapture throws for synthetic pointer ids; real
// browsers accept the capture the editor requests on pointerdown.
Element.prototype.setPointerCapture = () => {};
Element.prototype.releasePointerCapture = () => {};

afterEach(cleanup);

function renderEditor() {
  const onDone = vi.fn();
  const onCancel = vi.fn();
  const utils = render(<SketchEditor drawing={drawing} onDone={onDone} onCancel={onCancel} />);
  return { ...utils, onDone, onCancel };
}

function canvas(container: HTMLElement) {
  const svg = container.querySelector('svg[aria-label^="Roof sketch"]');
  if (!svg) throw new Error("editor canvas svg not found");
  return svg;
}

/**
 * Screen mapping from the rendered facet polygon: its corners are
 * the projected (0,0), (40,0), (40,30), (0,30) in drawing feet, so
 * the px/ft scale and origin fall straight out of it.
 */
function screenMap(container: HTMLElement) {
  const polygon = canvas(container).querySelector("polygon");
  if (!polygon) throw new Error("facet polygon not found");
  const pts = (polygon.getAttribute("points") ?? "")
    .trim()
    .split(/\s+/)
    .map((pair) => {
      const [x, y] = pair.split(",").map(Number);
      return { px: x ?? 0, py: y ?? 0 };
    });
  if (pts.length < 4) throw new Error("facet polygon has too few points");
  const origin = pts[0]!;
  const scaleX = (pts[1]!.px - pts[0]!.px) / 40;
  const scaleZ = (pts[2]!.py - pts[1]!.py) / 30;
  return {
    scaleX,
    scaleZ,
    /** Drawing feet under an integer screen point. */
    fromScreen: (px: number, py: number) => ({
      x: (px - origin.px) / scaleX,
      z: (py - origin.py) / scaleZ,
    }),
    centroid: {
      px: Math.round(pts.reduce((sum, p) => sum + p.px, 0) / pts.length),
      py: Math.round(pts.reduce((sum, p) => sum + p.py, 0) / pts.length),
    },
  };
}

/** Click the canvas once (pointerdown + pointerup, no move). */
function canvasClick(container: HTMLElement, x: number, y: number) {
  const svg = canvas(container);
  pointer(svg, "pointerdown", { clientX: x, clientY: y });
  pointer(svg, "pointerup", { clientX: x, clientY: y });
}

/** The ridge line's two clicks, in integer screen coordinates. */
const LINE_A = { px: 365, py: 205 };
const LINE_B = { px: 595, py: 205 };

/** Draw the two-click ridge line; the type picker must appear. The
 * screen map is read AFTER the Draw click: the canvas size settles
 * once after mount (ResizeObserver), so coordinates derived before
 * the first interaction go stale. */
function drawTwoPointLine(container: HTMLElement) {
  fireEvent.click(screen.getByRole("button", { name: "Draw" }));
  const map = screenMap(container);
  canvasClick(container, LINE_A.px, LINE_A.py);
  canvasClick(container, LINE_B.px, LINE_B.py);
  expect(screen.getByText("Label this line")).toBeTruthy();
  return map;
}

describe("two-point line labelling (Fredy's ridge line)", () => {
  it("draw line → pick Ridge → Done saves the line as a Ridge", () => {
    const { container, onDone } = renderEditor();
    const map = drawTwoPointLine(container);
    // Ridge leads the picker; every edge type is offered.
    for (const label of [
      "Ridge",
      "Hip",
      "Valley",
      "Eave",
      "Rake",
      "Step",
      "Wall",
      "Pitch Change",
    ]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("button", { name: "Ridge" }));
    // Saved and selected in Edges mode, with its live length
    // (230px ≈ 20.0ft at the rendered scale).
    expect(screen.getByText(/Line · 20.0ft/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onDone).toHaveBeenCalledTimes(1);
    const [next, changed] = onDone.mock.calls[0] as [RoofDrawing, boolean];
    expect(changed).toBe(true);
    expect(next.sketch_lines).toHaveLength(1);
    expect(next.sketch_lines?.[0]?.type).toBe("ridge");
    const expectedA = map.fromScreen(LINE_A.px, LINE_A.py);
    const expectedB = map.fromScreen(LINE_B.px, LINE_B.py);
    expect(next.sketch_lines?.[0]?.a.x).toBeCloseTo(expectedA.x, 4);
    expect(next.sketch_lines?.[0]?.a.z).toBeCloseTo(expectedA.z, 4);
    expect(next.sketch_lines?.[0]?.a.y).toBe(10);
    expect(next.sketch_lines?.[0]?.b.x).toBeCloseTo(expectedB.x, 4);
    expect(next.sketch_lines?.[0]?.b.z).toBeCloseTo(expectedB.z, 4);
    // The facet underneath is untouched.
    expect(next.planes).toEqual(drawing.planes);
  });

  it("a third click keeps drawing a facet instead of a line", () => {
    const { container } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Draw" }));
    const map = screenMap(container);
    canvasClick(container, LINE_A.px, LINE_A.py);
    canvasClick(container, LINE_B.px, LINE_B.py);
    expect(screen.getByText("Label this line")).toBeTruthy();
    canvasClick(container, map.centroid.px, map.centroid.py);
    expect(screen.queryByText("Label this line")).toBeNull();
    expect(
      (screen.getByRole("button", { name: "Finish facet" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("retypes the line in Edge Actions and deletes it with the Delete key", () => {
    const { container, onDone } = renderEditor();
    drawTwoPointLine(container);
    fireEvent.click(screen.getByRole("button", { name: "Ridge" }));
    fireEvent.click(screen.getByRole("button", { name: "Valley" }));
    expect(screen.getByText(/Line · 20.0ft · Valley/)).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "Delete" });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const [next] = onDone.mock.calls[0] as [RoofDrawing, boolean];
    expect(next.sketch_lines).toHaveLength(0);
    expect(next.planes).toEqual(drawing.planes);
  });

  it("dragging a green end moves only that end (live preview, no deselect)", () => {
    const { container, onDone } = renderEditor();
    const map = drawTwoPointLine(container);
    fireEvent.click(screen.getByRole("button", { name: "Ridge" }));
    const svg = canvas(container);
    const end = [...container.querySelectorAll("circle")].find(
      (circle) =>
        Math.abs(Number(circle.getAttribute("cx")) - LINE_A.px) < 1 &&
        Math.abs(Number(circle.getAttribute("cy")) - LINE_A.py) < 1,
    );
    if (!end) throw new Error("line endpoint handle not found");
    const dragTo = { px: LINE_A.px + 40, py: LINE_A.py };
    pointer(end, "pointerdown", { clientX: LINE_A.px, clientY: LINE_A.py });
    pointer(svg, "pointermove", { clientX: dragTo.px, clientY: dragTo.py });
    pointer(svg, "pointerup", { clientX: dragTo.px, clientY: dragTo.py });
    // Still selected after the drag — dragging must not deselect.
    expect(screen.getByText(/Line · /)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const [next] = onDone.mock.calls[0] as [RoofDrawing, boolean];
    const line = next.sketch_lines?.[0];
    const expectedA = map.fromScreen(dragTo.px, dragTo.py);
    const expectedB = map.fromScreen(LINE_B.px, LINE_B.py);
    expect(line?.a.x).toBeCloseTo(expectedA.x, 4);
    expect(line?.a.z).toBeCloseTo(expectedA.z, 4);
    expect(line?.a.y).toBe(10);
    expect(line?.b.x).toBeCloseTo(expectedB.x, 4);
    expect(line?.b.z).toBeCloseTo(expectedB.z, 4);
  });

  it("a press near a green end (inside the 40px touch target) drags it exactly", () => {
    const { container, onDone } = renderEditor();
    const map = drawTwoPointLine(container);
    fireEvent.click(screen.getByRole("button", { name: "Ridge" }));
    const svg = canvas(container);
    // 15px from the a-end dot: a finger-sized miss that lands on no
    // handle element, so the canvas hit-test must resolve it to the
    // nearest handle — and the drag must still land the end exactly
    // under the pointer, not on the dot's centre.
    const near = { px: LINE_A.px + 15, py: LINE_A.py };
    const dragTo = { px: LINE_A.px + 55, py: LINE_A.py };
    pointer(svg, "pointerdown", { clientX: near.px, clientY: near.py });
    pointer(svg, "pointermove", { clientX: dragTo.px, clientY: dragTo.py });
    pointer(svg, "pointerup", { clientX: dragTo.px, clientY: dragTo.py });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const [next] = onDone.mock.calls[0] as [RoofDrawing, boolean];
    const line = next.sketch_lines?.[0];
    const expectedA = map.fromScreen(dragTo.px, dragTo.py);
    const expectedB = map.fromScreen(LINE_B.px, LINE_B.py);
    expect(line?.a.x).toBeCloseTo(expectedA.x, 4);
    expect(line?.a.z).toBeCloseTo(expectedA.z, 4);
    expect(line?.b.x).toBeCloseTo(expectedB.x, 4);
    expect(line?.b.z).toBeCloseTo(expectedB.z, 4);
  });

  it("a press far from every handle does not drag an end", () => {
    const { container, onDone } = renderEditor();
    const map = drawTwoPointLine(container);
    fireEvent.click(screen.getByRole("button", { name: "Ridge" }));
    const svg = canvas(container);
    // The midpoint is over 100px from both ends: pressing there on
    // the canvas (not on the line's own hit target) pans the view —
    // it must not drag an end.
    const mid = { px: (LINE_A.px + LINE_B.px) / 2, py: LINE_A.py };
    pointer(svg, "pointerdown", { clientX: mid.px, clientY: mid.py });
    pointer(svg, "pointermove", { clientX: mid.px + 40, clientY: mid.py });
    pointer(svg, "pointerup", { clientX: mid.px + 40, clientY: mid.py });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const [next] = onDone.mock.calls[0] as [RoofDrawing, boolean];
    const line = next.sketch_lines?.[0];
    const expectedA = map.fromScreen(LINE_A.px, LINE_A.py);
    const expectedB = map.fromScreen(LINE_B.px, LINE_B.py);
    expect(line?.a.x).toBeCloseTo(expectedA.x, 4);
    expect(line?.a.z).toBeCloseTo(expectedA.z, 4);
    expect(line?.b.x).toBeCloseTo(expectedB.x, 4);
    expect(line?.b.z).toBeCloseTo(expectedB.z, 4);
  });

  it("dragging the line body moves the whole line, length unchanged", () => {
    const { container, onDone } = renderEditor();
    const map = drawTwoPointLine(container);
    fireEvent.click(screen.getByRole("button", { name: "Ridge" }));
    const svg = canvas(container);
    const hit = [...container.querySelectorAll("line")].find(
      (line) =>
        line.getAttribute("stroke") === "transparent" &&
        Math.abs(Number(line.getAttribute("x1")) - LINE_A.px) < 1 &&
        Math.abs(Number(line.getAttribute("x2")) - LINE_B.px) < 1,
    );
    if (!hit) throw new Error("line hit target not found");
    const mid = { px: (LINE_A.px + LINE_B.px) / 2, py: LINE_A.py };
    const dragTo = { px: mid.px + 40, py: mid.py + 35 };
    pointer(hit, "pointerdown", { clientX: mid.px, clientY: mid.py });
    pointer(svg, "pointermove", { clientX: dragTo.px, clientY: dragTo.py });
    pointer(svg, "pointerup", { clientX: dragTo.px, clientY: dragTo.py });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const [next] = onDone.mock.calls[0] as [RoofDrawing, boolean];
    const line = next.sketch_lines?.[0];
    // Both ends shift by the same (40px, 35px) in screen space.
    const expectedA = map.fromScreen(LINE_A.px + 40, LINE_A.py + 35);
    const expectedB = map.fromScreen(LINE_B.px + 40, LINE_B.py + 35);
    expect(line?.a.x).toBeCloseTo(expectedA.x, 4);
    expect(line?.a.z).toBeCloseTo(expectedA.z, 4);
    expect(line?.b.x).toBeCloseTo(expectedB.x, 4);
    expect(line?.b.z).toBeCloseTo(expectedB.z, 4);
    expect(line!.b.x - line!.a.x).toBeCloseTo(expectedB.x - expectedA.x, 6);
  });
});

describe("point to point — Right-angle snap (Fredy's 90° drawing)", () => {
  /** A diagonal pair of clicks well inside the facet, derived
   * from its centroid so neither lands near an existing corner or
   * edge (geometry snap must not be what moves the point). */
  function diagonalClicks(container: HTMLElement) {
    const map = screenMap(container);
    const a = { px: map.centroid.px - 60, py: map.centroid.py - 40 };
    const b = { px: map.centroid.px + 60, py: map.centroid.py + 40 };
    return { map, a, b };
  }

  function drawDiagonalAndSave(container: HTMLElement, altSecond: boolean = false) {
    fireEvent.click(screen.getByRole("button", { name: "Draw" }));
    const { map, a, b } = diagonalClicks(container);
    canvasClick(container, a.px, a.py);
    if (altSecond) {
      const svg = canvas(container);
      pointer(svg, "pointerdown", { clientX: b.px, clientY: b.py, altKey: true });
      pointer(svg, "pointerup", { clientX: b.px, clientY: b.py, altKey: true });
    } else {
      canvasClick(container, b.px, b.py);
    }
    expect(screen.getByText("Label this line")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ridge" }));
    return { map, a, b };
  }

  it("is ON by default, and a diagonal second click lands axis-aligned at exactly 90° family", () => {
    const { container, onDone } = renderEditor();
    const toggle = screen.getByRole("switch", { name: "Right-angle snap" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    const { map, a, b } = drawDiagonalAndSave(container);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const [next] = onDone.mock.calls[0] as [RoofDrawing, boolean];
    const line = next.sketch_lines?.[0];
    if (!line) throw new Error("line not saved");
    const rawA = map.fromScreen(a.px, a.py);
    const rawB = map.fromScreen(b.px, b.py);
    expect(line.a.x).toBeCloseTo(rawA.x, 4);
    expect(line.a.z).toBeCloseTo(rawA.z, 4);
    // The raw click ran down-right (~10.4 ft over, ~6.1 ft down);
    // the snapped segment is horizontal — same z as the anchor,
    // length preserved.
    expect(line.b.z).toBeCloseTo(line.a.z, 6);
    expect(Math.hypot(line.b.x - line.a.x, line.b.z - line.a.z)).toBeCloseTo(
      Math.hypot(rawB.x - rawA.x, rawB.z - rawA.z),
      4,
    );
    expect(line.b.x).toBeGreaterThan(line.a.x);
  });

  it("turned OFF, the same diagonal click keeps its free angle", () => {
    const { container, onDone } = renderEditor();
    fireEvent.click(screen.getByRole("switch", { name: "Right-angle snap" }));
    const { map, a, b } = drawDiagonalAndSave(container);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const [next] = onDone.mock.calls[0] as [RoofDrawing, boolean];
    const line = next.sketch_lines?.[0];
    if (!line) throw new Error("line not saved");
    const rawB = map.fromScreen(b.px, b.py);
    expect(line.b.x).toBeCloseTo(rawB.x, 4);
    expect(line.b.z).toBeCloseTo(rawB.z, 4);
    expect(Math.abs(line.b.x - line.a.x)).toBeGreaterThan(1);
    expect(Math.abs(line.b.z - line.a.z)).toBeGreaterThan(1);
    void a;
  });

  it("Alt held on the second click suspends the snap for that point", () => {
    const { container, onDone } = renderEditor();
    const { map, b } = drawDiagonalAndSave(container, true);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const [next] = onDone.mock.calls[0] as [RoofDrawing, boolean];
    const line = next.sketch_lines?.[0];
    if (!line) throw new Error("line not saved");
    const rawB = map.fromScreen(b.px, b.py);
    expect(line.b.x).toBeCloseTo(rawB.x, 4);
    expect(line.b.z).toBeCloseTo(rawB.z, 4);
  });
});
