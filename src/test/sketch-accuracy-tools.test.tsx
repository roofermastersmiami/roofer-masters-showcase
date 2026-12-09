import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SketchEditor } from "@/components/dashboard/SketchEditor";
import type { SampleStroke } from "@/lib/drawing-samples";
import type { RoofDrawing } from "@/lib/roof-geometry";

// Fredy, 2026-12-08: three accuracy aids for his own sketch work —
// (1) click-to-click straight lines ("click on one point then to
// the other point to have a straight line"), (2) a 90-degree angle
// snap so lines turn at right angles, (3) a measurement ruler on
// the canvas plus live length readouts — and (4) group/ungroup: grab
// the ENTIRE drawing and slide it as one rigid unit when an
// automatic measurement sits off the house. These tests pin the
// behaviour on both surfaces: the Draw sample studio and the main
// sketch editor (one shared component).

// jsdom's setPointerCapture throws for synthetic pointer ids; real
// browsers accept them (same stub as the other editor suites).
Element.prototype.setPointerCapture = () => {};
Element.prototype.releasePointerCapture = () => {};

// Two gable facets sharing a ridge, geo-referenced (the
// sketch-editor-sample fixture).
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

afterEach(cleanup);

// jsdom has no PointerEvent constructor, so dispatch real
// MouseEvents with a pinned pointerId (the house pattern).
function pointer(el: Element, type: string, pointerId: number, init: MouseEventInit) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  fireEvent(el, event);
}

function key(init: KeyboardEventInit) {
  fireEvent.keyDown(document.body, init);
}

function renderStudio() {
  const onSave = vi.fn(async (_input: { name: string; strokes: SampleStroke[] }) => {});
  const onDelete = vi.fn(async (_id: string) => {});
  const utils = render(
    <SketchEditor
      sampleStudio
      drawing={drawing}
      onDone={vi.fn()}
      onCancel={vi.fn()}
      sampleTitle="Test measurement"
      samples={{ items: [], onSave, onDelete }}
    />,
  );
  const svg = utils.container.querySelector('svg[aria-label^="Roof sketch"]')!;
  return { ...utils, onSave, onDelete, svg };
}

function click(svg: Element, x: number, y: number) {
  pointer(svg, "pointerdown", 1, { clientX: x, clientY: y });
  pointer(svg, "pointerup", 1, { clientX: x, clientY: y });
}

