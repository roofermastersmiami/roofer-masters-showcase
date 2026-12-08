import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { detectedFacetsToDrawing } from "@/lib/roof-detection";
import { measureDrawing, planeInfo, type RoofPlane } from "@/lib/roof-geometry";

// Miramar 3062 SW 189th Ave: the production payload whose facet-11 is
// a curved cone (the round front turret), as the service emits it
// since the rim-radius fix — the facet's boundary ring is the cone's
// tiling REGION (vertices from r=1.2 m to r=5.3 m around the fitted
// centre), while the descriptor carries the fitted rim
// (rim_radius_m 2.332). Fredy, watching the CRM ad's measure shot
// built from this payload: the turret's circle never appears, a
// triangle east of the turret is not roof, and a rectangle sits on
// the cone. The converter must redraw the cone as its rim disc.
const payload = JSON.parse(
  readFileSync(resolve(process.cwd(), "src/test/fixtures/miramar-cone-payload.json"), "utf8"),
);

const FEET_PER_METER = 1 / 0.3048;
const centreOf = (drawing: ReturnType<typeof detectedFacetsToDrawing>) => {
  const facet = payload.roof.facets.find((f: { curved?: unknown }) => f.curved);
  const origin = drawing.geo_reference!;
  const longitudeScale = 111320 * Math.cos((origin.originLatitude * Math.PI) / 180);
  return {
    x: (facet.curved.centre_lon - origin.originLongitude) * longitudeScale * FEET_PER_METER,
    z: (origin.originLatitude - facet.curved.centre_lat) * 110540 * FEET_PER_METER,
    rimFt: facet.curved.rim_radius_m * FEET_PER_METER,
  };
};

const planArea = (plane: RoofPlane) => {
  let area = 0;
  for (let i = 0; i < plane.points.length; i++) {
    const a = plane.points[i]!;
    const b = plane.points[(i + 1) % plane.points.length]!;
    area += a.x * b.z - b.x * a.z;
  }
  return Math.abs(area) / 2;
};

const pointInPlane = (plane: RoofPlane, x: number, z: number) => {
  let inside = false;
  for (let a = 0, b = plane.points.length - 1; a < plane.points.length; b = a++) {
    const pa = plane.points[a]!;
    const pb = plane.points[b]!;
    if (pa.z > z !== pb.z > z && x < ((pb.x - pa.x) * (z - pa.z)) / (pb.z - pa.z) + pa.x)
      inside = !inside;
  }
  return inside;
};

describe("Miramar cone facet (turret) drawing", () => {
  const drawing = detectedFacetsToDrawing(payload, "Metal Roof");

  it("keeps all 11 facets and still measures", () => {
    expect(drawing.planes).toHaveLength(11);
    expect(() => measureDrawing(drawing)).not.toThrow();
    // The service's numbers are untouched by a drawing redraw.
    expect(drawing.service_edge_lengths_lf).toEqual(payload.roof.edge_lengths_lf);
    expect(drawing.service_area_check?.service_area_sqft).toBe(5684.5);
    expect(drawing.service_area_check?.within_tolerance).toBe(true);
  });

  it("draws the cone facet as the rim circle", () => {
    const { x, z, rimFt } = centreOf(drawing);
    const cone = drawing.planes.find((plane) => plane.id === "lidar-facet-11")!;
    expect(cone.points.length).toBeGreaterThanOrEqual(32);
    for (const point of cone.points) {
      const r = Math.hypot(point.x - x, point.z - z);
      expect(Math.abs(r - rimFt)).toBeLessThan(0.5);
    }
    expect(planArea(cone)).toBeCloseTo(Math.PI * rimFt * rimFt, -1);
    expect(planeInfo(cone).area).toBeGreaterThan(170);
    expect(planeInfo(cone).area).toBeLessThan(200);
  });

  it("leaves no phantom territory: the disc belongs to the cone alone", () => {
    const { x, z, rimFt } = centreOf(drawing);
    // The cone's centre is inside the cone's polygon and no other.
    for (const plane of drawing.planes) {
      expect(pointInPlane(plane, x, z)).toBe(plane.id === "lidar-facet-11");
    }
    // Facet-10's shipped ring sat mostly inside the disc (a
    // rectangle on the turret); what remains is its small crescent
    // outside the rim.
    const facet10 = drawing.planes.find((plane) => plane.id === "lidar-facet-10")!;
    expect(planArea(facet10)).toBeLessThan(12);
    // No drawn vertex of any other facet lands inside the rim
    // (the claim fragment's r=5.3 m spike is gone from the cone,
    // and no neighbour reaches into the disc).
    for (const plane of drawing.planes) {
      if (plane.id === "lidar-facet-11") continue;
      for (const point of plane.points) {
        const r = Math.hypot(point.x - x, point.z - z);
        expect(r).toBeGreaterThan(rimFt - 0.35);
      }
    }
    // The cone itself no longer reaches past the rim.
    const cone = drawing.planes.find((plane) => plane.id === "lidar-facet-11")!;
    for (const point of cone.points) {
      const r = Math.hypot(point.x - x, point.z - z);
      expect(r).toBeLessThan(rimFt + 0.5);
    }
  });

  it("keeps the service ring when the descriptor has no rim radius (legacy payloads)", () => {
    const legacy = JSON.parse(JSON.stringify(payload));
    delete legacy.roof.facets.find((f: { curved?: unknown }) => f.curved).curved.rim_radius_m;
    const legacyDrawing = detectedFacetsToDrawing(legacy, "Metal Roof");
    const cone = legacyDrawing.planes.find((plane) => plane.id === "lidar-facet-11")!;
    // The shipped region ring, not a 64-gon disc.
    expect(cone.points.length).toBeLessThan(20);
  });
});
