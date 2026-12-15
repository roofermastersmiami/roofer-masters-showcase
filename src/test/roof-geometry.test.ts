import { describe, it, expect } from "vitest";
import {
  roofPreset,
  measureDrawing,
  roofPlaneTakeoff,
  measuredMetalPlaneRuns,
  auditRoofReport,
  auditDrawingPlacement,
  toMaterialReport,
  suggestSharedEdgeClassifications,
  addressPinPosition,
  measurementPinPosition,
  rebaseRoofPlanes,
  planeInfo,
  drawingSchema,
  type RoofPlane,
} from "@/lib/roof-geometry";
describe("roof geometry", () => {
  it("rebases traced facets into an existing drawing coordinate frame", () => {
    const source = {
      addressLatitude: 25.47,
      addressLongitude: -80.48,
      originLatitude: 25.4701,
      originLongitude: -80.4801,
    };
    const target = {
      ...source,
      originLatitude: 25.4702,
      originLongitude: -80.4802,
    };
    const original = roofPreset("flat").planes[0]!;
    const rebased = rebaseRoofPlanes([original], source, target)[0]!;
    const sourceLonScale = (111320 * Math.cos((source.originLatitude * Math.PI) / 180)) / 0.3048;
    const targetLonScale = (111320 * Math.cos((target.originLatitude * Math.PI) / 180)) / 0.3048;
    expect(rebased.points[0]!.x).toBeCloseTo(
      original.points[0]!.x * (targetLonScale / sourceLonScale) -
        (target.originLongitude - source.originLongitude) * targetLonScale,
      3,
    );
    expect(planeInfo(rebased).area).toBeCloseTo(planeInfo(original).area, 2);
  });

  it("rejects traced facets anchored to a different address", () => {
    const plane = roofPreset("flat").planes[0]!;
    expect(() =>
      rebaseRoofPlanes(
        [plane],
        {
          addressLatitude: 25.47,
          addressLongitude: -80.48,
          originLatitude: 25.47,
          originLongitude: -80.48,
        },
        {
          addressLatitude: 25.471,
          addressLongitude: -80.48,
          originLatitude: 25.471,
          originLongitude: -80.48,
        },
      ),
    ).toThrow(/different address/);
  });

  it("measures a 40 by 30 flat roof as 1200 square feet and 12 squares", () => {
    const m = measureDrawing(roofPreset("flat", 40, 30));
    expect(m.area).toBeCloseTo(1200);
    expect(m.squares).toBeCloseTo(12);
    expect(m.edges.eave).toBeCloseTo(140);
  });
  it("calculates 6:12 pitch and sloped gable area without doubling the shared ridge", () => {
    const m = measureDrawing(roofPreset("gable", 40, 30, 6));
    expect(m.area).toBeCloseTo(1200 * Math.sqrt(1.25));
    expect(m.planes[0]?.pitch).toBeCloseTo(6);
    expect(m.edges.ridge).toBeCloseTo(30);
    expect(m.edges.eave).toBeCloseTo(60);
  });
  it("keeps 10 percent waste separate from actual area", () => {
    const m = measureDrawing(roofPreset("flat"));
    expect(m.area).toBe(1200);
    expect(m.withWaste).toBe(1320);
  });
  it("counts a near-coincident shared ridge once in totals and excludes it from perimeter", () => {
    const drawing = roofPreset("gable", 40, 30, 6);
    const east = drawing.planes.find((plane) => plane.id === "East plane");
    if (!east) throw new Error("Missing east gable facet");

    // Independent facet fitting can move the same ridge endpoints slightly.
    east.points[0]!.y += 0.02;
    east.points[3]!.y += 0.02;

    const measured = measureDrawing(drawing);
    expect(measured.edges.ridge).toBeCloseTo(30, 5);
    expect(measured.perimeter).toBeGreaterThan(149.4);
    expect(measured.perimeter).toBeLessThan(149.6);
  });

  it("measures many spatially separated planes without losing edge totals", () => {
    const template = roofPreset("flat", 10, 10).planes[0];
    if (!template) throw new Error("Missing template plane");
    const planes = Array.from({ length: 40 }, (_, index) => ({
      ...template,
      id: `section-${index}`,
      name: `Section ${index}`,
      points: template.points.map((point) => ({ ...point, x: point.x + index * 20 })),
    }));
    const drawing = { ...roofPreset("flat", 10, 10), planes };
    const measured = measureDrawing(drawing);
    expect(measured.area).toBeCloseTo(4000, 5);
    expect(measured.edges.eave).toBeCloseTo(1600, 5);
    expect(measured.perimeter).toBeCloseTo(1600, 5);
  });

  it("rejects overlapping roof planes", () => {
    const d = roofPreset("flat");
    const p = d.planes[0];
    if (!p) throw new Error("Missing plane");
    d.planes.push({ ...p, id: "duplicate", name: "Duplicate" });
    expect(() => measureDrawing(d)).toThrow("overlaps");
  });
  it("rejects nonplanar edits instead of returning trustworthy totals", () => {
    const d = roofPreset("gable");
    const p = d.planes[0]?.points[3];
    if (!p) throw new Error("Missing vertex");
    p.y += 5;
    expect(() => measureDrawing(d)).toThrow("one roof plane");
  });
  it("counts only pipes and vents as boots when transferring measurements", () => {
    const d = roofPreset("flat");
    d.penetrations = [
      { id: "a", kind: "skylight", x: 0, z: 0, width: 2, length: 4 },
      { id: "b", kind: "pipe", x: 5, z: 0, width: 1, length: 1 },
    ];
    expect(toMaterialReport(d).pipes).toBe(1);
  });
  it("supports the required editable shape configurations", () => {
    for (const shape of ["gable", "hip", "flat", "shed", "mansard", "complex"] as const)
      expect(measureDrawing(roofPreset(shape)).area).toBeGreaterThan(0);
  });
  it("supports a square pyramidal hip roof without degenerate ridge vertices", () => {
    const m = measureDrawing(roofPreset("hip", 30, 30, 6));
    expect(m.planes).toHaveLength(4);
    expect(m.edges.ridge).toBe(0);
    expect(m.area).toBeCloseTo(900 * Math.sqrt(1.25));
  });
  it("keeps complex starter structures distinct from a single gable", () => {
    const d = roofPreset("complex");
    expect(d.planes.length).toBeGreaterThan(2);
    expect(measureDrawing(d).area).toBeGreaterThan(measureDrawing(roofPreset("gable")).area);
  });
  it("calculates perimeter even when unclassified traced edges are used", () => {
    const d = roofPreset("flat", 40, 30);
    const p = d.planes[0];
    if (!p) throw new Error("Missing plane");
    p.edges = p.edges.map(() => "other");
    expect(measureDrawing(d).perimeter).toBe(140);
  });
  it("rejects self-intersecting roof boundaries", () => {
    const d = roofPreset("flat");
    const p = d.planes[0];
    if (!p) throw new Error("Missing plane");
    const a = p.points[1],
      b = p.points[2];
    if (!a || !b) throw new Error("Missing vertices");
    p.points[1] = b;
    p.points[2] = a;
    expect(() => measureDrawing(d)).toThrow("cross");
  });
});

