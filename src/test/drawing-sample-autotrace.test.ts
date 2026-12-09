import { describe, expect, it } from "vitest";
import {
  anchorTraceToHouse,
  convexHullPx,
  detectTraceSegments,
  distanceToPolylines,
  grayscaleValues,
  pointInPolygonPx,
  sobelEdgeMagnitude,
  type RgbImageData,
  type TracedSegment,
} from "@/lib/drawing-sample-autotrace";
import {
  planProject,
  planViewTransform,
  sampleFileStem,
  sampleLegendRows,
} from "@/lib/drawing-sample-export";
import type { DrawingSample, SampleStroke } from "@/lib/drawing-samples";
import type { RoofDrawing } from "@/lib/roof-geometry";

/** Synthetic aerial: a bright rectangle outline (the "roof") with
 * one interior seam line, on a dark background. */
function syntheticAerial(): RgbImageData {
  const width = 200;
  const height = 160;
  const data = new Uint8ClampedArray(width * height * 4);
  const set = (x: number, y: number, v: number) => {
    const offset = (y * width + x) * 4;
    data[offset] = v;
    data[offset + 1] = v;
    data[offset + 2] = v;
    data[offset + 3] = 255;
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) set(x, y, 20);
  // Rectangle outline (40,30)-(160,130), 3px walls, plus seam x=100.
  for (let x = 40; x <= 160; x++) for (const y of [30, 31, 32, 128, 129, 130]) set(x, y, 235);
  for (let y = 30; y <= 130; y++) {
    for (const x of [40, 41, 42, 158, 159, 160]) set(x, y, 235);
    set(100, y, 235);
    set(101, y, 235);
  }
  return { data, width, height };
}

describe("auto trace edge detection", () => {
  it("builds a grayscale + Sobel edge map that peaks on the rectangle walls", () => {
    const image = syntheticAerial();
    const gray = grayscaleValues(image);
    expect(gray[30 * 200 + 40]).toBeGreaterThan(200);
    expect(gray[80 * 200 + 80]).toBeLessThan(40);
    const magnitude = sobelEdgeMagnitude(gray, image.width, image.height);
    // On the top wall's boundary the gradient is strong; deep in
    // the interior it is flat.
    expect(magnitude[29 * 200 + 100]).toBeGreaterThan(300);
    expect(magnitude[80 * 200 + 70]).toBe(0);
  });

  it("detects the rectangle's long straight edges as segments", () => {
    const segments = detectTraceSegments(syntheticAerial(), { minLengthPx: 40 });
    expect(segments.length).toBeGreaterThanOrEqual(3);
    const nearTop = segments.find(
      (s) => Math.abs(s.y1 - 31) <= 4 && Math.abs(s.y2 - 31) <= 4 && s.lengthPx >= 90,
    );
    expect(nearTop, "a long segment along the top wall").toBeTruthy();
    const nearSeam = segments.find(
      (s) => Math.abs(s.x1 - 100) <= 4 && Math.abs(s.x2 - 100) <= 4 && s.lengthPx >= 70,
    );
    expect(nearSeam, "a long segment along the interior seam").toBeTruthy();
    // Longest first.
    for (let i = 1; i < segments.length; i++) {
      expect(segments[i]!.lengthPx).toBeLessThanOrEqual(segments[i - 1]!.lengthPx);
    }
  });

  it("finds nothing in a flat image", () => {
    const flat: RgbImageData = {
      width: 60,
      height: 60,
      data: new Uint8ClampedArray(60 * 60 * 4).fill(128),
    };
    expect(detectTraceSegments(flat, { minLengthPx: 20 })).toEqual([]);
  });

  it("measures point-to-polyline distance for outline classification", () => {
    const outline = [
      [
        { x: 0, z: 0 },
        { x: 40, z: 0 },
        { x: 40, z: 30 },
      ],
    ];
    expect(distanceToPolylines({ x: 20, z: 3 }, outline)).toBeCloseTo(3);
    expect(distanceToPolylines({ x: 20, z: 15 }, outline)).toBeCloseTo(15);
    expect(distanceToPolylines({ x: 20, z: 15 }, [])).toBe(Infinity);
  });
});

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
  ],
  penetrations: [],
  waste: 10,
  roof_type: "Shingle Roof",
  notes: "",
  condition: "",
  verified: true,
};

