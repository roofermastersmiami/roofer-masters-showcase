import { describe, expect, it } from "vitest";
import { detectedFacetsToDrawing, type RoofDetectionResponse } from "@/lib/roof-detection";
import { measureDrawing } from "@/lib/roof-geometry";
import {
  aerialOverlayFrame,
  aerialOverlayPoint,
  diagramPlanPoint,
  roofDrawingPdf,
} from "@/lib/roof-drawing-pdf";

/**
 * Orientation guarantee for the sketch report (Fredy, 2026-12-07:
 * "the sketch on the PDF is sideways"). The diagram pages, the
 * no-photo cover sketch and the sketch-over-aerial overlay must all
 * render the drawing NORTH-UP — drawing x east to page right,
 * drawing z (south) to page down — with one uniform scale, for
 * every house shape. There is deliberately no fit-by-rotation: a
 * tall north–south roof stays tall on the page, a wide east–west
 * roof stays wide, and a roof that genuinely sits diagonal to the
 * compass keeps its diagonal (it follows the aerial, it is never
 * quarter-turned or "straightened" by the renderer).
 *
 * These tests assert on the RENDERED PDF (text positions extracted
 * with pdf.js, the same extraction the sw139 north-up test uses),
 * not just on the mapping helpers, so a rotation introduced
 * anywhere in the render chain fails here.
 */

const origin = { lat: 25.998, lon: -80.3995 };
const lonScale = 111320 * Math.cos((origin.lat * Math.PI) / 180) * (1 / 0.3048);
const latScale = 110540 * (1 / 0.3048);
const ring = (points: [number, number, number][]) =>
  points.map(([x, z, elevation]) => [
    origin.lat - z / latScale,
    origin.lon + x / lonScale,
    elevation,
  ]) as [number, number, number][];

type PlanPoint = [number, number, number];

/** A two-facet gable roof. The ridge runs along x at z = ridgeZ,
 * eaves at z = 0 (north) and z = depth (south), so the north facet
 * and the south facet have different areas and their labels are
 * distinguishable on the area diagram. */
function gableResponse(
  widthFt: number,
  depthFt: number,
  ridgeZ: number,
  rotateDeg = 0,
): RoofDetectionResponse {
  const eave = 10;
  const ridge = 14;
  const inset = 5;
  let north: PlanPoint[] = [
    [0, 0, eave],
    [widthFt, 0, eave],
    [widthFt - inset, ridgeZ, ridge],
    [inset, ridgeZ, ridge],
  ];
  let south: PlanPoint[] = [
    [widthFt, depthFt, eave],
    [0, depthFt, eave],
    [inset, ridgeZ, ridge],
    [widthFt - inset, ridgeZ, ridge],
  ];
  if (rotateDeg !== 0) {
    const cx = widthFt / 2;
    const cz = depthFt / 2;
    const rad = (rotateDeg * Math.PI) / 180;
    const turn = ([x, z, y]: PlanPoint): PlanPoint => [
      cx + (x - cx) * Math.cos(rad) - (z - cz) * Math.sin(rad),
      cz + (x - cx) * Math.sin(rad) + (z - cz) * Math.cos(rad),
      y,
    ];
    north = north.map(turn);
    south = south.map(turn);
  }
  const facet = (id: string, points: PlanPoint[]) => ({
    id,
    point_count: 900,
    pitch_degrees: 20,
    pitch_rise_per_12: 4,
    azimuth_degrees: 180,
    area_sqft: 600,
    squares: 6,
    boundary_latlon: ring([...points, points[0]!]),
  });
  return {
    status: "lidar_facets",
    verification: "unverified_public_data",
    matched_address: "1 Orientation Way, Miami, FL 33177",
    location: origin,
    footprint: {
      source: "Test",
      area_sqft: widthFt * depthFt,
      polygon_geojson: {
        type: "Polygon",
        coordinates: [
          [
            [origin.lon, origin.lat],
            [origin.lon + 0.001, origin.lat],
            [origin.lon + 0.001, origin.lat + 0.001],
            [origin.lon, origin.lat + 0.001],
            [origin.lon, origin.lat],
          ],
        ],
      },
    },
    roof: {
      facet_count: 2,
      area_sqft: 1800,
      total_squares: 18,
      dominant_pitch_rise_per_12: 4,
      edge_lengths_lf: { ridge: 50, hip: 0, valley: 0, eave: 120, rake: 30, pitch_change: 0 },
      facets: [facet("facet-north", north), facet("facet-south", south)],
    },
    fallback: { available: false, mode: null, footprint_area_sqft: 1800, message: null },
    disclaimer: "Test fixture.",
  } as unknown as RoofDetectionResponse;
}