describe("reviewable roof-edge classification suggestions", () => {
  it("suggests both sides of a clear gable ridge without changing the drawing", () => {
    const drawing = roofPreset("gable", 40, 30, 6);
    const west = drawing.planes.find((plane) => plane.id === "West plane");
    const east = drawing.planes.find((plane) => plane.id === "East plane");
    if (!west || !east) throw new Error("Missing gable facets");
    west.edges[1] = "other";
    east.edges[3] = "other";

    const suggestions = suggestSharedEdgeClassifications(drawing);
    expect(suggestions).toEqual([
      { planeId: "West plane", edgeIndex: 1, type: "ridge", sharedWith: "East plane" },
      { planeId: "East plane", edgeIndex: 3, type: "ridge", sharedWith: "West plane" },
    ]);
    expect(west.edges[1]).toBe("other");
    expect(east.edges[3]).toBe("other");
  });

  it("suggests a clear valley on both adjacent facets", () => {
    const drawing = roofPreset("flat", 2, 2);
    const left = drawing.planes[0];
    if (!left) throw new Error("Missing starter facet");
    const leftPlane: RoofPlane = {
      ...left,
      id: "left",
      name: "Left",
      points: [
        { x: -1, y: 1, z: 0 },
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 2 },
        { x: -1, y: 1, z: 2 },
      ],
      edges: ["rake", "other", "rake", "eave"],
    };
    const rightPlane: RoofPlane = {
      ...left,
      id: "right",
      name: "Right",
      points: [
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 1, z: 0 },
        { x: 1, y: 1, z: 2 },
        { x: 0, y: 0, z: 2 },
      ],
      edges: ["rake", "eave", "rake", "other"],
    };
    drawing.planes = [leftPlane, rightPlane];
    expect(suggestSharedEdgeClassifications(drawing)).toEqual([
      { planeId: "left", edgeIndex: 1, type: "valley", sharedWith: "right" },
      { planeId: "right", edgeIndex: 3, type: "valley", sharedWith: "left" },
    ]);
  });

  it("leaves flat and ambiguous shared edges unclassified", () => {
    const drawing = roofPreset("flat", 2, 2);
    expect(suggestSharedEdgeClassifications(drawing)).toEqual([]);

    const gable = roofPreset("gable", 40, 30, 6);
    const west = gable.planes.find((plane) => plane.id === "West plane");
    const east = gable.planes.find((plane) => plane.id === "East plane");
    if (!west || !east) throw new Error("Missing gable facets");
    // A level shared edge is intentionally ambiguous: geometry cannot tell
    // whether it is a ridge, valley, or hip without additional evidence.
    for (const point of [...west.points, ...east.points]) point.y = 10;
    west.edges[1] = "other";
    east.edges[3] = "other";
    expect(suggestSharedEdgeClassifications(gable).filter((item) => item.sharedWith)).toEqual([]);
  });

  it("suggests exterior eaves and rakes from pitched facets", () => {
    const drawing = roofPreset("gable", 40, 30, 6);
    for (const plane of drawing.planes) plane.edges.fill("other");
    const suggestions = suggestSharedEdgeClassifications(drawing);
    expect(suggestions.some((item) => item.type === "eave" && !item.sharedWith)).toBe(true);
    expect(suggestions.some((item) => item.type === "rake" && !item.sharedWith)).toBe(true);
  });

  it("suggests both sides of hip lines on a hip roof", () => {
    const drawing = roofPreset("hip", 40, 30, 6);
    for (const plane of drawing.planes) plane.edges.fill("other");
    const suggestions = suggestSharedEdgeClassifications(drawing);
    const hips = suggestions.filter((item) => item.type === "hip" && item.sharedWith);
    expect(hips.length).toBeGreaterThanOrEqual(4);
    expect(hips.every((item) => Boolean(item.sharedWith))).toBe(true);
  });

  it("returns both sides when only one side of a shared edge needs correction", () => {
    const drawing = roofPreset("gable", 40, 30, 6);
    const west = drawing.planes.find((plane) => plane.id === "West plane");
    const east = drawing.planes.find((plane) => plane.id === "East plane");
    if (!west || !east) throw new Error("Missing gable facets");
    west.edges[1] = "ridge";
    east.edges[3] = "other";
    expect(suggestSharedEdgeClassifications(drawing)).toEqual([
      { planeId: "West plane", edgeIndex: 1, type: "ridge", sharedWith: "East plane" },
      { planeId: "East plane", edgeIndex: 3, type: "ridge", sharedWith: "West plane" },
    ]);
  });

  it("matches a shared ridge when independently traced facet vertices differ within tolerance", () => {
    const drawing = roofPreset("gable", 40, 30, 6);
    const west = drawing.planes.find((plane) => plane.id === "West plane");
    const east = drawing.planes.find((plane) => plane.id === "East plane");
    if (!west || !east) throw new Error("Missing gable facets");

    // Simulate small independent LiDAR/facet-fitting differences along the same ridge.
    east.points[0]!.y += 0.02;
    east.points[3]!.y += 0.02;
    west.edges[1] = "other";
    east.edges[3] = "other";

    expect(suggestSharedEdgeClassifications(drawing)).toEqual([
      { planeId: "West plane", edgeIndex: 1, type: "ridge", sharedWith: "East plane" },
      { planeId: "East plane", edgeIndex: 3, type: "ridge", sharedWith: "West plane" },
    ]);
  });

  it("does not suggest an edge already classified consistently", () => {
    expect(suggestSharedEdgeClassifications(roofPreset("gable", 40, 30, 6))).toEqual([]);
  });
});

