import { describe, expect, it } from "vitest";
import {
  defaultSampleName,
  drawingSampleSaveInputSchema,
  drawingSampleStrokesSchema,
  outerBoundaryPolylines,
  parseDrawingSampleStrokes,
  sampleBounds,
  sampleTotalLengthFt,
  simplifyFreehandPoints,
  strokeLengthFt,
  translateSampleStrokes,
  SAMPLE_EDGE_PICKER_ORDER,
  SAMPLE_EDGE_STYLES,
  type SampleStroke,
} from "@/lib/drawing-samples";
import type { RoofDrawing } from "@/lib/roof-geometry";

// Two gable facets sharing a ridge — the sketch-editor fixture.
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
};

const ridgeStroke: SampleStroke = {
  id: "stroke-1",
  type: "ridge",
  tool: "segment",
  points: [
    { x: 0, z: 15 },
    { x: 40, z: 15 },
  ],
};

const stepStroke: SampleStroke = {
  id: "stroke-2",
  type: "step",
  tool: "freehand",
  points: [
    { x: 5, z: 5 },
    { x: 8, z: 5 },
    { x: 8, z: 9 },
  ],
};

describe("drawing sample strokes — storage round-trip", () => {
  it("validates strokes through the storage schema and parses them back unchanged", () => {
    const strokes = [ridgeStroke, stepStroke];
    const validated = drawingSampleStrokesSchema.parse(strokes);
    // Simulate the jsonb round-trip (Postgres returns parsed JSON).
    const stored = JSON.parse(JSON.stringify(validated));
    expect(parseDrawingSampleStrokes(stored)).toEqual(strokes);
  });

  it("drops malformed strokes on read-back instead of failing the sample", () => {
    const stored = [
      ridgeStroke,
      { id: "bad", type: "pitch_change", tool: "freehand", points: [{ x: 0, z: 0 }] },
      { id: "bad-2", type: "hip", tool: "freehand", points: [{ x: 0, z: 0 }] },
      "nonsense",
      null,
    ];
    expect(parseDrawingSampleStrokes(stored)).toEqual([ridgeStroke]);
    expect(parseDrawingSampleStrokes("not an array")).toEqual([]);
    expect(parseDrawingSampleStrokes(null)).toEqual([]);
  });

  it("rejects a save payload with no strokes or an over-long name", () => {
    const base = {
      property_id: "00000000-0000-4000-8000-000000000001",
      name: "Sample — test",
      strokes: [ridgeStroke],
    };
    expect(drawingSampleSaveInputSchema.safeParse(base).success).toBe(true);
    expect(drawingSampleSaveInputSchema.safeParse({ ...base, strokes: [] }).success).toBe(false);
    expect(drawingSampleSaveInputSchema.safeParse({ ...base, name: "x".repeat(121) }).success).toBe(
      false,
    );
    expect(
      drawingSampleSaveInputSchema.safeParse({ ...base, property_id: "not-a-uuid" }).success,
    ).toBe(false);
  });
});