type TextItem = { str: string; transform: number[] };

/** Text items of the first page whose text contains `heading`. */
async function pageItems(bytes: Uint8Array, heading: string): Promise<TextItem[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false } as never)
    .promise;
  for (let index = 1; index <= doc.numPages; index++) {
    const page = await doc.getPage(index);
    const content = await page.getTextContent();
    const items = content.items as TextItem[];
    if (
      items
        .map((item) => item.str)
        .join(" ")
        .includes(heading)
    )
      return items;
  }
  throw new Error(`page containing "${heading}" not found`);
}

const renderReport = async (response: RoofDetectionResponse) => {
  const drawing = detectedFacetsToDrawing(response, "Metal Roof");
  const bytes = await roofDrawingPdf(
    "Sketch Report",
    drawing,
    "Orientation Test",
    "1 Orientation Way, Miami, FL 33177",
    [],
    {},
    { theme: "roofsnap" },
  );
  return { drawing, bytes };
};

/** The two facet area labels ("6.2 Sq" / "11.7 Sq") of a gable
 * report's area diagram, keyed by which facet they belong to. The
 * facet areas come from measureDrawing (geometry only — it knows
 * nothing of page axes), so matching labels to facets is
 * independent of the renderer's orientation. */
function facetAreaLabels(items: TextItem[], drawing: ReturnType<typeof detectedFacetsToDrawing>) {
  const measured = measureDrawing(drawing);
  const byId = new Map<string, TextItem>();
  for (const plane of measured.planes) {
    const label = `${(plane.area / 100).toFixed(1)} Sq`;
    const item = items.find((entry) => entry.str === label);
    expect(item, `area label ${label} on the area diagram`).toBeDefined();
    byId.set(plane.id, item!);
  }
  return byId;
}

const pos = (item: TextItem) => ({ x: item.transform[4]!, y: item.transform[5]! });
/** Drawing plane ids are prefixed by the converter ("lidar-…"). */
const planeId = (drawing: ReturnType<typeof detectedFacetsToDrawing>, fragment: string) =>
  drawing.planes.find((plane) => plane.id.includes(fragment))!.id;
/** Text rotation in degrees, from the pdf.js transform matrix. */
const angleDeg = (item: TextItem) =>
  (Math.atan2(item.transform[1]!, item.transform[0]!) * 180) / Math.PI;