describe("roof preset dimension validation", () => {
  it("accepts supported finite dimensions and pitch", () => {
    expect(() => roofPreset("gable", 500, 500, 24)).not.toThrow();
    expect(() => roofPreset("flat", 1, 1, 0)).not.toThrow();
  });
  it.each([
    [0, 30, 6],
    [501, 30, 6],
    [40, 0, 6],
    [40, 501, 6],
    [40, 30, -1],
    [40, 30, 24.01],
    [Number.NaN, 30, 6],
    [40, Number.POSITIVE_INFINITY, 6],
  ])("rejects invalid dimensions (%s, %s, %s)", (width, length, pitch) => {
    expect(() => roofPreset("gable", width, length, pitch)).toThrow();
  });
});

describe("roof edge topology validation", () => {
  it("rejects zero-length roof edges", () => {
    const drawing = roofPreset("flat", 40, 30);
    const plane = drawing.planes[0];
    if (!plane) throw new Error("Missing roof plane");
    plane.points[3] = { ...plane.points[0]! };
    expect(() => measureDrawing(drawing)).toThrow("at least 0.01 feet long");
  });
});

describe("roof penetration dimension validation", () => {
  it("accepts valid penetration dimensions and coordinates", () => {
    const drawing = roofPreset("flat");
    drawing.penetrations = [
      { id: "pipe-1", kind: "pipe", x: -10000, z: 10000, width: 0.1, length: 2000 },
    ];
    expect(() => measureDrawing(drawing)).not.toThrow();
  });

  it.each([
    { x: Number.NaN, z: 0, width: 1, length: 1 },
    { x: 10000.01, z: 0, width: 1, length: 1 },
    { x: 0, z: Number.POSITIVE_INFINITY, width: 1, length: 1 },
    { x: 0, z: 0, width: 0, length: 1 },
    { x: 0, z: 0, width: 2000.01, length: 1 },
    { x: 0, z: 0, width: 1, length: -1 },
  ])("rejects invalid penetration data: %o", (penetration) => {
    const drawing = roofPreset("flat");
    drawing.penetrations = [{ id: "invalid", kind: "vent", ...penetration }];
    expect(() => measureDrawing(drawing)).toThrow();
  });
});

