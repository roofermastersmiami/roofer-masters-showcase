import { describe, expect, it } from "vitest";
import {
  detectTraceSegments,
  distanceToPolylines,
  grayscaleValues,
  sobelEdgeMagnitude,
  type RgbImageData,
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
