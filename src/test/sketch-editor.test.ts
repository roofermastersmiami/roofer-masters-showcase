import { describe, expect, it } from "vitest";
import {
  addSketchLine,
  applyPitchToPlane,
  createPlaneFromDraft,
  createSketchLine,
  deleteAllEdges,
  deleteEdge,
  deleteSketchLine,
  drawingPointToLatLon,
  edgeLengthFt,
  formatEdgeLength,
  insertVertexOnEdge,
  latLonToDrawingPoint,
  latLonToWorldPx,
  moveSketchLine,
  moveSketchLineEndpoint,
  moveVertex,
  planePitchArea,
  retypeEdge,
  retypeSketchLine,
  sketchLineLengthFt,
  sketchLines,
  snapScreenPoint,
  snapSegmentPoint,
  snapVertexPosition,
  translateDrawing,
  validateSketchDrawing,
  worldPxToLatLon,
} from "@/lib/sketch-editor";
import { drawingSchema, measureDrawing } from "@/lib/roof-geometry";
import type { RoofDrawing, RoofPlane } from "@/lib/roof-geometry";

const square: RoofPlane = {
  id: "p1",
  name: "Main",
  // 40ft (x) by 30ft (z) flat facet at 10ft elevation.
  points: [
    { x: 0, y: 10, z: 0 },
    { x: 40, y: 10, z: 0 },
    { x: 40, y: 10, z: 30 },
    { x: 0, y: 10, z: 30 },
  ],
  edges: ["eave", "rake", "eave", "rake"],
};

function drawingWith(planes: RoofPlane[]): RoofDrawing {
  return {
    planes,
    penetrations: [],
    waste: 10,
    roof_type: "Shingle Roof",
    notes: "",
    condition: "",
    verified: true,
  };
}

describe("edge lengths", () => {
  it("measures the full 3D distance and formats like the reference", () => {
    expect(edgeLengthFt({ x: 0, y: 0, z: 0 }, { x: 30, y: 0, z: 40 })).toBe(50);
    // A sloped edge reads its slope length: 12ft run at 6/12 rises 6ft.
    expect(edgeLengthFt({ x: 0, y: 10, z: 0 }, { x: 0, y: 16, z: 12 })).toBeCloseTo(
      Math.hypot(6, 12),
      6,
    );
    expect(formatEdgeLength(84.64)).toBe("84.6ft");
    expect(formatEdgeLength(7)).toBe("7.0ft");
  });
});

describe("retypeEdge", () => {
  it("changes only the targeted edge classification", () => {
    const next = retypeEdge(drawingWith([square]), "p1", 1, "valley");
    expect(next.planes[0]?.edges).toEqual(["eave", "valley", "eave", "rake"]);
    expect(next.planes[0]?.points).toEqual(square.points);
  });
  it("ignores out-of-range indices", () => {
    const d = drawingWith([square]);
    expect(retypeEdge(d, "p1", 9, "hip")).toBe(d);
    expect(retypeEdge(d, "missing", 0, "hip")).toBe(d);
  });
});

describe("deleteEdge", () => {
  it("removes the corner at the end of the edge and merges its neighbours", () => {
    const next = deleteEdge(drawingWith([square]), "p1", 0);
    const plane = next?.planes[0];
    // Edge 0 runs corner1 -> corner2; corner2 is removed and the
    // merged edge keeps the deleted edge's type ("eave").
    expect(plane?.points).toEqual([
      { x: 0, y: 10, z: 0 },
      { x: 40, y: 10, z: 30 },
      { x: 0, y: 10, z: 30 },
    ]);
    expect(plane?.edges).toEqual(["eave", "eave", "rake"]);
  });
  it("handles the closing edge (last corner back to the first)", () => {
    const next = deleteEdge(drawingWith([square]), "p1", 3);
    const plane = next?.planes[0];
    // Closing edge runs corner4 -> corner1; corner1 is removed and
    // the merged closing edge keeps the deleted edge's type.
    expect(plane?.points).toEqual([
      { x: 40, y: 10, z: 0 },
      { x: 40, y: 10, z: 30 },
      { x: 0, y: 10, z: 30 },
    ]);
    expect(plane?.edges).toEqual(["rake", "eave", "rake"]);
  });
  it("refuses to drop a facet below three corners", () => {
    const triangle: RoofPlane = {
      id: "t",
      name: "Tri",
      points: square.points.slice(0, 3),
      edges: ["eave", "rake", "hip"],
    };
    expect(deleteEdge(drawingWith([triangle]), "t", 0)).toBeNull();
  });
});

