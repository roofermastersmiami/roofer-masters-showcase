import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { detectedFacetsToDrawing } from "@/lib/roof-detection";
import { measureDrawing, planeInfo, type RoofPlane } from "@/lib/roof-geometry";

// Miramar 3062 SW 189th Ave, the corrected payload: identical
// facets and totals to production (11 facets, 5,684.5 sq ft, the
// cone descriptor with rim_radius_m), plus the service's eave
// correction — lidar.drawing_outline_latlon, the shipped outline
// re-measured against the point-supported roof edge (the north
// chain hung ~1 m past the last on-plane point toward the trees;
// the facet-2 west chain ~1.1 m across the pool enclosure). The
// converter must trim the drawing's tiling to that outline: the
// boundary moves onto the roof edge, the turret stays a circle,
// and no phantom geometry appears. The drawn area necessarily
// drops — the strips the shipped outline invented past the edge
// are no longer drawn — while the service's headline numbers
// (payload area, edge totals) are untouched.
const corrected = JSON.parse(
  readFileSync(resolve(process.cwd(), "src/test/fixtures/miramar-corrected-payload.json"), "utf8"),
);
const uncorrected = JSON.parse(
  readFileSync(resolve(process.cwd(), "src/test/fixtures/miramar-cone-payload.json"), "utf8"),
);

const planArea = (plane: RoofPlane) => {
  let area = 0;
  for (let i = 0; i < plane.points.length; i++) {
    const a = plane.points[i]!;
    const b = plane.points[(i + 1) % plane.points.length]!;
    area += a.x * b.z - b.x * a.z;
  }
  return Math.abs(area) / 2;
};

describe("Miramar eave correction (drawing outline trim)", () => {
  const before = detectedFacetsToDrawing(uncorrected, "Metal Roof");
  const after = detectedFacetsToDrawing(corrected, "Metal Roof");

  it("keeps all 11 facets, the service totals, and still measures", () => {
    expect(after.planes).toHaveLength(11);
    expect(() => measureDrawing(after)).not.toThrow();
    expect(after.service_edge_lengths_lf).toEqual(corrected.roof.edge_lengths_lf);
    expect(corrected.roof.area_sqft).toBe(5684.5);
    expect(corrected.roof.facet_count).toBe(11);
  });

  it("keeps the turret a circle (cone facet redrawn as its rim disc)", () => {
    const cone = after.planes.find((p) => p.id === "lidar-facet-11")!;
    expect(cone.points.length).toBeGreaterThanOrEqual(60);
    expect(planeInfo(cone).area).toBeCloseTo(183.6, 0);
  });

  it("pulls the outline in on the spilling chains", () => {
    const planOf = (d: ReturnType<typeof detectedFacetsToDrawing>, id: string) =>
      planArea(d.planes.find((p) => p.id === id)!);
    // facet-1 carries the north chain (~1 m of spill): its drawn
    // plan area drops by the strip that hung past the edge.
    expect(planOf(before, "lidar-facet-1") - planOf(after, "lidar-facet-1")).toBeGreaterThan(100);
    // facet-2 carries the west chain across the pool enclosure.
    expect(planOf(before, "lidar-facet-2") - planOf(after, "lidar-facet-2")).toBeGreaterThan(25);
    const areaBefore = before.planes.reduce((s, p) => s + planArea(p), 0);
    const areaAfter = after.planes.reduce((s, p) => s + planArea(p), 0);
    // ~177 sq ft of invented overhang strip is no longer drawn.
    expect(areaBefore - areaAfter).toBeGreaterThan(120);
    expect(areaBefore - areaAfter).toBeLessThan(240);
  });

  it("leaves interior facets and the cone's neighbours' areas sane", () => {
    const areaOf = (d: ReturnType<typeof detectedFacetsToDrawing>, id: string) =>
      planeInfo(d.planes.find((p) => p.id === id)!).area;
    // facet-5 (interior, received the cone wedge) is unchanged.
    expect(areaOf(after, "lidar-facet-5")).toBeCloseTo(areaOf(before, "lidar-facet-5"), 1);
    // facet-10 stays the small crescent beside the turret, not a
    // rectangle floating on the cone.
    expect(areaOf(after, "lidar-facet-10")).toBeLessThan(20);
  });

  it("records the drawn-vs-service area gap the trim creates", () => {
    // The drawn area drops ~5%: the strips the shipped outline
    // invented past the roof edge are no longer drawn, while the
    // service headline (fitted-facet based) stands. The check
    // flags it — a known, intended consequence of the outline
    // correction, pinned here so any further drift is visible.
    expect(after.service_area_check?.within_tolerance).toBe(false);
    expect(after.service_area_check?.delta_pct).toBeLessThan(-4);
    expect(after.service_area_check?.delta_pct).toBeGreaterThan(-6);
    expect(before.service_area_check?.within_tolerance).toBe(true);
  });
});