describe("georeferenced address marker", () => {
  it("converts the geocoded address into the trace's local feet coordinate frame", () => {
    const reference = {
      addressLatitude: 25.47,
      addressLongitude: -80.48,
      originLatitude: 25.47,
      originLongitude: -80.48,
    };
    expect(addressPinPosition(reference)).toEqual({ x: 0, z: 0 });
    const east = addressPinPosition({ ...reference, addressLongitude: -80.479 });
    const north = addressPinPosition({ ...reference, addressLatitude: 25.471 });
    expect(east.x).toBeGreaterThan(0);
    expect(east.z).toBe(0);
    expect(north.x).toBe(0);
    expect(north.z).toBeLessThan(0);
    expect(east.x).toBeCloseTo(329.7, 0);
    expect(north.z).toBeCloseTo(-362.7, 0);

    // A newly matched address must be converted relative to the preserved
    // drawing origin, rather than silently pinning to the old geocode.
    const preservedOrigin = {
      ...reference,
      addressLatitude: 25.59946,
      addressLongitude: -80.41797,
      originLatitude: 25.6001,
      originLongitude: -80.4188,
    };
    const matchedPin = addressPinPosition(preservedOrigin);
    expect(matchedPin.x).toBeGreaterThan(0);
    expect(matchedPin.z).toBeGreaterThan(0);
  });

  it("keeps geographic metadata optional for legacy drawings", () => {
    expect(drawingSchema.parse(roofPreset("gable")).geo_reference).toBeUndefined();
  });

  it("rejects invalid latitude or longitude in a saved address anchor", () => {
    expect(() =>
      drawingSchema.parse({
        ...roofPreset("gable"),
        geo_reference: {
          addressLatitude: 91,
          addressLongitude: -80,
          originLatitude: 25,
          originLongitude: -80,
        },
      }),
    ).toThrow();
  });
});

