import { describe, expect, it } from "vitest";
import {
  drawingLineRuns,
  mergeLineRuns,
  planeLineRuns,
  type LineSegment,
} from "@/lib/roof-line-runs";
import type { RoofPlane } from "@/lib/roof-geometry";

const P = (x: number, y: number, z: number) => ({ x, y, z });
const seg = (
  ax: number,
  az: number,
  bx: number,
  bz: number,
  type: LineSegment["type"] = "eave",
  facet = "f1",
): LineSegment => ({
  a: P(ax, 0, az),
  b: P(bx, 0, bz),
  type,
  lengthFt: Math.hypot(bx - ax, bz - az),
  facets: [facet],
});

describe("mergeLineRuns", () => {
  it("merges a straight same-class run into one line", () => {
    const runs = mergeLineRuns([seg(0, 0, 10, 0), seg(10, 0, 25, 0), seg(25, 0, 40, 0)]);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      a: P(0, 0, 0),
      b: P(40, 0, 0),
      type: "eave",
      segments: 3,
    });
    expect(runs[0]!.lengthFt).toBeCloseTo(40, 9);
  });

  it("keeps a class change on a straight line as two lines", () => {
    // A 62 ft straight line that is eave on one half and valley on the
    // other is TWO features for takeoff — never one label.
    const runs = mergeLineRuns([seg(0, 0, 30, 0, "eave"), seg(30, 0, 62, 0, "valley")]);
    expect(runs).toHaveLength(2);
    expect(runs.map((r) => r.type)).toEqual(["eave", "valley"]);
    expect(runs.map((r) => r.lengthFt)).toEqual([30, 32]);
  });

  it("does not merge staircase steps", () => {
    // Francisco's 3~4 hip: alternating perpendicular ~1.5 ft steps.
    const steps: LineSegment[] = [];
    let x = 0;
    let z = 0;
    for (let i = 0; i < 6; i++) {
      steps.push(seg(x, z, x + 1.5, z, "hip"));
      x += 1.5;
      steps.push(seg(x, z, x, z + 1.5, "hip"));
      z += 1.5;
    }
    const runs = mergeLineRuns(steps);
    expect(runs).toHaveLength(steps.length);
  });

  it("does not merge across a real corner", () => {
    const runs = mergeLineRuns([seg(0, 0, 10, 0), seg(10, 0, 10, 10)]);
    expect(runs).toHaveLength(2);
  });

  it("does not merge a joint off the chord by more than 0.04 ft", () => {
    // A 0.3 ft kink mid-run stays two lines at the render gates.
    const runs = mergeLineRuns([seg(0, 0, 10, 0), seg(10, 0.3, 20, 0)]);
    expect(runs).toHaveLength(2);
  });

  it("dedupes a shared seam stored once per facet", () => {
    const runs = mergeLineRuns([seg(0, 0, 10, 0, "ridge", "f1"), seg(10, 0, 0, 0, "ridge", "f2")]);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.facets.sort()).toEqual(["f1", "f2"]);
    expect(runs[0]!.lengthFt).toBeCloseTo(10, 9);
  });

  it("merges the two halves of an eave split by a T-junction seam", () => {
    // The seam meets the eave at (20,0) but runs off at an angle, so
    // it never joins the eave run; the eave halves merge.
    const runs = mergeLineRuns([
      seg(0, 0, 20, 0, "eave", "f1"),
      seg(20, 0, 40, 0, "eave", "f2"),
      seg(20, 0, 28, 12, "valley", "f1"),
    ]);
    expect(runs).toHaveLength(2);
    const eave = runs.find((r) => r.type === "eave")!;
    expect(eave.segments).toBe(2);
    expect(eave.lengthFt).toBeCloseTo(40, 9);
    expect(eave.b).toEqual(P(40, 0, 0));
  });

  it("planeLineRuns merges within one ring only", () => {
    const plane: RoofPlane = {
      id: "lidar-facet-1",
      name: "LiDAR facet-1",
      points: [P(0, 0, 0), P(10, 0, 0), P(20, 0, 0), P(20, 0, 10), P(0, 0, 10)],
      edges: ["eave", "eave", "rake", "eave", "rake"],
    };
    const runs = planeLineRuns(plane);
    // The two bottom eave pieces merge; the rest stay separate.
    expect(runs).toHaveLength(4);
    expect(runs.find((r) => r.segments === 2)?.lengthFt).toBeCloseTo(20, 9);
  });

  it("drawingLineRuns covers every unique segment exactly once", () => {
    const drawing = {
      planes: [
        {
          id: "f1",
          name: "f1",
          points: [P(0, 0, 0), P(10, 0, 0), P(10, 0, 10), P(0, 0, 10)],
          edges: ["eave", "rake", "ridge", "rake"],
        },
        {
          id: "f2",
          name: "f2",
          points: [P(10, 0, 0), P(20, 0, 0), P(20, 0, 10), P(10, 0, 10)],
          edges: ["eave", "rake", "ridge", "rake"],
        },
      ],
    } as never;
    const runs = drawingLineRuns(drawing);
    // 8 stored segments, 1 shared (the f1/f2 seam) deduped -> 7 unique;
    // the two eave pieces are collinear same-class -> 1 run. Total 6.
    expect(runs).toHaveLength(6);
    const total = runs.reduce((s, r) => s + r.lengthFt, 0);
    expect(total).toBeCloseTo(70, 9);
  });
});