describe("Draw sample — point to point with right-angle snap", () => {
  it("the studio opens on Point to point, not freehand (the precision tool is the default)", () => {
    renderStudio();
    expect(
      screen.getByRole("button", { name: "Point to point" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByRole("button", { name: "Freehand" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
    // And its Right-angle snap starts on.
    expect(
      screen.getByRole("switch", { name: "Right-angle snap" }).getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("clicks corners into straight segments, snaps turns to 90°, finishes with Enter and saves segment strokes", async () => {
    const { svg, onSave } = renderStudio();
    fireEvent.click(screen.getByRole("button", { name: "Point to point" }));
    // Right-angle snap is ON by default for this tool.
    expect(
      (screen.getByRole("switch", { name: "Right-angle snap" }) as HTMLElement).getAttribute(
        "aria-checked",
      ),
    ).toBe("true");

    pointer(svg, "pointerdown", 1, { clientX: 100, clientY: 100 });
    // The live readout follows the rubber band before the click.
    pointer(svg, "pointermove", 1, { clientX: 300, clientY: 105 });
    expect(screen.getByTestId("chain-live-length").textContent).toMatch(/^\d+\.\d+ft$/);
    pointer(svg, "pointerdown", 1, { clientX: 300, clientY: 105 });
    pointer(svg, "pointermove", 1, { clientX: 312, clientY: 300 });
    pointer(svg, "pointerdown", 1, { clientX: 312, clientY: 300 });
    pointer(svg, "pointerup", 1, { clientX: 312, clientY: 300 });
    // Both placed segments carry their lengths while drawing.
    expect(screen.getAllByTestId("chain-segment-length")).toHaveLength(2);
    expect(screen.getByText(/3 points placed/)).toBeTruthy();

    key({ key: "Enter" });
    expect(screen.getByText(/2 strokes · \d+ ft total/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Save sample" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const strokes = onSave.mock.calls[0]![0].strokes;
    expect(strokes).toHaveLength(2);
    for (const stroke of strokes) {
      expect(stroke).toMatchObject({ type: "ridge", tool: "segment" });
      expect(stroke.points).toHaveLength(2);
    }
    const [first, second] = strokes as [SampleStroke, SampleStroke];
    // The chain is continuous: segment 2 starts where segment 1 ended.
    expect(second.points[0]).toEqual(first.points[1]);
    // First segment snapped to the plan axis (due east): no z drift.
    expect(first.points[1]!.z - first.points[0]!.z).toBeCloseTo(0, 4);
    expect(first.points[1]!.x - first.points[0]!.x).toBeGreaterThan(0);
    // Second segment turned at exactly 90° (due south): no x drift.
    expect(second.points[1]!.x - second.points[0]!.x).toBeCloseTo(0, 4);
    expect(second.points[1]!.z - second.points[0]!.z).toBeGreaterThan(0);
  });

  it("with the snap off, points land exactly where clicked (free angles)", async () => {
    const { svg, onSave } = renderStudio();
    fireEvent.click(screen.getByRole("button", { name: "Point to point" }));
    fireEvent.click(screen.getByRole("switch", { name: "Right-angle snap" }));
    expect(
      screen.getByRole("switch", { name: "Right-angle snap" }).getAttribute("aria-checked"),
    ).toBe("false");

    click(svg, 100, 100);
    click(svg, 300, 105);
    click(svg, 312, 300);
    key({ key: "Enter" });

    fireEvent.click(screen.getByRole("button", { name: "Save sample" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const strokes = onSave.mock.calls[0]![0].strokes as SampleStroke[];
    expect(strokes).toHaveLength(2);
    const second = strokes[1]!;
    // The second segment kept the clicked diagonal: it drifts in x
    // by several feet instead of locking vertical.
    expect(Math.abs(second.points[1]!.x - second.points[0]!.x)).toBeGreaterThan(1);
    expect(second.points[1]!.z - second.points[0]!.z).toBeGreaterThan(0);
  });

  it("Esc cancels the in-progress chain and nothing is saved from it", () => {
    const { svg } = renderStudio();
    fireEvent.click(screen.getByRole("button", { name: "Point to point" }));
    click(svg, 100, 100);
    click(svg, 300, 105);
    expect(screen.getByText(/2 points placed/)).toBeTruthy();
    key({ key: "Escape" });
    expect(screen.queryByText(/points placed/)).toBeNull();
    expect(screen.getByText(/0 strokes/)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Save sample" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("a double-click finishes the chain", async () => {
    const { svg, onSave } = renderStudio();
    fireEvent.click(screen.getByRole("button", { name: "Point to point" }));
    click(svg, 100, 100);
    click(svg, 300, 105);
    // The double-click's second press lands on the same corner (the
    // duplicate is dropped), then the double-click finishes.
    click(svg, 300, 105);
    fireEvent.doubleClick(svg);
    expect(screen.getByText(/1 stroke · \d+ ft total/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save sample" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]![0].strokes).toHaveLength(1);
  });
});

describe("Measurement rulers", () => {
  it("renders top and left rulers whose ticks read ground feet", () => {
    const { getByTestId } = renderStudio();
    const top = getByTestId("sketch-ruler-top");
    const left = getByTestId("sketch-ruler-left");
    const topLabels = [...top.querySelectorAll("text")].map((el) => el.textContent);
    expect(topLabels.length).toBeGreaterThan(3);
    // At the fixture's z19 the ladder picks 50 ft steps.
    expect(topLabels).toContain("50");
    expect(topLabels).toContain("100");
    expect(left.querySelectorAll("text").length).toBeGreaterThan(3);
  });
});

describe("Draw sample — group all lines", () => {
  it("slides every stroke by the same delta with lengths unchanged; ungroup restores drawing", async () => {
    const { svg, onSave } = renderStudio();
    // Control stroke B is drawn AFTER the group move, with the same
    // gesture as stroke A — so A(moved) must equal B + one delta.
    fireEvent.click(screen.getByRole("button", { name: "Straight line" }));
    pointer(svg, "pointerdown", 1, { clientX: 100, clientY: 100 });
    pointer(svg, "pointermove", 1, { clientX: 300, clientY: 100 });
    pointer(svg, "pointerup", 1, { clientX: 300, clientY: 100 });
    expect(screen.getByText(/1 stroke · \d+ ft total/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Group all lines" }));
    expect(screen.getByTestId("sample-group-frame")).toBeTruthy();
    pointer(svg, "pointerdown", 1, { clientX: 150, clientY: 150 });
    pointer(svg, "pointermove", 1, { clientX: 200, clientY: 180 });
    pointer(svg, "pointerup", 1, { clientX: 200, clientY: 180 });
    fireEvent.click(screen.getByRole("button", { name: "Ungroup" }));
    expect(screen.queryByTestId("sample-group-frame")).toBeNull();

    // Control stroke, same gesture, drawn ungrouped.
    pointer(svg, "pointerdown", 1, { clientX: 100, clientY: 100 });
    pointer(svg, "pointermove", 1, { clientX: 300, clientY: 100 });
    pointer(svg, "pointerup", 1, { clientX: 300, clientY: 100 });
    expect(screen.getByText(/2 strokes · \d+ ft total/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Save sample" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const [moved, control] = onSave.mock.calls[0]![0].strokes as [SampleStroke, SampleStroke];
    const deltaA = {
      x: moved.points[0]!.x - control.points[0]!.x,
      z: moved.points[0]!.z - control.points[0]!.z,
    };
    const deltaB = {
      x: moved.points[1]!.x - control.points[1]!.x,
      z: moved.points[1]!.z - control.points[1]!.z,
    };
    // One rigid delta for both ends, in the drag's direction
    // (screen east/south), and the length is untouched.
    expect(deltaA.x).toBeGreaterThan(0);
    expect(deltaA.z).toBeGreaterThan(0);
    expect(deltaB.x).toBeCloseTo(deltaA.x, 6);
    expect(deltaB.z).toBeCloseTo(deltaA.z, 6);
    const length = (s: SampleStroke) =>
      Math.hypot(s.points[1]!.x - s.points[0]!.x, s.points[1]!.z - s.points[0]!.z);
    expect(length(moved)).toBeCloseTo(length(control), 6);
  });
});

describe("Sketch editor — group all lines", () => {
  function renderEditor(editorDrawing: RoofDrawing = drawing) {
    const onDone = vi.fn();
    const utils = render(
      <SketchEditor drawing={editorDrawing} onDone={onDone} onCancel={vi.fn()} />,
    );
    const svg = utils.container.querySelector('svg[aria-label^="Roof sketch"]')!;
    return { ...utils, onDone, svg };
  }

  it("a grouped drag slides the whole drawing rigidly and Done saves it as one edit", () => {
    const { svg, onDone } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Group all lines" }));
    expect(screen.getByTestId("group-frame")).toBeTruthy();

    pointer(svg, "pointerdown", 1, { clientX: 200, clientY: 200 });
    pointer(svg, "pointermove", 1, { clientX: 260, clientY: 240 });
    pointer(svg, "pointerup", 1, { clientX: 260, clientY: 240 });

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onDone).toHaveBeenCalledTimes(1);
    const [next, changed] = onDone.mock.calls[0]! as [RoofDrawing, boolean];
    expect(changed).toBe(true);
    // Every corner of every facet moved by the SAME delta.
    const deltas = drawing.planes.flatMap((plane, pi) =>
      plane.points.map((point, i) => ({
        x: next.planes[pi]!.points[i]!.x - point.x,
        z: next.planes[pi]!.points[i]!.z - point.z,
      })),
    );
    expect(deltas.length).toBe(8);
    for (const delta of deltas) {
      expect(delta.x).toBeCloseTo(deltas[0]!.x, 6);
      expect(delta.z).toBeCloseTo(deltas[0]!.z, 6);
    }
    expect(deltas[0]!.x).toBeGreaterThan(0);
    expect(deltas[0]!.z).toBeGreaterThan(0);
    // No edge changed length: the 40 ft eave is still 40 ft.
    const p = next.planes[0]!.points;
    expect(Math.hypot(p[1]!.x - p[0]!.x, p[1]!.z - p[0]!.z)).toBeCloseTo(40, 6);
  });

  it("ungroup restores individual corner dragging", () => {
    // A flat local drawing: any plan drag stays on its plane, so
    // Done validates — the point here is WHO moves, not the slope.
    const flatDrawing: RoofDrawing = {
      planes: [
        {
          id: "main",
          name: "Main roof",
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
    const { container, svg, onDone } = renderEditor(flatDrawing);
    fireEvent.click(screen.getByRole("button", { name: "Group all lines" }));
    pointer(svg, "pointerdown", 1, { clientX: 200, clientY: 200 });
    pointer(svg, "pointermove", 1, { clientX: 260, clientY: 240 });
    pointer(svg, "pointerup", 1, { clientX: 260, clientY: 240 });
    fireEvent.click(screen.getByRole("button", { name: "Ungroup" }));
    expect(screen.queryByTestId("group-frame")).toBeNull();

    // Drag corner 0 of the facet on its own (the canvas hit-test
    // starts the nearest handle's drag).
    const polygon = container.querySelector("polygon")!;
    const [cx, cy] = polygon
      .getAttribute("points")!
      .trim()
      .split(/\s+/)[0]!
      .split(",")
      .map(Number) as [number, number];
    pointer(svg, "pointerdown", 1, { clientX: cx, clientY: cy });
    pointer(svg, "pointermove", 1, { clientX: cx + 30, clientY: cy });
    pointer(svg, "pointerup", 1, { clientX: cx + 30, clientY: cy });

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onDone).toHaveBeenCalledTimes(1);
    const [next] = onDone.mock.calls[0]! as [RoofDrawing, boolean];
    const moved = next.planes[0]!.points[0]!;
    const neighbour = next.planes[0]!.points[1]!;
    const originalNeighbour = flatDrawing.planes[0]!.points[1]!;
    // The neighbour carries ONLY the group delta; corner 0 carries
    // the group delta PLUS its own individual drag.
    expect(neighbour.x - originalNeighbour.x).toBeGreaterThan(0);
    expect(moved.x - flatDrawing.planes[0]!.points[0]!.x).toBeGreaterThan(
      neighbour.x - originalNeighbour.x + 1,
    );
    expect(moved.z - flatDrawing.planes[0]!.points[0]!.z).toBeCloseTo(
      neighbour.z - originalNeighbour.z,
      1,
    );
  });
});

describe("Back and Save buttons (Fredy, 2026-12-08)", () => {
  function renderEditorLocal() {
    const onDone = vi.fn();
    const onCancel = vi.fn();
    const utils = render(<SketchEditor drawing={drawing} onDone={onDone} onCancel={onCancel} />);
    const svg = utils.container.querySelector('svg[aria-label^="Roof sketch"]')!;
    return { ...utils, onDone, onCancel, svg };
  }

  function renderStudioWith(
    onSave: (input: { name: string; strokes: SampleStroke[] }) => Promise<unknown>,
  ) {
    const onCancel = vi.fn();
    const utils = render(
      <SketchEditor
        sampleStudio
        drawing={drawing}
        onDone={vi.fn()}
        onCancel={onCancel}
        sampleTitle="Test measurement"
        samples={{
          items: [],
          onSave: async (input) => {
            await onSave(input);
          },
          onDelete: vi.fn(async (_id: string) => {}),
        }}
      />,
    );
    const svg = utils.container.querySelector('svg[aria-label^="Roof sketch"]')!;
    return { ...utils, onCancel, svg };
  }

  function dragWholeDrawing(svg: Element) {
    fireEvent.click(screen.getByRole("button", { name: "Group all lines" }));
    pointer(svg, "pointerdown", 1, { clientX: 200, clientY: 200 });
    pointer(svg, "pointermove", 1, { clientX: 260, clientY: 240 });
    pointer(svg, "pointerup", 1, { clientX: 260, clientY: 240 });
  }

  function drawStudioStroke(svg: Element) {
    fireEvent.click(screen.getByRole("button", { name: "Straight line" }));
    pointer(svg, "pointerdown", 1, { clientX: 100, clientY: 100 });
    pointer(svg, "pointermove", 1, { clientX: 300, clientY: 100 });
    pointer(svg, "pointerup", 1, { clientX: 300, clientY: 100 });
  }

  it("editor: Back with no changes leaves immediately — no dialog, no save", () => {
    const { onCancel, onDone } = renderEditorLocal();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
  });

  it("editor: Back with unsaved edits asks once — Stay keeps editing, Discard leaves without saving", () => {
    const { svg, onCancel, onDone } = renderEditorLocal();
    dragWholeDrawing(svg);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    const dialog = screen.getByRole("dialog", { name: "Leave without saving?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Stay" }));
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    const again = screen.getByRole("dialog", { name: "Leave without saving?" });
    fireEvent.click(within(again).getByRole("button", { name: "Discard" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });

  it("editor: leaving through the dialog's Save saves the edit through the normal path", () => {
    const { svg, onCancel, onDone } = renderEditorLocal();
    dragWholeDrawing(svg);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    const dialog = screen.getByRole("dialog", { name: "Leave without saving?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect((onDone.mock.calls[0] as [RoofDrawing, boolean])[1]).toBe(true);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("studio: the header Save persists the sample and the button says Saved", async () => {
    const onSave = vi.fn(async (_input: { name: string; strokes: SampleStroke[] }) => ({
      id: "s1",
    }));
    const { svg } = renderStudioWith(onSave);
    drawStudioStroke(svg);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("button", { name: "Saved" })).toBeTruthy();
  });

  it("studio: a failed save says so on the button and in the status line — never silent", async () => {
    const onSave = vi.fn(async (_input: { name: string; strokes: SampleStroke[] }) => {
      throw new Error("Network down");
    });
    const { svg } = renderStudioWith(onSave);
    drawStudioStroke(svg);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("button", { name: "Save failed" })).toBeTruthy();
    expect(screen.getByText("Network down")).toBeTruthy();
    // The strokes are still on the canvas, ready to retry.
    expect(
      (screen.getByRole("button", { name: "Save sample" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("studio: Back with nothing drawn leaves at once; with unsaved strokes it asks, and Discard leaves without saving", () => {
    const onSave = vi.fn(async () => ({ id: "s" }));
    const first = renderStudioWith(onSave);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(first.onCancel).toHaveBeenCalledTimes(1);
    first.unmount();

    const second = renderStudioWith(onSave);
    drawStudioStroke(second.svg);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(second.onCancel).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Leave without saving?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard" }));
    expect(second.onCancel).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("studio: leaving through the dialog's Save saves the sample first, then leaves", async () => {
    const onSave = vi.fn(async () => ({ id: "s" }));
    const { svg, onCancel } = renderStudioWith(onSave);
    drawStudioStroke(svg);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    const dialog = screen.getByRole("dialog", { name: "Leave without saving?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
  });
});

describe("Sketch editor — Draw mode live length", () => {
  it("the next segment's length readout follows the pointer while drawing", () => {
    const onDone = vi.fn();
    const { container } = render(
      <SketchEditor drawing={drawing} onDone={onDone} onCancel={vi.fn()} />,
    );
    const svg = container.querySelector('svg[aria-label^="Roof sketch"]')!;
    fireEvent.click(screen.getByRole("button", { name: "Draw" }));
    click(svg, 150, 120);
    pointer(svg, "pointermove", 1, { clientX: 350, clientY: 120 });
    expect(screen.getByTestId("draft-live-length").textContent).toMatch(/^\d+\.\d+ft$/);
    // A second click commits the segment; its length stays labelled.
    click(svg, 350, 120);
    expect(screen.getByText(/Label this line/)).toBeTruthy();
  });
});
