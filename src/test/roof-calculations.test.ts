import { describe, it, expect } from "vitest";

import {
  degreesToPitchRise,
  pitchRiseToDegrees,
  squareMetersToSquareFeet,
  squareFeetToSquares,
  projectedAreaToSurfaceArea,
  polygonAreaSqFt,
  calculateRoofSummary,
  measuredEdgeTotalsToInputs,
} from "../lib/roof-calculations";

describe("Roof calculation helpers", () => {
  it("converts pitch degrees to rise per 12", () => {
    expect(degreesToPitchRise(45)).toBeCloseTo(12);
  });

  it("converts pitch rise to degrees", () => {
    expect(pitchRiseToDegrees(12)).toBeCloseTo(45);
  });

  it("converts square meters to square feet", () => {
    expect(squareMetersToSquareFeet(1)).toBeCloseTo(10.7639, 3);
  });

  it("converts square feet to roofing squares", () => {
    expect(squareFeetToSquares(1000)).toBe(10);
  });

  it("calculates sloped area from projected area", () => {
    expect(projectedAreaToSurfaceArea(100, 12)).toBeCloseTo(141.421356);
  });

  it("does not apply pitch twice to surface area", () => {
    const result = calculateRoofSummary({
      facets: [
        {
          id: "plane-1",
          surfaceAreaSqFt: 1000,
          pitchRisePer12: 12,
        },
      ],
      wastePercent: 0,
    });

    expect(result.facetSurfaceAreaSqFt).toBe(1000);
  });

  it("calculates waste and rounds order squares up", () => {
    const result = calculateRoofSummary({
      facets: [
        {
          id: "plane-1",
          surfaceAreaSqFt: 1000,
        },
      ],
      wastePercent: 10,
    });

    expect(result.wasteAreaSqFt).toBe(100);
    expect(result.totalAreaWithWasteSqFt).toBe(1100);
    expect(result.orderSquares).toBe(11);
  });

  it("uses canonical measured edge totals without re-identifying shared boundaries", () => {
    const measuredEdges = measuredEdgeTotalsToInputs({
      eave: 80,
      rake: 0,
      ridge: 20,
      hip: 0,
      valley: 0,
      pitch_change: 0,
      other: 0,
    });
    const result = calculateRoofSummary({
      facets: [
        { id: "west", surfaceAreaSqFt: 500 },
        { id: "east", surfaceAreaSqFt: 500 },
      ],
      edges: measuredEdges,
      wastePercent: 10,
    });

    expect(result.linearFeet.eave).toBe(80);
    expect(result.linearFeet.ridge).toBe(20);
    expect(result.totalUniqueEdgeFeet).toBe(100);
  });

  it("folds step/wall totals into other instead of throwing on an unknown type", () => {
    // measureDrawing's totals carry Step and Wall as their own keys
    // since the RoofSnap-workspace rebuild; the takeoff helper only
    // knows the seven service buckets, and the service folds
    // step/wall into "other" — so must this adapter.
    const measuredEdges = measuredEdgeTotalsToInputs({
      eave: 80,
      rake: 0,
      ridge: 20,
      hip: 0,
      valley: 0,
      pitch_change: 0,
      other: 5,
      step: 37.9,
      wall: 6.7,
    } as never);
    expect(measuredEdges.map((edge) => edge.type)).not.toContain("step");
    expect(measuredEdges.map((edge) => edge.type)).not.toContain("wall");
    const result = calculateRoofSummary({
      facets: [
        { id: "west", surfaceAreaSqFt: 500 },
        { id: "east", surfaceAreaSqFt: 500 },
      ],
      edges: measuredEdges,
      wastePercent: 10,
    });
    expect(result.linearFeet.other).toBeCloseTo(49.6, 6);
    expect(result.linearFeet.eave).toBe(80);
    expect(result.totalUniqueEdgeFeet).toBeCloseTo(149.6, 6);
  });

  it("counts shared edges only once", () => {
    const result = calculateRoofSummary({
      facets: [
        { id: "a", surfaceAreaSqFt: 500 },
        { id: "b", surfaceAreaSqFt: 500 },
      ],
      edges: [
        { id: "shared-1", type: "ridge", lengthFt: 20 },
        { id: "shared-1", type: "ridge", lengthFt: 20 },
      ],
    });

    expect(result.linearFeet.ridge).toBe(20);
    expect(result.totalUniqueEdgeFeet).toBe(20);
  });

  it("rejects conflicting shared edge measurements", () => {
    expect(() =>
      calculateRoofSummary({
        facets: [{ id: "a", surfaceAreaSqFt: 500 }],
        edges: [
          { id: "shared-1", type: "ridge", lengthFt: 20 },
          { id: "shared-1", type: "hip", lengthFt: 25 },
        ],
      }),
    ).toThrow();
  });

  it("calculates polygon area", () => {
    expect(
      polygonAreaSqFt([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 },
        { x: 0, y: 10 },
      ]),
    ).toBe(100);
  });

  it("rejects duplicate roof facet ids", () => {
    expect(() =>
      calculateRoofSummary({
        facets: [
          { id: "plane-1", surfaceAreaSqFt: 500 },
          { id: "plane-1", surfaceAreaSqFt: 500 },
        ],
      }),
    ).toThrow("Duplicate roof facet id");
  });

  it("rejects empty roof facet and edge ids", () => {
    expect(() =>
      calculateRoofSummary({
        facets: [{ id: " ", surfaceAreaSqFt: 500 }],
      }),
    ).toThrow("non-empty id");

    expect(() =>
      calculateRoofSummary({
        facets: [{ id: "plane-1", surfaceAreaSqFt: 500 }],
        edges: [{ id: "", type: "ridge", lengthFt: 10 }],
      }),
    ).toThrow("non-empty id");
  });

  it("rejects area totals that overflow finite numeric range", () => {
    expect(() =>
      calculateRoofSummary({
        facets: [
          { id: "plane-1", surfaceAreaSqFt: Number.MAX_VALUE },
          { id: "plane-2", surfaceAreaSqFt: Number.MAX_VALUE },
        ],
      }),
    ).toThrow("supported range");
  });

  it("rejects ambiguous area inputs", () => {
    expect(() =>
      calculateRoofSummary({
        facets: [
          {
            id: "plane-1",
            surfaceAreaSqFt: 1000,
            projectedAreaSqFt: 900,
          },
        ],
      }),
    ).toThrow();
  });

  it("rejects invalid waste percentages", () => {
    expect(() =>
      calculateRoofSummary({
        facets: [{ id: "plane-1", surfaceAreaSqFt: 1000 }],
        wastePercent: 60,
      }),
    ).toThrow();
  });
  it("rounds material orders upward to exact one-third-square increments", () => {
    const result = calculateRoofSummary({
      facets: [{ id: "plane-1", surfaceAreaSqFt: 101 }],
      wastePercent: 0,
    });
    expect(result.orderSquares).toBe(4 / 3);
  });

  it("rejects roofing square order calculations that overflow", () => {
    expect(() =>
      calculateRoofSummary({
        facets: [{ id: "large", surfaceAreaSqFt: Number.MAX_VALUE }],
        wastePercent: 0,
      }),
    ).toThrow("order exceeds the supported range");
  });

  it("rejects geometry conversions and polygon calculations that overflow", () => {
    expect(() => squareMetersToSquareFeet(Number.MAX_VALUE)).toThrow("supported range");
    expect(() => projectedAreaToSurfaceArea(Number.MAX_VALUE, 12)).toThrow("supported range");
    expect(() =>
      polygonAreaSqFt([
        { x: Number.MAX_VALUE, y: Number.MAX_VALUE },
        { x: -Number.MAX_VALUE, y: Number.MAX_VALUE },
        { x: 0, y: -Number.MAX_VALUE },
      ]),
    ).toThrow("supported range");
  });

  it("rejects unsupported edge types and overflowing total edge length", () => {
    expect(() =>
      calculateRoofSummary({
        facets: [{ id: "plane-1", surfaceAreaSqFt: 100 }],
        edges: [{ id: "bad", type: "toString" as never, lengthFt: 10 }],
      }),
    ).toThrow("unsupported type");

    expect(() =>
      calculateRoofSummary({
        facets: [{ id: "plane-1", surfaceAreaSqFt: 100 }],
        edges: [
          { id: "edge-1", type: "ridge", lengthFt: Number.MAX_VALUE },
          { id: "edge-2", type: "ridge", lengthFt: Number.MAX_VALUE },
        ],
      }),
    ).toThrow("supported range");
  });

  it("rejects malformed roof edge collections", () => {
    expect(() =>
      calculateRoofSummary({
        facets: [{ id: "plane-1", surfaceAreaSqFt: 100 }],
        edges: {} as never,
      }),
    ).toThrow("edges must be provided as an array");
  });

  it("rejects malformed polygon point collections and missing coordinates", () => {
    expect(() => polygonAreaSqFt(null as never)).toThrow("points must be provided as an array");
    expect(() => polygonAreaSqFt([null, { x: 1, y: 1 }, { x: 2, y: 2 }] as never)).toThrow(
      "point must be an object",
    );
    const sparsePoints = new Array(3) as Array<{ x: number; y: number }>;
    sparsePoints[0] = { x: 0, y: 0 };
    sparsePoints[2] = { x: 1, y: 1 };
    expect(() => polygonAreaSqFt(sparsePoints)).toThrow("point must be an object");
    expect(() =>
      polygonAreaSqFt([
        { x: 0, y: 0 },
        { x: 10, y: Number.NaN },
        { x: 10, y: 10 },
      ]),
    ).toThrow("coordinates must be finite");
  });

  it("rejects null facet and edge records with clear validation errors", () => {
    expect(() => calculateRoofSummary({ facets: [null as never] })).toThrow(
      "facet must be an object",
    );
    expect(() =>
      calculateRoofSummary({
        facets: [{ id: "plane-1", surfaceAreaSqFt: 100 }],
        edges: [null as never],
      }),
    ).toThrow("edge must be an object");
    expect(() =>
      calculateRoofSummary({
        facets: [{ id: "plane-1", surfaceAreaSqFt: 100 }],
        edges: [{ id: "bad", type: "toString" as never, lengthFt: 1 }],
      }),
    ).toThrow("unsupported type");
  });
});