describe("deleteAllEdges", () => {
  it("removes every facet but keeps pins and drawing settings", () => {
    const d = drawingWith([square]);
    d.penetrations = [{ id: "pin1", kind: "pipe", x: 5, z: 5, width: 1, length: 1 }];
    const next = deleteAllEdges(d);
    expect(next.planes).toEqual([]);
    expect(next.penetrations).toHaveLength(1);
    expect(next.roof_type).toBe("Shingle Roof");
  });
});

describe("insertVertexOnEdge", () => {
  it("splits the edge and keeps its classification on both halves", () => {
    const next = insertVertexOnEdge(drawingWith([square]), "p1", 0, { x: 20, y: 10, z: 0 });
    expect(next.planes[0]?.points).toHaveLength(5);
    expect(next.planes[0]?.points[1]).toEqual({ x: 20, y: 10, z: 0 });
    expect(next.planes[0]?.edges).toEqual(["eave", "eave", "rake", "eave", "rake"]);
  });
});

describe("moveVertex", () => {
  it("moves a corner in plan and preserves its elevation", () => {
    const next = moveVertex(drawingWith([square]), "p1", 1, 44, -2);
    expect(next.planes[0]?.points[1]).toEqual({ x: 44, y: 10, z: -2 });
  });
});

describe("90 mode snapping", () => {
  it("snaps a segment to the nearest 45-degree family angle", () => {
    // Incoming segment runs east; candidate heads mostly south with
    // an eastward drift — the right angle (due south) must win.
    const snapped = snapSegmentPoint({ x: 10, z: 0 }, { x: 0, z: 0 }, { x: 13, z: 12 });
    expect(snapped.x).toBeCloseTo(10, 6);
    expect(snapped.z).toBeCloseTo(Math.hypot(3, 12), 6);
  });
  it("snaps to absolute multiples when there is no incoming segment", () => {
    const snapped = snapSegmentPoint({ x: 0, z: 0 }, null, { x: 10, z: 1 });
    expect(snapped.z).toBeCloseTo(0, 6);
    expect(snapped.x).toBeCloseTo(Math.hypot(10, 1), 6);
  });
  it("snaps a dragged facet corner against the previous segment", () => {
    const snapped = snapVertexPosition(square, 2, 43, 31);
    // Corner 3 dragged slightly off the rectangle; the segment from
    // corner 2 runs east, so the next segment snaps to due south.
    expect(snapped.x).toBeCloseTo(40, 6);
  });
});

describe("applyPitchToPlane", () => {
  it("slopes the facet at the requested pitch, lowest corner unchanged", () => {
    const sloped = applyPitchToPlane(square, 6, "south");
    const info = planePitchArea(sloped);
    expect(info?.pitch).toBeCloseTo(6, 4);
    expect(Math.min(...sloped.points.map((p) => p.y))).toBe(10);
    // South edge (z = 30) is the high side when pitch rises south.
    expect(sloped.points[2]?.y).toBeCloseTo(10 + (30 * 6) / 12, 6);
    expect(info?.area).toBeGreaterThan(40 * 30);
  });
  it("leaves the plane alone for an out-of-range pitch", () => {
    expect(applyPitchToPlane(square, 30, "south")).toBe(square);
  });
});