describe("measurement pin position", () => {
  const reference = {
    addressLatitude: 25.47,
    addressLongitude: -80.48,
    originLatitude: 25.47,
    originLongitude: -80.48,
  };
  const drawing = { ...roofPreset("gable"), geo_reference: reference };

  it("projects the confirmed pin into the drawing frame, like the address point", () => {
    // A pin dropped on the geocoded point lands at the origin.
    expect(measurementPinPosition(drawing, { lat: 25.47, lon: -80.48 })).toEqual({ x: 0, z: 0 });
    // East and north of it follow the address projection's axes.
    const east = measurementPinPosition(drawing, { lat: 25.47, lon: -80.479 });
    expect(east!.x).toBeGreaterThan(0);
    expect(east!.z).toBe(0);
    const north = measurementPinPosition(drawing, { lat: 25.471, lon: -80.48 });
    expect(north!.x).toBe(0);
    expect(north!.z).toBeLessThan(0);
  });

  it("is null without a pin or without a geographic frame", () => {
    expect(measurementPinPosition(drawing, null)).toBeNull();
    expect(measurementPinPosition(drawing, undefined)).toBeNull();
    expect(measurementPinPosition(roofPreset("gable"), { lat: 25.47, lon: -80.48 })).toBeNull();
  });
});

describe("automated roof report readiness audit", () => {
  it("flags unclassified boundaries and preliminary measurement basis for review", () => {
    const drawing = roofPreset("gable");
    drawing.planes.forEach((plane) => plane.edges.fill("other"));
    const audit = auditRoofReport(drawing);
    expect(audit.status).toBe("review");
    expect(audit.unclassifiedEdges).toBeGreaterThan(0);
    expect(audit.warnings.some((warning) => warning.includes("unclassified"))).toBe(true);
    expect(audit.warnings.some((warning) => warning.includes("site verified"))).toBe(true);
  });

  it("reports a field-reviewed drawing as ready only when all checks pass", () => {
    const drawing = roofPreset("gable");
    drawing.accuracy = "site_verified";
    drawing.verified = true;
    drawing.geo_reference = {
      addressLatitude: 25.47,
      addressLongitude: -80.48,
      originLatitude: 25.47,
      originLongitude: -80.48,
    };
    expect(auditRoofReport(drawing)).toMatchObject({
      status: "ready",
      blockers: [],
      warnings: [],
      unclassifiedEdges: 0,
      planeCount: 2,
    });
  });

  it("blocks invalid geometry rather than issuing a ready report", () => {
    const drawing = roofPreset("gable");
    const plane = drawing.planes[0]!;
    plane.points[1] = { ...plane.points[0]! };
    const audit = auditRoofReport(drawing);
    expect(audit.status).toBe("blocked");
    expect(audit.blockers.length).toBeGreaterThan(0);
  });
});

describe("per-plane roof report takeoff", () => {
  it("retains plane areas, pitches, and edge lengths for traceable quantities", () => {
    const drawing = roofPreset("gable", 40, 30, 6);
    const rows = roofPlaneTakeoff(drawing);
    const measured = measureDrawing(drawing);
    expect(rows).toHaveLength(2);
    expect(rows.reduce((sum, row) => sum + row.area_sqft, 0)).toBeCloseTo(measured.area, 5);
    expect(rows.reduce((sum, row) => sum + row.area_with_waste_sqft, 0)).toBeCloseTo(
      measured.withWaste,
      5,
    );
    expect(rows.every((row) => row.pitch_rise_per_12 > 0)).toBe(true);
    expect(rows.every((row) => row.edges_lf.ridge > 0)).toBe(true);
    expect(rows.every((row) => row.edges_lf.eave > 0)).toBe(true);
  });

  it("does not merge distinct roof planes into one aggregate row", () => {
    const drawing = roofPreset("hip", 40, 30, 6);
    const rows = roofPlaneTakeoff(drawing);
    expect(rows.map((row) => row.name)).toEqual(drawing.planes.map((plane) => plane.name));
    expect(new Set(rows.map((row) => row.id)).size).toBe(4);
  });
});