describe("RoofSnap field-report benchmark — 3062 SW 189th Avenue, Miramar FL", () => {
  it("reconciles reported surface area, squares, waste, and measured line totals", () => {
    // RoofSnap page 4: 47.48 actual squares / 4,748 sq ft;
    // 14.16% suggested shingle waste / 5,420 sq ft.
    const result = calculateRoofSummary({
      facets: [
        { id: "main-6-12", surfaceAreaSqFt: 4735, pitchRisePer12: 6 },
        { id: "small-3-12", surfaceAreaSqFt: 13, pitchRisePer12: 3 },
      ],
      edges: measuredEdgeTotalsToInputs({
        eave: 343.3,
        rake: 7.9,
        ridge: 68.9,
        hip: 269.3,
        valley: 102.1,
        pitch_change: 0,
        other: 46.2, // Step 37.9 + wall 6.7 + pitch change 1.6
      }),
      wastePercent: 14.16,
    });

    expect(result.facetSurfaceAreaSqFt).toBeCloseTo(4748, 6);
    expect(result.exactSquares).toBeCloseTo(47.48, 6);
    expect(result.totalAreaWithWasteSqFt).toBeCloseTo(5420.3168, 3);
    expect(result.linearFeet.eave).toBeCloseTo(343.3, 6);
    expect(result.linearFeet.rake).toBeCloseTo(7.9, 6);
    expect(result.linearFeet.ridge).toBeCloseTo(68.9, 6);
    expect(result.linearFeet.hip).toBeCloseTo(269.3, 6);
    expect(result.linearFeet.valley).toBeCloseTo(102.1, 6);
    expect(result.linearFeet.other).toBeCloseTo(46.2, 6);
  });
});