const strokes: SampleStroke[] = [
  {
    id: "a",
    type: "ridge",
    tool: "segment",
    points: [
      { x: 0, z: 15 },
      { x: 40, z: 15 },
    ],
  },
  {
    id: "b",
    type: "step",
    tool: "freehand",
    points: [
      { x: 5, z: 5 },
      { x: 8, z: 5 },
      { x: 8, z: 9 },
    ],
  },
];

const sample: DrawingSample = {
  id: "sample-1",
  name: "Sample — Dec 8, 2026, 7:45 AM",
  strokes,
  createdAt: "2026-12-08T12:45:00Z",
};

/** A street scene: the job's house (bright outline + one seam),
 * a NEIGHBOUR's house just as bright, and a long driveway line.
 * Raw detection sees all of it; the anchored trace must propose
 * only the job's house. */
function syntheticStreet(): RgbImageData {
  const width = 480;
  const height = 360;
  const data = new Uint8ClampedArray(width * height * 4);
  const set = (x: number, y: number, v: number) => {
    const offset = (y * width + x) * 4;
    data[offset] = v;
    data[offset + 1] = v;
    data[offset + 2] = v;
    data[offset + 3] = 255;
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) set(x, y, 20);
  const rect = (x0: number, y0: number, x1: number, y1: number, seamX: number) => {
    for (let x = x0; x <= x1; x++)
      for (const y of [y0, y0 + 1, y0 + 2, y1 - 2, y1 - 1, y1]) set(x, y, 235);
    for (let y = y0; y <= y1; y++) {
      for (const x of [x0, x0 + 1, x0 + 2, x1 - 2, x1 - 1, x1]) set(x, y, 235);
      set(seamX, y, 235);
      set(seamX + 1, y, 235);
    }
  };
  rect(40, 40, 200, 160, 120); // the job's house
  rect(300, 180, 440, 300, 370); // the neighbour's house
  for (let x = 20; x <= 460; x++) for (const y of [328, 329, 330]) set(x, y, 235); // driveway
  return { data, width, height };
}

const midpoint = (s: TracedSegment) => ({ x: (s.x1 + s.x2) / 2, y: (s.y1 + s.y2) / 2 });
const TARGET = [
  { x: 40, y: 40 },
  { x: 200, y: 40 },
  { x: 200, y: 160 },
  { x: 40, y: 160 },
];

