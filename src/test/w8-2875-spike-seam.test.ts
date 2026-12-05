import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { measureDrawing } from "@/lib/roof-geometry";
import { detectedFacetsToDrawing } from "@/lib/roof-detection";

/**
 * W8 regression: 2875 NW 4th St, Miami (2026-12-04).
 *
 * The live service payload for this address (post ring-simplification
 * tiling) carries a facet-1 ring whose boundary dips to the ridge
 * between facet-2 and facet-3 and back — a hairline spike (~0.2 sq ft
 * excursion) whose tip edge coincides exactly with that seam. All
 * three facet rings therefore carry the same segment, and
 * measureDrawing rejected the converted drawing with "A roof edge
 * cannot be shared by more than two planes": the owner's automatic
 * refresh failed at every login. The seam's genuine owners are the
 * two facets on opposite sides of it; the converter now cuts the
 * spike's seam vertices out of the third facet's ring (the excursion
 * is far under the 1 sq ft hairline cap; the genuine owners'
 * excursions measure 5+ sq ft) and the drawing measures.
 *
 * The fixture is the live payload with every longitude shifted
 * +2 degrees and the matched address replaced — the roof geometry is
 * the real one, the address is not. The expected area is computed
 * from the fixture's own boundary polygons (shoelace plan area x
 * slope factor), as in the W7 test.
 */

const METERS_PER_LAT_DEGREE = 110540;
const METERS_PER_LON_DEGREE = 111320;
const FEET_PER_METER = 3.280839895;

function polygonSlopeArea(payload: {
  location: { lat: number; lon: number };
  roof: {
    facets: {
      pitch_rise_per_12: number;
      boundary_latlon: [number, number, number][];
    }[];
  };
}): number {
  const { lat: originLat, lon: originLon } = payload.location;
  const lonScale = METERS_PER_LON_DEGREE * Math.cos((originLat * Math.PI) / 180);
  let total = 0;
  for (const facet of payload.roof.facets) {
    const pts = facet.boundary_latlon.slice(0, -1).map(([lat, lon]) => ({
      x: (lon - originLon) * lonScale * FEET_PER_METER,
      z: (originLat - lat) * METERS_PER_LAT_DEGREE * FEET_PER_METER,
    }));
    let shoelace = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % pts.length]!;
      shoelace += a.x * b.z - b.x * a.z;
    }
    const plan = Math.abs(shoelace) / 2;
    total += plan * Math.sqrt(1 + (facet.pitch_rise_per_12 / 12) ** 2);
  }
  return total;
}

function loadFixture(name: string) {
  return JSON.parse(readFileSync(resolve(process.cwd(), "src/test/fixtures", name), "utf8"));
}

describe("W8: 2875 spike seam regression (sanitized live payload, 2026-12-04)", () => {
  it("converts and measures the spike-seam partition without throwing", () => {
    const payload = loadFixture("nw4th-2875-20261204-sanitized.json");
    const drawing = detectedFacetsToDrawing(payload, "Metal Roof");
    const measured = measureDrawing(drawing);
    const expected = polygonSlopeArea(payload);
    expect(measured.planes.length).toBe(5);
    expect(measured.area).toBeCloseTo(expected, -1); // within ~1% of the polygons
    expect(measured.area).toBeGreaterThan(2000);
    // The facet-2/facet-3 ridge the spike touched is a real seam and
    // is still measured once, as a ridge.
    expect(measured.edges.ridge).toBeGreaterThan(40);
  });
});