describe("draft facets and validation", () => {
  it("creates an unlabeled facet from draft corners", () => {
    const plane = createPlaneFromDraft(square.points, "Traced facet", "draft-1");
    expect(plane.edges).toEqual(["other", "other", "other", "other"]);
    expect(plane.name).toBe("Traced facet");
  });
  it("accepts a measurable drawing and rejects an empty one", () => {
    expect(validateSketchDrawing(drawingWith([square]))).toBeNull();
    expect(validateSketchDrawing(drawingWith([]))).toMatch(/at least one/);
  });
  it("rejects overlapping facets like the save path does", () => {
    const overlapping: RoofPlane = { ...square, id: "p2", name: "Copy" };
    expect(validateSketchDrawing(drawingWith([square, overlapping]))).toMatch(/overlaps/);
  });
});

describe("standalone 2-point lines (Fredy's ridge line)", () => {
  // Exactly what Fredy tried: two clicks for one ridge line, then
  // label it Ridge. Before this fix there was nowhere to put it —
  // facets need ≥3 corners (finishDraft refused <3) and the type
  // picker only existed for facet edges.
  const a = { x: 10, y: 16, z: 15 };
  const b = { x: 30, y: 16, z: 15 };
  it("creates a 2-point line and labels it Ridge", () => {
    const line = createSketchLine(a, b, "ridge", "line-1");
    expect(line.a).toEqual(a);
    expect(line.b).toEqual(b);
    expect(line.type).toBe("ridge");
    expect(sketchLineLengthFt(line)).toBe(20);
    const next = addSketchLine(drawingWith([square]), line);
    expect(sketchLines(next)).toHaveLength(1);
    expect(sketchLines(next)[0]?.type).toBe("ridge");
  });
  it("retypes a line to any edge type, including Pitch Change", () => {
    const d = addSketchLine(drawingWith([square]), createSketchLine(a, b, "ridge", "line-1"));
    expect(retypeSketchLine(d, "line-1", "pitch_change").sketch_lines?.[0]?.type).toBe(
      "pitch_change",
    );
    expect(retypeSketchLine(d, "line-1", "valley").sketch_lines?.[0]?.type).toBe("valley");
    expect(retypeSketchLine(d, "missing", "hip")).toBe(d);
  });
  it("drags one end in plan and preserves its elevation", () => {
    const d = addSketchLine(drawingWith([square]), createSketchLine(a, b, "ridge", "line-1"));
    const moved = moveSketchLineEndpoint(d, "line-1", "b", 34, 18);
    expect(moved.sketch_lines?.[0]?.b).toEqual({ x: 34, y: 16, z: 18 });
    expect(moved.sketch_lines?.[0]?.a).toEqual(a);
  });
  it("drags the whole line without changing its length or direction", () => {
    const d = addSketchLine(drawingWith([square]), createSketchLine(a, b, "ridge", "line-1"));
    const moved = moveSketchLine(d, "line-1", 5, -3);
    expect(moved.sketch_lines?.[0]?.a).toEqual({ x: 15, y: 16, z: 12 });
    expect(moved.sketch_lines?.[0]?.b).toEqual({ x: 35, y: 16, z: 12 });
    expect(sketchLineLengthFt(moved.sketch_lines![0]!)).toBe(20);
  });
  it("deletes a line and leaves the facets alone", () => {
    const d = addSketchLine(drawingWith([square]), createSketchLine(a, b, "ridge", "line-1"));
    const next = deleteSketchLine(d, "line-1");
    expect(sketchLines(next)).toHaveLength(0);
    expect(next.planes).toEqual([square]);
  });
  it("round-trips through the drawing schema, and old drawings without lines still parse", () => {
    const d = addSketchLine(drawingWith([square]), createSketchLine(a, b, "ridge", "line-1"));
    const parsed = drawingSchema.parse(d);
    expect(parsed.sketch_lines?.[0]?.type).toBe("ridge");
    expect(drawingSchema.parse(drawingWith([square])).sketch_lines).toBeUndefined();
    expect(sketchLines(drawingWith([square]))).toEqual([]);
  });
  it("accepts pitch_change as a facet edge type too", () => {
    const plane: RoofPlane = { ...square, edges: ["eave", "pitch_change", "eave", "rake"] };
    expect(drawingSchema.parse(drawingWith([plane])).planes[0]?.edges[1]).toBe("pitch_change");
  });
  it("a line never changes measured areas or edge totals (it is already counted as a facet edge)", () => {
    const base = measureDrawing(drawingWith([square]));
    const d = addSketchLine(drawingWith([square]), createSketchLine(a, b, "ridge", "line-1"));
    const withLine = measureDrawing(d);
    expect(withLine.edges).toEqual(base.edges);
    expect(withLine.planes).toEqual(base.planes);
    expect(validateSketchDrawing(d)).toBeNull();
  });
  it("Delete All Edges clears lines as well as facets", () => {
    const d = addSketchLine(drawingWith([square]), createSketchLine(a, b, "ridge", "line-1"));
    const next = deleteAllEdges(d);
    expect(next.planes).toEqual([]);
    expect(next.sketch_lines).toEqual([]);
  });
});

