import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditSketchButton } from "@/components/dashboard/EditSketchButton";
import type { Database } from "@/integrations/supabase/types";
import type { RoofDrawing } from "@/lib/roof-geometry";
import type { RoofOrder } from "@/components/dashboard/roof-orders-data";

type RoofDrawingRow = Database["public"]["Tables"]["roof_drawings"]["Row"];

// The measurements-list "Edit sketch" action is a navigation action:
// it takes the owner into the report's measurement workspace with
// the sketch editor open there (the workspace owns the editor and
// its save — see edit-sketch-workspace.test.tsx). It used to mount
// the editor as a bare overlay over the list, which is exactly what
// Fredy reported broken on 2026-12-04 ("it opens in the same tab
// and I can't do anything since it is not a workspace").

const drawing: RoofDrawing = {
  planes: [
    {
      id: "front-slope",
      name: "Front slope",
      points: [
        { x: 0, y: 10, z: 0 },
        { x: 40, y: 10, z: 0 },
        { x: 40, y: 16, z: 15 },
        { x: 0, y: 16, z: 15 },
      ],
      edges: ["eave", "rake", "ridge", "rake"],
    },
  ],
  penetrations: [],
  waste: 10,
  roof_type: "Shingle Roof",
  notes: "",
  condition: "",
  verified: true,
};

const report = {
  id: "11111111-1111-4111-8111-111111111111",
  property_id: "22222222-2222-4222-8222-222222222222",
  title: "Roof measurement — 4311 Southwest 32nd Drive",
  address: "4311 Southwest 32nd Drive, West Park, FL 33023",
  drawing_id: "33333333-3333-4333-8333-333333333333",
} as unknown as RoofOrder;

const drawingRow = {
  id: "33333333-3333-4333-8333-333333333333",
  property_id: "22222222-2222-4222-8222-222222222222",
  revision: 3,
  geometry: drawing,
  media: [],
} as unknown as RoofDrawingRow;

afterEach(() => {
  cleanup();
});

describe("EditSketchButton (report list)", () => {
  it("renders an Edit sketch action when the report has a saved drawing, and nothing when it does not", () => {
    const { unmount } = render(
      <EditSketchButton report={report} drawingRow={drawingRow} onEditSketch={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: /edit sketch/i })).toBeTruthy();
    unmount();
    const empty = render(
      <EditSketchButton report={report} drawingRow={null} onEditSketch={vi.fn()} />,
    );
    expect(empty.container.querySelector("button")).toBeNull();
  });

  it("asks the tab to open the report's workspace instead of mounting the editor over the list", () => {
    const onEditSketch = vi.fn();
    render(
      <EditSketchButton report={report} drawingRow={drawingRow} onEditSketch={onEditSketch} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /edit sketch/i }));
    // The tab receives the exact report to open in its workspace…
    expect(onEditSketch).toHaveBeenCalledTimes(1);
    expect(onEditSketch).toHaveBeenCalledWith(report);
    // …and no editor is mounted here: the sketch editor's Done
    // button never appears on the list surface.
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  });
});