describe("diagram mapping: north-up with one uniform scale", () => {
  const bounds = { minX: 0, maxX: 60, minZ: 0, maxZ: 30 };
  const box = { x: 0, y: 0, width: 600, height: 600 };

  it("never swaps the axes for a wide roof or a tall roof", () => {
    // Wide roof (60 ft east–west, 30 ft north–south): the mapped
    // outline must stay wider than tall — a fit-by-rotation would
    // turn it tall.
    const wideNW = diagramPlanPoint({ x: 0, z: 0 }, bounds, box);
    const wideSE = diagramPlanPoint({ x: 60, z: 30 }, bounds, box);
    expect(Math.abs(wideSE.x - wideNW.x)).toBeGreaterThan(Math.abs(wideSE.y - wideNW.y));
    // Tall roof (30 ft east–west, 60 ft north–south): stays tall.
    const tallBounds = { minX: 0, maxX: 30, minZ: 0, maxZ: 60 };
    const tallNW = diagramPlanPoint({ x: 0, z: 0 }, tallBounds, box);
    const tallSE = diagramPlanPoint({ x: 30, z: 60 }, tallBounds, box);
    expect(Math.abs(tallSE.y - tallNW.y)).toBeGreaterThan(Math.abs(tallSE.x - tallNW.x));
  });

  it("uses the same points-per-foot on both axes (aspect preserved)", () => {
    const dx =
      diagramPlanPoint({ x: 10, z: 0 }, bounds, box).x -
      diagramPlanPoint({ x: 0, z: 0 }, bounds, box).x;
    const dy =
      diagramPlanPoint({ x: 0, z: 0 }, bounds, box).y -
      diagramPlanPoint({ x: 0, z: 10 }, bounds, box).y;
    expect(dx).toBeGreaterThan(0);
    expect(dy).toBeCloseTo(dx, 6);
  });

  it("agrees with the cover overlay mapping on compass direction (dual-surface)", () => {
    // The same drawing point must sit on the same compass side in
    // both PDF surfaces: diagram pages (diagramPlanPoint) and the
    // sketch-over-aerial cover (aerialOverlayPoint).
    const frame = aerialOverlayFrame(
      200,
      200,
      { x: 0, y: 348, width: 612, height: 444 },
      origin.lat,
      origin.lon,
      42,
    );
    expect(frame).not.toBeNull();
    const geoOrigin = { originLatitude: origin.lat, originLongitude: origin.lon };
    const diagram = {
      north: diagramPlanPoint({ x: 0, z: -20 }, bounds, box),
      south: diagramPlanPoint({ x: 0, z: 20 }, bounds, box),
      east: diagramPlanPoint({ x: 20, z: 0 }, bounds, box),
      west: diagramPlanPoint({ x: -20, z: 0 }, bounds, box),
    };
    const overlay = {
      north: aerialOverlayPoint(frame!, geoOrigin, { x: 0, z: -20 }),
      south: aerialOverlayPoint(frame!, geoOrigin, { x: 0, z: 20 }),
      east: aerialOverlayPoint(frame!, geoOrigin, { x: 20, z: 0 }),
      west: aerialOverlayPoint(frame!, geoOrigin, { x: -20, z: 0 }),
    };
    for (const surface of [diagram, overlay]) {
      expect(surface.north.y).toBeGreaterThan(surface.south.y);
      expect(surface.east.x).toBeGreaterThan(surface.west.x);
      expect(surface.north.x).toBeCloseTo(surface.south.x, 6);
      expect(surface.east.y).toBeCloseTo(surface.west.y, 6);
    }
  });
});