describe("geo anchoring", () => {
  const reference = {
    addressLatitude: 25.979306,
    addressLongitude: -80.186822,
    originLatitude: 25.979306,
    originLongitude: -80.186822,
  };
  it("round-trips drawing feet through lat/lon", () => {
    const point = { x: 25, y: 12, z: -40 };
    const latLon = drawingPointToLatLon(point, reference);
    const back = latLonToDrawingPoint(latLon.lat, latLon.lon, reference, point.y);
    expect(back.x).toBeCloseTo(point.x, 6);
    expect(back.z).toBeCloseTo(point.z, 6);
    expect(back.y).toBe(12);
  });
  it("places the origin at the geo reference origin", () => {
    const latLon = drawingPointToLatLon({ x: 0, z: 0 }, reference);
    expect(latLon.lat).toBeCloseTo(reference.originLatitude, 9);
    expect(latLon.lon).toBeCloseTo(reference.originLongitude, 9);
  });
  it("round-trips Web Mercator world pixels", () => {
    const px = latLonToWorldPx(25.979306, -80.186822, 19);
    const back = worldPxToLatLon(px.x, px.y, 19);
    expect(back.lat).toBeCloseTo(25.979306, 7);
    expect(back.lon).toBeCloseTo(-80.186822, 7);
  });
});