describe("auto trace house anchoring (Fredy, 2026-12-08)", () => {
  it("raw detection really does see the whole street — the spray the anchor must tame", () => {
    const segments = detectTraceSegments(syntheticStreet(), { minLengthPx: 40 });
    // A long segment on the NEIGHBOUR's house exists in the raw set.
    expect(segments.some((s) => midpoint(s).x > 280 && midpoint(s).y > 170)).toBe(true);
    // And one along the driveway.
    expect(segments.some((s) => Math.abs(midpoint(s).y - 329) <= 5 && s.lengthPx > 200)).toBe(true);
  });

  it("with a measurement footprint, only the job house's lines and corners come back", () => {
    const segments = detectTraceSegments(syntheticStreet(), { minLengthPx: 40 });
    const anchored = anchorTraceToHouse(segments, {
      footprintsPx: [TARGET],
      marginPx: 8,
      cornerSnapPx: 16,
    });
    const all = [...anchored.outline, ...anchored.interior];
    expect(all.length).toBeGreaterThanOrEqual(3);
    // Nothing proposed belongs to the neighbour or the driveway.
    for (const segment of all) {
      const mid = midpoint(segment);
      expect(mid.x).toBeLessThan(240);
      expect(mid.y).toBeLessThan(200);
    }
    // The interior seam of the job house is found.
    expect(
      anchored.interior.some((s) => Math.abs(s.x1 - 120) <= 5 && Math.abs(s.x2 - 120) <= 5),
    ).toBe(true);
    // Corners: the house's own four corners, near the true ones.
    expect(anchored.corners).toHaveLength(4);
    for (const corner of TARGET) {
      expect(anchored.corners.some((c) => Math.hypot(c.x - corner.x, c.y - corner.y) <= 8)).toBe(
        true,
      );
    }
  });

  it("with only the geocoded address point, the building around it is segmented — the neighbour is still excluded", () => {
    const segments = detectTraceSegments(syntheticStreet(), { minLengthPx: 40 });
    const anchored = anchorTraceToHouse(segments, {
      addressPx: { x: 120, y: 100 },
      radiusPx: 150,
      marginPx: 8,
      cornerSnapPx: 20,
    });
    const all = [...anchored.outline, ...anchored.interior];
    expect(all.length).toBeGreaterThanOrEqual(3);
    for (const segment of all) {
      const mid = midpoint(segment);
      expect(mid.x).toBeLessThan(240);
      expect(mid.y).toBeLessThan(200);
    }
    expect(anchored.corners.length).toBeGreaterThanOrEqual(4);
    for (const corner of TARGET) {
      expect(anchored.corners.some((c) => Math.hypot(c.x - corner.x, c.y - corner.y) <= 12)).toBe(
        true,
      );
    }
  });

  it("with no anchor at all, nothing is proposed", () => {
    const segments = detectTraceSegments(syntheticStreet(), { minLengthPx: 40 });
    expect(anchorTraceToHouse(segments, {})).toEqual({
      outline: [],
      interior: [],
      corners: [],
      ring: [],
    });
  });

  it("point-in-polygon and hull basics", () => {
    expect(pointInPolygonPx({ x: 120, y: 100 }, TARGET)).toBe(true);
    expect(pointInPolygonPx({ x: 370, y: 240 }, TARGET)).toBe(false);
    const hull = convexHullPx([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
      { x: 5, y: 5 },
    ]);
    expect(hull).toHaveLength(4);
  });
});

describe("sample export helpers", () => {
  it("fits the drawing + strokes into the plan view with margin", () => {
    const transform = planViewTransform(drawing, strokes, 800, 600, 8);
    const min = planProject(transform, { x: -8, z: -8 });
    expect(min.px).toBeCloseTo(0);
    expect(min.py).toBeCloseTo(0);
    const inside = planProject(transform, { x: 20, z: 7 });
    expect(inside.px).toBeGreaterThan(0);
    expect(inside.px).toBeLessThan(800);
    expect(inside.py).toBeGreaterThan(0);
    expect(inside.py).toBeLessThan(600);
    // Square pixels: a 10 ft run in x equals 10 ft in z on screen.
    const a = planProject(transform, { x: 0, z: 0 });
    const b = planProject(transform, { x: 10, z: 0 });
    const c = planProject(transform, { x: 0, z: 10 });
    expect(b.px - a.px).toBeCloseTo(c.py - a.py);
  });

  it("summarises the legend by class with plan lengths", () => {
    const rows = sampleLegendRows(sample);
    expect(rows).toEqual([
      { label: "Ridge", color: "#9333EA", lengthFt: 40 },
      { label: "Step", color: "#2563EB", lengthFt: 7 },
    ]);
  });

  it("makes filesystem-safe download stems", () => {
    expect(sampleFileStem("Sample — Dec 8, 2026, 7:45 AM")).toBe("sample-dec-8-2026-7-45-am");
    expect(sampleFileStem("!!!")).toBe("sample-drawing");
  });
});