describe("rendered report orientation (Fredy, 2026-12-07)", () => {
  it("wide east–west roof: north facet prints above the south facet, long eaves horizontal", async () => {
    const { drawing, bytes } = await renderReport(gableResponse(60, 30, 10));
    const areaItems = await pageItems(bytes, "AREA DIAGRAM");
    const labels = facetAreaLabels(areaItems, drawing);
    const north = pos(labels.get(planeId(drawing, "north"))!);
    const south = pos(labels.get(planeId(drawing, "south"))!);
    // North facet above the south facet on the page (greater PDF y),
    // and the two centres separate mostly vertically: the roof's
    // long axis is east–west, its facets stack north–south.
    expect(north.y).toBeGreaterThan(south.y);
    expect(Math.abs(north.y - south.y)).toBeGreaterThan(Math.abs(north.x - south.x));

    const measureItems = await pageItems(bytes, "MEASUREMENTS DIAGRAM");
    const eaveLabels = measureItems.filter((item) => item.str === "60'0\"");
    expect(eaveLabels.length).toBeGreaterThanOrEqual(2);
    // The 60 ft eaves run east–west: their labels sit near-
    // horizontal, one on the north side, one on the south side.
    for (const label of eaveLabels) {
      const angle = Math.abs(((angleDeg(label) + 180) % 360) - 180);
      expect(Math.min(angle, 180 - angle)).toBeLessThan(10);
    }
    const ys = eaveLabels.map((label) => pos(label).y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(50);
  }, 60000);

  it("tall north–south roof: facets stack east–west on the page, long eaves vertical", async () => {
    // The same gable transposed: 30 ft east–west, 60 ft
    // north–south, ridge running north–south at x = 10 — the west
    // facet is the small one now. A fit-by-rotation would print
    // this roof wide; it must print tall.
    const response = gableResponse(60, 30, 10);
    // Transpose the fixture's plan points (x <-> z) so the house
    // stands tall: rebuild from the wide fixture's rings.
    const transposed = {
      ...response,
      roof: {
        ...response.roof,
        facets: response.roof.facets.map((facet) => ({
          ...facet,
          boundary_latlon: facet.boundary_latlon.map(([lat, lon, elevation]) => {
            const x = (lon - origin.lon) * lonScale;
            const z = (origin.lat - lat) * latScale;
            return [origin.lat - x / latScale, origin.lon + z / lonScale, elevation] as [
              number,
              number,
              number,
            ];
          }),
        })),
      },
    } as unknown as RoofDetectionResponse;
    const { drawing, bytes } = await renderReport(transposed);
    const xs = drawing.planes.flatMap((plane) => plane.points.map((point) => point.x));
    const zs = drawing.planes.flatMap((plane) => plane.points.map((point) => point.z));
    expect(Math.max(...zs) - Math.min(...zs)).toBeGreaterThan(Math.max(...xs) - Math.min(...xs));

    const areaItems = await pageItems(bytes, "AREA DIAGRAM");
    const labels = facetAreaLabels(areaItems, drawing);
    const west = pos(labels.get(planeId(drawing, "north"))!); // transposed: this facet now fronts west
    const east = pos(labels.get(planeId(drawing, "south"))!);
    // The facets now separate mostly horizontally on the page —
    // the tall roof was NOT rotated to fit the page width.
    expect(Math.abs(east.x - west.x)).toBeGreaterThan(Math.abs(east.y - west.y));
    expect(west.x).toBeLessThan(east.x);

    const measureItems = await pageItems(bytes, "MEASUREMENTS DIAGRAM");
    const eaveLabels = measureItems.filter((item) => item.str === "60'0\"");
    expect(eaveLabels.length).toBeGreaterThanOrEqual(2);
    // The 60 ft eaves now run north–south: their labels stand
    // near-vertical on the page.
    for (const label of eaveLabels) {
      const angle = Math.abs(((angleDeg(label) % 180) + 180) % 180);
      expect(Math.abs(angle - 90)).toBeLessThan(10);
    }
  }, 60000);

  it("diagonal roof: the PDF keeps the roof's real diagonal — no straightening, no quarter-turn", async () => {
    const { drawing, bytes } = await renderReport(gableResponse(60, 30, 10, 30));
    const measureItems = await pageItems(bytes, "MEASUREMENTS DIAGRAM");
    const eaveLabels = measureItems.filter((item) => item.str === "60'0\"");
    expect(eaveLabels.length).toBeGreaterThanOrEqual(2);
    // The two 60 ft eaves are the roof's north and south edges.
    // The direction from the south eave's label to the north
    // eave's label is the direction the facets stack in — read it
    // off the rendered page and compare with the same direction
    // computed from the drawing's own eave geometry.
    // Expected stack direction from the facets' own centroids:
    // the north facet's centre relative to the south facet's.
    const centroid = (fragment: string) => {
      const plane = drawing.planes.find((entry) => entry.id.includes(fragment))!;
      return {
        x: plane.points.reduce((sum, point) => sum + point.x, 0) / plane.points.length,
        z: plane.points.reduce((sum, point) => sum + point.z, 0) / plane.points.length,
      };
    };
    const nc = centroid("north");
    const sc = centroid("south");
    const dc = { x: nc.x - sc.x, z: nc.z - sc.z };
    // Drawing direction in page terms: x east right, z south down.
    const expectedDeg = (Math.atan2(dc.z, dc.x) * 180) / Math.PI;
    const rendered = eaveLabels.map((label) => pos(label)).sort((a, b) => b.y - a.y); // PDF y up: first is the north eave
    const northLabel = rendered[0]!;
    const southLabel = rendered[rendered.length - 1]!;
    const renderedDeg =
      (Math.atan2(-(northLabel.y - southLabel.y), northLabel.x - southLabel.x) * 180) / Math.PI;
    let diff = Math.abs(expectedDeg - renderedDeg) % 360;
    if (diff > 180) diff = 360 - diff;
    expect(diff).toBeLessThan(8);
    // And it really is diagonal on the page — not snapped to an axis.
    expect(Math.abs(northLabel.x - southLabel.x)).toBeGreaterThan(20);
    expect(Math.abs(northLabel.y - southLabel.y)).toBeGreaterThan(20);
  }, 60000);
});