describe("step and wall edge types (RoofSnap parity)", () => {
  it("stores step and wall on facet edges and standalone lines", () => {
    const retyped = retypeEdge(drawingWith([square]), "p1", 0, "step");
    expect(retyped.planes[0]?.edges).toEqual(["step", "rake", "eave", "rake"]);
    const walled = retypeEdge(drawingWith([square]), "p1", 1, "wall");
    expect(walled.planes[0]?.edges).toEqual(["eave", "wall", "eave", "rake"]);
    const d = drawingWith([square]);
    const withLine = addSketchLine(
      d,
      createSketchLine({ x: 0, y: 10, z: 0 }, { x: 40, y: 10, z: 0 }, "wall", "line-wall"),
    );
    expect(sketchLines(withLine)[0]?.type).toBe("wall");
    expect(retypeSketchLine(withLine, "line-wall", "step").sketch_lines?.[0]?.type).toBe("step");
  });
  it("round-trips step/wall through the drawing schema", () => {
    const d = drawingWith([{ ...square, edges: ["step", "wall", "eave", "rake"] }]);
    const withLine = addSketchLine(
      d,
      createSketchLine({ x: 0, y: 10, z: 0 }, { x: 40, y: 10, z: 0 }, "step", "line-step"),
    );
    expect(() => drawingSchema.parse(withLine)).not.toThrow();
    expect(validateSketchDrawing(withLine)).toBeNull();
  });
  it("counts step/wall lengths in the measured totals without changing the area", () => {
    const base = measureDrawing(drawingWith([square]));
    expect(base.edges.step).toBe(0);
    expect(base.edges.wall).toBe(0);
    const retyped = retypeEdge(drawingWith([square]), "p1", 0, "step");
    const measured = measureDrawing(retyped);
    // Edge 0 is 40ft: re-typing moves its length from eave to step.
    expect(measured.edges.step).toBeCloseTo(40);
    expect(measured.edges.eave).toBeCloseTo(40);
    expect(measured.area).toBeCloseTo(base.area);
    expect(measured.edges.ridge).toBe(base.edges.ridge);
  });
  it("a step/wall line never changes measured areas or totals", () => {
    const base = measureDrawing(drawingWith([square]));
    const d = addSketchLine(
      drawingWith([square]),
      createSketchLine({ x: 0, y: 10, z: 0 }, { x: 40, y: 10, z: 0 }, "wall", "line-wall"),
    );
    const withLine = measureDrawing(d);
    expect(withLine.edges).toEqual(base.edges);
    expect(withLine.area).toBe(base.area);
    expect(validateSketchDrawing(d)).toBeNull();
  });
});

describe("snapScreenPoint", () => {
  const points = [
    { px: 100, py: 100 },
    { px: 200, py: 100 },
  ];
  const segments = [{ a: { px: 100, py: 200 }, b: { px: 200, py: 200 } }];
  it("snaps to the nearest point within tolerance", () => {
    expect(snapScreenPoint(106, 104, points, segments)).toEqual({
      px: 100,
      py: 100,
      kind: "point",
    });
  });
  it("a point wins over a nearer edge", () => {
    // 12.6px from the (100,100) point, 4px from the y=108 edge —
    // the point still wins: corners are the precise target.
    const nearEdge = [{ a: { px: 90, py: 108 }, b: { px: 110, py: 108 } }];
    expect(snapScreenPoint(104, 112, points, nearEdge)).toEqual({
      px: 100,
      py: 100,
      kind: "point",
    });
  });
  it("projects onto an edge when no point is near", () => {
    expect(snapScreenPoint(150, 208, points, segments)).toEqual({
      px: 150,
      py: 200,
      kind: "edge",
    });
  });
  it("clamps the edge projection to the segment ends", () => {
    // Beyond the segment's right end: snaps to the end point of the
    // edge, not past it.
    expect(snapScreenPoint(208, 204, [], segments)).toEqual({
      px: 200,
      py: 200,
      kind: "edge",
    });
  });
  it("returns null beyond tolerance", () => {
    expect(snapScreenPoint(150, 150, points, segments)).toBeNull();
    expect(snapScreenPoint(100, 100 + 15, points, [])).toBeNull();
  });
  it("ignores zero-length segments", () => {
    const degenerate = [{ a: { px: 150, py: 150 }, b: { px: 150, py: 150 } }];
    expect(snapScreenPoint(152, 152, [], degenerate)).toBeNull();
  });
});

