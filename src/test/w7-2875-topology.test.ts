import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { measureDrawing } from "@/lib/roof-geometry";
import { detectedFacetsToDrawing } from "@/lib/roof-detection";

/**
 * W7 regression: 2875 NW 4th St, Miami (2026-11-30).
 *
 * The live service payload for this address carries a 29.9 sq ft sliver
 * face whose edge runs 0.03 ft off the seam between two other faces.
 * On main, converting it threw "A roof edge cannot be shared by more
 * than two planes" (the converter's T-junction split aligned the sliver
 * corner's projection with the seam, and the consolidation's sampling
 * check discarded the whole consolidation first), and Fredy's
 * auto-measurement stopped. The fixed converter measures it.
 *
 * Fixtures are the live payloads with every longitude shifted +2 degrees
 * and the matched address replaced — the roof geometry is the real one,
 * the address is not. The expected area is computed here from the
 * fixture's own boundary polygons (shoelace plan area x slope factor),
 * not from the service headline: the service's per-facet areas come from
 * its point-cloud fit and do not match its own densified polygons
 * (2875 polygons total 2180.7 slope sq ft vs headline 2021.3; the
 * densified hulls enclose 2138.1 sf plan vs the 1982.9 sf footprint).
 * The CRM measures the polygons it is given, so polygon-faithfulness
 * (within 1%) is the assertion; the headline gap is a service-side
 * inconsistency, not a converter error.
 */

const METERS_PER_LAT_DEGREE = 110540;
const METERS_PER_LON_DEGREE = 111320;
const FEET_PER_METER = 3.280839895;

type LatLonPoint = [number, number, number];

function polygonSlopeArea(payload: {
  location: { lat: number; lon: number };
  roof: {
    facets: {
      pitch_rise_per_12: number;
      boundary_latlon: LatLonPoint[];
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

describe("W7: 2875 topology regression (sanitized live payload)", () => {
  it("converts and measures the sliver-face partition without throwing", () => {
    const payload = loadFixture("nw4th-2875-sanitized.json");
    const drawing = detectedFacetsToDrawing(payload, "Metal Roof");
    const measured = measureDrawing(drawing);
    const expected = polygonSlopeArea(payload);
    expect(measured.planes.length).toBe(5);
    expect(measured.area).toBeCloseTo(expected, -1); // within ~1% of the polygons
    expect(measured.area).toBeGreaterThan(2000);
    expect(measured.perimeter).toBeGreaterThan(200);
  });

  it("the wrong building (2831) also measures — the pin bug is not the cause", () => {
    const payload = loadFixture("nw4th-2831-sanitized.json");
    const drawing = detectedFacetsToDrawing(payload, "Metal Roof");
    const measured = measureDrawing(drawing);
    const expected = polygonSlopeArea(payload);
    expect(measured.planes.length).toBe(2);
    expect(measured.area).toBeCloseTo(expected, -1);
  });
});