describe("sample edge classes", () => {
  it("offers exactly the service vocabulary plus step, each with a style", () => {
    expect(SAMPLE_EDGE_PICKER_ORDER).toEqual(["ridge", "hip", "valley", "eave", "rake", "step"]);
    for (const type of SAMPLE_EDGE_PICKER_ORDER) {
      expect(SAMPLE_EDGE_STYLES[type].label.length).toBeGreaterThan(0);
      expect(SAMPLE_EDGE_STYLES[type].color).toMatch(/^#[0-9A-Fa-f]{6}$/);
    }
    // Step is blue — the colour Fredy's reference sketches use.
    expect(SAMPLE_EDGE_STYLES.step.color).toBe("#2563EB");
  });

  it("keeps the five measured classes on the drawing palette", () => {
    expect(SAMPLE_EDGE_STYLES.ridge.color).toBe("#9333EA");
    expect(SAMPLE_EDGE_STYLES.hip.color).toBe("#B45309");
    expect(SAMPLE_EDGE_STYLES.valley.color).toBe("#EC4899");
    expect(SAMPLE_EDGE_STYLES.eave.color).toBe("#DC2626");
    expect(SAMPLE_EDGE_STYLES.rake.color).toBe("#6B7280");
  });
});

describe("stroke geometry helpers", () => {
  it("measures plan lengths per stroke and in total", () => {
    expect(strokeLengthFt(ridgeStroke)).toBe(40);
    expect(strokeLengthFt(stepStroke)).toBe(7);
    expect(sampleTotalLengthFt([ridgeStroke, stepStroke])).toBe(47);
  });

  it("bounds the strokes", () => {
    expect(sampleBounds([ridgeStroke, stepStroke])).toEqual({
      minX: 0,
      maxX: 40,
      minZ: 5,
      maxZ: 15,
    });
    expect(sampleBounds([])).toBeNull();
  });

  it("thins a freehand capture but always keeps the last point", () => {
    const raw = [
      { x: 0, z: 0 },
      { x: 0.05, z: 0 },
      { x: 0.4, z: 0 },
      { x: 0.45, z: 0 },
      { x: 2, z: 0 },
    ];
    expect(simplifyFreehandPoints(raw, 0.3)).toEqual([
      { x: 0, z: 0 },
      { x: 0.4, z: 0 },
      { x: 2, z: 0 },
    ]);
    expect(simplifyFreehandPoints(raw, 0)).toEqual(raw);
  });

  it("names samples with the Sample — date pattern", () => {
    const name = defaultSampleName(new Date(2026, 11, 8, 19, 45));
    expect(name.startsWith("Sample — ")).toBe(true);
    expect(name).toContain("Dec");
    expect(name).toContain("2026");
  });
});

describe("outer boundary polylines", () => {
  it("returns the two-gable outline as one closed ring without the shared ridge", () => {
    const polylines = outerBoundaryPolylines(drawing);
    expect(polylines).toHaveLength(1);
    const ring = polylines[0]!;
    // The ring walks the outer rectangle 0..40 × 0..30 and closes.
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    const xs = ring.map((p) => p.x);
    const zs = ring.map((p) => p.z);
    expect(Math.min(...xs)).toBe(0);
    expect(Math.max(...xs)).toBe(40);
    expect(Math.min(...zs)).toBe(0);
    expect(Math.max(...zs)).toBe(30);
    // No boundary point sits on the shared ridge (z = 15) except at
    // the rake ends where the ridge meets the outline.
    const onRidge = ring.filter((p) => p.z === 15 && p.x > 0 && p.x < 40);
    expect(onRidge).toHaveLength(0);
  });
});

describe("translateSampleStrokes (sample group move)", () => {
  it("moves every stroke by the same delta and changes no length", () => {
    const strokes: SampleStroke[] = [
      ridgeStroke,
      {
        id: "stroke-2",
        type: "valley",
        tool: "freehand",
        points: [
          { x: 2, z: 3 },
          { x: 8, z: 9 },
          { x: 14, z: 9 },
        ],
      },
    ];
    const next = translateSampleStrokes(strokes, 4, -1);
    expect(next[0]?.points).toEqual([
      { x: 4, z: 14 },
      { x: 44, z: 14 },
    ]);
    expect(next[1]?.points[1]).toEqual({ x: 12, z: 8 });
    for (let i = 0; i < strokes.length; i++) {
      expect(strokeLengthFt(next[i]!)).toBeCloseTo(strokeLengthFt(strokes[i]!), 9);
    }
    expect(sampleTotalLengthFt(next)).toBeCloseTo(sampleTotalLengthFt(strokes), 9);
    // The originals are untouched.
    expect(strokes[0]?.points[0]).toEqual({ x: 0, z: 15 });
  });
  it("is a no-op (same array) for a zero delta", () => {
    const strokes = [ridgeStroke];
    expect(translateSampleStrokes(strokes, 0, 0)).toBe(strokes);
  });
});