describe("right-angle snap (90-degree step, point-to-point tool)", () => {
  it("locks the new segment to a right angle off the previous segment", () => {
    // Previous segment runs east into the anchor at (10, 0); the
    // candidate heads south-east — the right angle (due south)
    // must win, at the candidate's own distance.
    const snapped = snapSegmentPoint({ x: 10, z: 0 }, { x: 0, z: 0 }, { x: 14, z: 11 }, 90);
    expect(snapped.x).toBeCloseTo(10, 6);
    expect(snapped.z).toBeCloseTo(Math.hypot(4, 11), 6);
  });
  it("keeps a nearly-straight continuation straight instead of forcing a turn", () => {
    // Candidate mostly continues east with a slight southward
    // drift: the nearest multiple of 90° is 0° (straight on).
    const snapped = snapSegmentPoint({ x: 10, z: 0 }, { x: 0, z: 0 }, { x: 22, z: 2 }, 90);
    expect(snapped.z).toBeCloseTo(0, 6);
    expect(snapped.x).toBeCloseTo(10 + Math.hypot(12, 2), 6);
  });
  it("turns relative to a diagonal predecessor, not the plan axes", () => {
    // Previous segment runs north-east (dx +, dz −); a candidate
    // heading south-east is the right-angle turn off it.
    const snapped = snapSegmentPoint({ x: 10, z: -10 }, { x: 0, z: 0 }, { x: 19, z: -2 }, 90);
    const dx = snapped.x - 10;
    const dz = snapped.z - -10;
    // Direction must be perpendicular to (1, −1): dot product 0.
    expect(dx * 1 + dz * -1).toBeCloseTo(0, 5);
  });
  it("snaps the first segment to the plan axes when there is no predecessor", () => {
    const snapped = snapSegmentPoint({ x: 0, z: 0 }, null, { x: 10, z: 1 }, 90);
    expect(snapped.z).toBeCloseTo(0, 6);
    expect(snapped.x).toBeCloseTo(Math.hypot(10, 1), 6);
  });
});

describe("translateDrawing (group move)", () => {
  it("translates every facet corner, line end and pin by the same delta", () => {
    const d = drawingWith([square]);
    d.sketch_lines = [createSketchLine({ x: 1, y: 10, z: 2 }, { x: 9, y: 10, z: 2 }, "ridge")];
    d.penetrations = [{ id: "pin1", kind: "pipe", x: 5, z: 5, width: 1, length: 1 }];
    const next = translateDrawing(d, 3, -2);
    expect(next.planes[0]?.points[0]).toEqual({ x: 3, y: 10, z: -2 });
    expect(next.planes[0]?.points[2]).toEqual({ x: 43, y: 10, z: 28 });
    expect(next.sketch_lines?.[0]?.a).toEqual({ x: 4, y: 10, z: 0 });
    expect(next.sketch_lines?.[0]?.b).toEqual({ x: 12, y: 10, z: 0 });
    expect(next.penetrations[0]).toMatchObject({ x: 8, z: 3 });
    // The original is untouched.
    expect(d.planes[0]?.points[0]).toEqual({ x: 0, y: 10, z: 0 });
  });
  it("changes no length and no angle: the move is rigid", () => {
    const d = drawingWith([square]);
    d.sketch_lines = [createSketchLine({ x: 1, y: 10, z: 2 }, { x: 9, y: 12, z: 6 }, "valley")];
    const next = translateDrawing(d, -7, 11);
    for (let i = 0; i < 4; i++) {
      const a = d.planes[0]!.points[i]!;
      const b = d.planes[0]!.points[(i + 1) % 4]!;
      const na = next.planes[0]!.points[i]!;
      const nb = next.planes[0]!.points[(i + 1) % 4]!;
      expect(edgeLengthFt(na, nb)).toBeCloseTo(edgeLengthFt(a, b), 9);
      // Segment direction is identical, component by component.
      expect(nb.x - na.x).toBeCloseTo(b.x - a.x, 9);
      expect(nb.z - na.z).toBeCloseTo(b.z - a.z, 9);
    }
    expect(sketchLineLengthFt(next.sketch_lines![0]!)).toBeCloseTo(
      sketchLineLengthFt(d.sketch_lines![0]!),
      9,
    );
    const info = planePitchArea(next.planes[0]!);
    expect(info?.area).toBeCloseTo(planePitchArea(d.planes[0]!)!.area, 6);
  });
  it("is a no-op (same object) for a zero delta", () => {
    const d = drawingWith([square]);
    expect(translateDrawing(d, 0, 0)).toBe(d);
  });
});