describe("per-plane roof report takeoff", () => {
  it("retains plane areas, pitches, waste area, and classified edge lengths", () => {
    const drawing = roofPreset("gable", 40, 30, 6);
    const rows = roofPlaneTakeoff(drawing);
    const measured = measureDrawing(drawing);
    expect(rows).toHaveLength(2);
    expect(rows.reduce((sum, row) => sum + row.area_sqft, 0)).toBeCloseTo(measured.area, 5);
    expect(rows.reduce((sum, row) => sum + row.area_with_waste_sqft, 0)).toBeCloseTo(
      measured.withWaste,
      5,
    );
    expect(rows.every((row) => row.pitch_rise_per_12 > 0)).toBe(true);
    for (const row of rows) {
      const plane = drawing.planes.find((candidate) => candidate.id === row.id)!;
      const perimeter = plane.points.reduce((sum, point, index, points) => {
        const next = points[(index + 1) % points.length]!;
        return sum + Math.hypot(point.x - next.x, point.y - next.y, point.z - next.z);
      }, 0);
      const classified = Object.values(row.edges_lf).reduce((sum, value) => sum + value, 0);
      expect(classified).toBeCloseTo(perimeter, 5);
    }
  });

  it("keeps distinct roof planes as separate report rows", () => {
    const drawing = roofPreset("hip", 40, 30, 6);
    const rows = roofPlaneTakeoff(drawing);
    expect(rows.map((row) => row.name)).toEqual(drawing.planes.map((plane) => plane.name));
    expect(new Set(rows.map((row) => row.id)).size).toBe(4);
  });
});

describe("automatic metal plane runs from measured roof geometry", () => {
  it("transfers eave lengths and sloped panel runs for simple gable facets", () => {
    const drawing = roofPreset("gable", 40, 30, 6);
    const runs = measuredMetalPlaneRuns(drawing);
    expect(runs).toHaveLength(2);
    expect(runs?.[0]?.eaveLengthFt).toBeCloseTo(30, 5);
    expect(runs?.[0]?.panelRunFt).toBeCloseTo(Math.hypot(20, 10), 5);
    expect(toMaterialReport(drawing)).toMatchObject({ metal_plane_runs: runs });
  });

  it("does not fabricate complete panel runs for hip or unclassified facets", () => {
    expect(measuredMetalPlaneRuns(roofPreset("hip", 40, 30, 6))).toBeUndefined();
    const drawing = roofPreset("gable");
    drawing.planes[0]!.edges[1] = "other";
    expect(measuredMetalPlaneRuns(drawing)).toBeUndefined();
  });

  it("does not attach metal panel runs to non-metal roof reports", () => {
    const drawing = roofPreset("gable");
    drawing.roof_type = "Shingle Roof";
    expect(measuredMetalPlaneRuns(drawing)).toBeUndefined();
    expect(toMaterialReport(drawing)).not.toHaveProperty("metal_plane_runs");
  });
});

