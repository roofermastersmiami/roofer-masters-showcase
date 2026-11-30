import { describe, expect, it } from "vitest";
import { measureDrawing, type RoofDrawing } from "@/lib/roof-geometry";

/**
 * W7 regression: a hairline spur (out-and-back jog) on one facet's
 * ring along a seam it shares with a second facet.
 *
 * Facet A is a flat 20x10 rectangle whose north edge carries a
 * 10 ft spur: out along x=12 to z=20 and back along x=12.04. The
 * spur's two walls match each other within measureDrawing's 0.05 ft
 * endpoint tolerance, so the seam counts twice for A alone; facet B
 * (east of the spur wall) carries the same line a third time and the
 * old instance-counting threw "A roof edge cannot be shared by more
 * than two planes" — even though only TWO planes share the edge.
 * A spur is one plane's degenerate self-touch, not a third plane.
 * The spur sticks out of A's north edge the way the live 2875
 * sliver does (arrive from the west, spur north, continue east),
 * so the ring stays strictly simple.
 */
function spurDrawing(): RoofDrawing {
  return {
    planes: [
      {
        id: "a",
        name: "Facet A",
        points: [
          { x: 0, y: 10, z: 0 },
          { x: 0, y: 10, z: 10 },
          { x: 12, y: 10, z: 10 },
          { x: 12, y: 10, z: 20 },
          { x: 12.04, y: 10, z: 10 },
          { x: 20, y: 10, z: 10 },
          { x: 20, y: 10, z: 0 },
        ],
        edges: ["rake", "eave", "ridge", "ridge", "eave", "rake", "eave"],
      },
      {
        id: "b",
        name: "Facet B",
        points: [
          { x: 12, y: 12, z: 20 },
          { x: 22, y: 12, z: 20 },
          { x: 22, y: 12, z: 10 },
          { x: 12.04, y: 12, z: 10 },
        ],
        edges: ["eave", "rake", "eave", "ridge"],
      },
    ],
    penetrations: [],
    waste: 10,
    roof_type: "Metal Roof",
    notes: "",
    condition: "",
    verified: false,
  };
}

/**
 * Genuine triple-carry: three DISTINCT planes carry the same
 * segment (0,0)-(10,0). A sits north of it, B south of it, and C
 * is a hairline sliver just north of it (0.005 ft off the line, so
 * its overlap with A stays under the 0.1 sf plan-overlap bar and
 * the edge-count rule is the one that must fire). This must still
 * fail — the rule exists for this shape, and the fix only stops
 * counting one plane's self-touch as extra owners.
 */
function tripleCarryDrawing(): RoofDrawing {
  return {
    planes: [
      {
        id: "a",
        name: "Facet A",
        points: [
          { x: 0, y: 10, z: 0 },
          { x: 10, y: 10, z: 0 },
          { x: 10, y: 11, z: 10 },
          { x: 0, y: 11, z: 10 },
        ],
        edges: ["ridge", "rake", "eave", "rake"],
      },
      {
        id: "b",
        name: "Facet B",
        points: [
          { x: 0, y: 12, z: 0 },
          { x: 10, y: 12, z: 0 },
          { x: 10, y: 11, z: -10 },
          { x: 0, y: 11, z: -10 },
        ],
        edges: ["ridge", "rake", "eave", "rake"],
      },
      {
        id: "c",
        name: "Facet C",
        points: [
          { x: 0, y: 14, z: 0.005 },
          { x: 10, y: 14, z: 0.005 },
          { x: 10, y: 14, z: 0.01 },
          { x: 0, y: 14, z: 0.01 },
        ],
        edges: ["ridge", "rake", "eave", "rake"],
      },
    ],
    penetrations: [],
    waste: 10,
    roof_type: "Metal Roof",
    notes: "",
    condition: "",
    verified: false,
  };
}

describe("W7: shared-edge topology", () => {
  it("measures a spur along a shared seam (two planes, one self-touch)", () => {
    const measured = measureDrawing(spurDrawing());
    // A: 20x10 + 0.2 sf spur sliver; B: (10 + 9.96) / 2 * 10.
    expect(measured.area).toBeCloseTo(200.2 + 99.8, 0);
    // The spur wall is one physical edge: counted once as ridge.
    expect(measured.edges.ridge).toBeCloseTo(10, 0);
    // The spur wall is an interior seam, not perimeter.
    expect(measured.perimeter).toBeCloseTo(59.96 + 29.96, 0);
  });

  it("still rejects one edge carried by three distinct planes", () => {
    expect(() => measureDrawing(tripleCarryDrawing())).toThrow(
      "A roof edge cannot be shared by more than two planes",
    );
  });
});