describe("sketch placement audit (Fredy, 2026-11-30)", () => {
  it("passes a clean drawing: every seam sits on its planes' intersection", () => {
    const audit = auditDrawingPlacement(roofPreset("gable", 40, 30, 6));
    expect(audit.flags).toEqual([]);
    expect(audit.checkedPairs).toBe(1);
    expect(audit.worstDevFt).toBe(0);
  });

  it("flags a ridge pulled off its feature, grouped by facet pair", () => {
    const drawing = roofPreset("gable", 40, 30, 6);
    const plane = drawing.planes[0]!;
    const ridgeIndex = plane.edges.findIndex((edge) => edge === "ridge");
    expect(ridgeIndex).toBeGreaterThanOrEqual(0);
    const point = plane.points[ridgeIndex]!;
    plane.points[ridgeIndex] = { ...point, y: point.y + 2 };
    const audit = auditDrawingPlacement(drawing);
    expect(audit.flags).toHaveLength(1);
    const flag = audit.flags[0]!;
    expect(flag.edgeType).toBe("ridge");
    expect(flag.maxDevFt).toBeCloseTo(1.92, 1);
    expect(flag.flaggedLengthFt).toBeCloseTo(30.07, 1);
    expect(flag.totalLengthFt).toBeCloseTo(30.07, 1);
  });

  it("skips parallel planes instead of flagging a meaningless intersection", () => {
    // A flat roof's facets share one plane: no intersection line to
    // check against, so the audit must not crash or flag.
    const audit = auditDrawingPlacement(roofPreset("flat", 40, 30, 0));
    expect(audit.flags).toEqual([]);
  });

  it("centres the CHECK ring on the worst segment, not its endpoint", () => {
    // The worst point is the flagged segment's endpoint — where the
    // seam meets the eave — so a ring there reads as marking the
    // eave. The ring centre must be the segment's midpoint, on the
    // offending line itself (Fredy, 2026-12-04: rings sat on the
    // wrong line).
    const drawing = roofPreset("gable", 40, 30, 6);
    const plane = drawing.planes[0]!;
    const ridgeIndex = plane.edges.findIndex((edge) => edge === "ridge");
    expect(ridgeIndex).toBeGreaterThanOrEqual(0);
    const point = plane.points[ridgeIndex]!;
    plane.points[ridgeIndex] = { ...point, y: point.y + 2 };
    const audit = auditDrawingPlacement(drawing);
    expect(audit.flags).toHaveLength(1);
    const flag = audit.flags[0]!;
    expect(flag.worstPoint.x).toBeCloseTo(point.x, 5);
    expect(flag.worstPoint.z).toBeCloseTo(point.z, 5);
    const other = plane.points[(ridgeIndex + 1) % plane.points.length]!;
    expect(flag.ringPoint.x).toBeCloseTo((point.x + other.x) / 2, 5);
    expect(flag.ringPoint.z).toBeCloseTo((point.z + other.z) / 2, 5);
  });

  it("skips a step border instead of flagging it as a seam", () => {
    // Two near-parallel surfaces offset by 2 ft along their whole
    // shared border never meet there: there is no intersection line
    // to be off from. The service's placement audit excludes step
    // borders (_pair_step_signature); without the same skip here,
    // the distance to the far-away intersection line reads tens of
    // metres and the pair is flagged (Miramar facet-5/facet-7 read
    // 31.7 m before this fix).
    const template = roofPreset("flat", 40, 30, 0).planes[0]!;
    const lower = {
      ...template,
      id: "lower",
      name: "Lower",
      points: [
        { x: -20, y: 10, z: -15 },
        { x: 0, y: 10, z: -15 },
        { x: 0, y: 10, z: 15 },
        { x: -20, y: 10, z: 15 },
      ],
    };
    const upper = {
      ...template,
      id: "upper",
      name: "Upper",
      points: [
        { x: 0, y: 12, z: -15 },
        { x: 20, y: 12.9, z: -15 },
        { x: 20, y: 12.9, z: 15 },
        { x: 0, y: 12, z: 15 },
      ],
    };
    const drawing = { ...roofPreset("flat", 40, 30, 0), planes: [lower, upper] };
    const audit = auditDrawingPlacement(drawing);
    expect(audit.flags).toEqual([]);
  });

  // A mixed seam: one pair's shared border carrying a crease stretch
  // and a vertical-offset stretch. West slope y = 20 + 0.5x, east
  // slope y = 20 − 0.5x; they meet along x = 0. The south stretch of
  // the seam sits on that line (a true crease, heights agree). The
  // north stretch jogs to x = 4, where each ring carries its own
  // surface's height (22 on the west slope, 18 on the east): the
  // surfaces are 4 ft apart there — an offset junction in plan, not
  // a crease — so its 4.47 ft distance to the crease line is not a
  // placement error. The jog segment between them is scored (its
  // height disagreement vanishes at the crease end).
  const mixedSeamDrawing = (eastNorthHeight: number) => {
    const template = roofPreset("flat", 40, 30, 0).planes[0]!;
    const west = {
      ...template,
      id: "west",
      name: "West",
      points: [
        { x: -20, y: 10, z: -15 },
        { x: 0, y: 20, z: -15 },
        { x: 0, y: 20, z: 0 },
        { x: 4, y: 22, z: 0 },
        { x: 4, y: 22, z: 15 },
        { x: -20, y: 10, z: 15 },
      ],
      edges: ["eave", "ridge", "ridge", "ridge", "eave", "rake"] as typeof template.edges,
    };
    const east = {
      ...template,
      id: "east",
      name: "East",
      points: [
        { x: 0, y: 20, z: -15 },
        { x: 20, y: 10, z: -15 },
        { x: 20, y: 10, z: 15 },
        { x: 4, y: eastNorthHeight, z: 15 },
        { x: 4, y: eastNorthHeight, z: 0 },
        { x: 0, y: 20, z: 0 },
      ],
      edges: ["eave", "rake", "eave", "ridge", "ridge", "ridge"] as typeof template.edges,
    };
    return { ...roofPreset("flat", 40, 30, 0), planes: [west, east] };
  };

  it("scores a mixed seam on its crease stretch only", () => {
    // East ring on its own plane (y = 18 at x = 4): the north
    // stretch is an offset junction and must not be flagged, however
    // far its plan path sits from the crease line. Only the jog
    // segment (4 ft) is scored and flagged.
    const audit = auditDrawingPlacement(mixedSeamDrawing(18));
    expect(audit.checkedPairs).toBe(1);
    expect(audit.flags).toHaveLength(1);
    const flag = audit.flags[0]!;
    expect(flag.totalLengthFt).toBeCloseTo(34, 0);
    expect(flag.flaggedLengthFt).toBeCloseTo(4, 0);
    expect(flag.maxDevFt).toBeCloseTo(4.47, 1);
  });

  it("still flags the displaced stretch when the heights agree", () => {
    // Same plan geometry, but the east ring carries the west
    // surface's heights along the north stretch (y = 22): now the
    // stretch is a shared crease drawn 4 ft off its line, and it
    // must be flagged — the skip is driven by the height evidence,
    // not by the plan displacement.
    const audit = auditDrawingPlacement(mixedSeamDrawing(22));
    expect(audit.flags).toHaveLength(1);
    expect(audit.flags[0]!.flaggedLengthFt).toBeGreaterThan(14);
  });

  it("skips a wholly offset seam between non-parallel planes", () => {
    // Two pitched planes (gradient difference 0.75 — far outside the
    // step-border signature, so the pair-level skip cannot see it)
    // whose shared border is offset by 2 ft along its whole length:
    // the surfaces never meet there, and the border's 2.67 ft
    // distance to the intersection line is not a placement error.
    const template = roofPreset("flat", 40, 30, 0).planes[0]!;
    const lower = {
      ...template,
      id: "lower2",
      name: "Lower",
      points: [
        { x: -20, y: 10, z: -15 },
        { x: 0, y: 20, z: -15 },
        { x: 0, y: 20, z: 15 },
        { x: -20, y: 10, z: 15 },
      ],
      edges: ["eave", "ridge", "eave", "rake"] as typeof template.edges,
    };
    const upper = {
      ...template,
      id: "upper2",
      name: "Upper",
      points: [
        { x: 0, y: 22, z: -15 },
        { x: 20, y: 17, z: -15 },
        { x: 20, y: 17, z: 15 },
        { x: 0, y: 22, z: 15 },
      ],
      edges: ["ridge", "eave", "rake", "eave"] as typeof template.edges,
    };
    const drawing = { ...roofPreset("flat", 40, 30, 0), planes: [lower, upper] };
    const audit = auditDrawingPlacement(drawing);
    expect(audit.checkedPairs).toBe(1);
    expect(audit.flags).toEqual([]);
  });
});
