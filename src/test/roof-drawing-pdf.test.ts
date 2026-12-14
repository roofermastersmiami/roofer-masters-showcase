import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { detectedFacetsToDrawing, type RoofDetectionResponse } from "@/lib/roof-detection";
import { ROOF_REPORT_THEMES, roofDrawingPdf, type RoofReportThemeId } from "@/lib/roof-drawing-pdf";
import type { RoofDrawing } from "@/lib/roof-geometry";

const origin = { lat: 25.998, lon: -80.3995 };
const lonScale = 111320 * Math.cos((origin.lat * Math.PI) / 180) * (1 / 0.3048);
const latScale = 110540 * (1 / 0.3048);
const ring = (points: [number, number, number][]) =>
  points.map(([x, z, elevation]) => [
    origin.lat - z / latScale,
    origin.lon + x / lonScale,
    elevation,
  ]) as [number, number, number][];
const facet = (id: string, points: [number, number, number][]) => ({
  id,
  point_count: 900,
  pitch_degrees: 26.57,
  pitch_rise_per_12: 6,
  azimuth_degrees: 180,
  area_sqft: 500,
  squares: 5,
  boundary_latlon: ring([...points, points[0]!]),
});
const E = 10;
const R = 12.743;
const response = {
  status: "lidar_facets",
  verification: "unverified_public_data",
  matched_address: "3062 Southwest 189th Avenue, Miramar, FL 33029",
  location: origin,
  footprint: {
    source: "Broward County Building Footprints",
    area_sqft: 1800,
    polygon_geojson: {
      type: "Polygon",
      coordinates: [
        [
          [-80.3996, 25.9979],
          [-80.3994, 25.9979],
          [-80.3994, 25.9981],
          [-80.3996, 25.9981],
          [-80.3996, 25.9979],
        ],
      ],
    },
  },
  roof: {
    facet_count: 4,
    area_sqft: 2012,
    total_squares: 20.12,
    dominant_pitch_rise_per_12: 6,
    edge_lengths_lf: { ridge: 14, hip: 108, valley: 0, eave: 172, rake: 0, pitch_change: 0 },
    facets: [
      facet("facet-1", [
        [0, 0, E],
        [50, 0, E],
        [32, 18, R],
        [18, 18, R],
      ]),
      facet("facet-2", [
        [50, 36, E],
        [0, 36, E],
        [18, 18, R],
        [32, 18, R],
      ]),
      facet("facet-3", [
        [0, 36, E],
        [0, 0, E],
        [18, 18, R],
      ]),
      facet("facet-4", [
        [50, 0, E],
        [50, 36, E],
        [32, 18, R],
      ]),
    ],
  },
  fallback: { available: false, mode: null, footprint_area_sqft: 1800, message: null },
  disclaimer: "Preliminary public-data result.",
} as unknown as RoofDetectionResponse;

describe("service edge totals in the report (step 8)", () => {
  it("carries the service totals into the drawing and still renders", async () => {
    const drawing = detectedFacetsToDrawing(response, "Metal Roof");
    expect(drawing.service_edge_lengths_lf).toEqual({
      ridge: 14,
      hip: 108,
      valley: 0,
      eave: 172,
      rake: 0,
      pitch_change: 0,
    });
    const withService = await roofDrawingPdf(
      "Sketch Report",
      drawing,
      "Ricardo Rodriguez",
      "3062 Southwest 189th Avenue, Miramar, FL 33029",
      [],
      {},
      { theme: "roofsnap" },
    );
    const withoutService = await roofDrawingPdf(
      "Sketch Report",
      { ...drawing, service_edge_lengths_lf: undefined },
      "Ricardo Rodriguez",
      "3062 Southwest 189th Avenue, Miramar, FL 33029",
      [],
      {},
      { theme: "roofsnap" },
    );
    const pagesWith = (await PDFDocument.load(withService)).getPageCount();
    const pagesWithout = (await PDFDocument.load(withoutService)).getPageCount();
    expect(pagesWith).toBe(pagesWithout);
    expect(pagesWith).toBeGreaterThanOrEqual(5);
  });
});

describe("cover junction row in the report (PDF-LINE-COVER-JUNCTION)", () => {
  const pageTexts = async (bytes: Uint8Array) => {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({
      data: bytes,
      isEvalSupported: false,
    } as never).promise;
    const texts: string[] = [];
    for (let index = 1; index <= doc.numPages; index++) {
      const page = await doc.getPage(index);
      const content = await page.getTextContent();
      texts.push(content.items.map((item) => (item as { str: string }).str).join(" "));
    }
    return texts.join("\n");
  };
  const render = async (edgeLengths: Record<string, number>) => {
    const variant = {
      ...response,
      roof: { ...response.roof, edge_lengths_lf: edgeLengths },
    } as unknown as RoofDetectionResponse;
    const drawing = detectedFacetsToDrawing(variant, "Metal Roof");
    const bytes = await roofDrawingPdf(
      "Sketch Report",
      drawing,
      "Ricardo Rodriguez",
      "2602 West 71st Place, Hialeah, FL 33016",
      [],
      {},
      { theme: "roofsnap" },
    );
    return { drawing, text: await pageTexts(bytes) };
  };

  it("carries cover_junction into the drawing and prints the row when > 0", async () => {
    const { drawing, text } = await render({
      ridge: 14,
      hip: 108,
      valley: 0,
      eave: 172,
      rake: 0,
      pitch_change: 0,
      cover_junction: 28.9,
    });
    expect(drawing.service_edge_lengths_lf?.cover_junction).toBe(28.9);
    expect(text).toContain("Cover junction");
    expect(text).toContain("28.9 ft.");
    expect(text).toContain("Pitch change");
    expect(text).toContain("0.0 ft.");
  }, 60000);

  it("prints no Cover junction row when the class is absent or zero", async () => {
    const absent = await render({
      ridge: 14,
      hip: 108,
      valley: 0,
      eave: 172,
      rake: 0,
      pitch_change: 0,
    });
    expect(absent.text).not.toContain("Cover junction");
    const zero = await render({
      ridge: 14,
      hip: 108,
      valley: 0,
      eave: 172,
      rake: 0,
      pitch_change: 0,
      cover_junction: 0,
    });
    expect(zero.text).not.toContain("Cover junction");
  });
});

describe("report polish (step 10)", () => {
  it("renders the filled pages when facet seam traces are offset by a hairline", async () => {
    // Two slopes whose traces of the shared seam sit 0.06 ft apart
    // leave a paper-white sliver between the fills at the outline
    // and along the seam; the renderer paints the facets' union as
    // an underlay so the sliver never shows. Rendering must keep
    // the full page structure either way.
    const offset = {
      ...response,
      roof: {
        ...response.roof,
        facet_count: 3,
        facets: [
          facet("facet-1", [
            [0, 0, E],
            [20, 0, E],
            [20, 18, R],
            [0, 18, R],
          ]),
          facet("facet-2", [
            [20.06, 0, E],
            [50, 0, E],
            [50, 18, R],
            [20.06, 18, R],
          ]),
          facet("facet-3", [
            [0, 18, R],
            [50, 18, R],
            [50, 36, E],
            [0, 36, E],
          ]),
        ],
      },
    } as unknown as RoofDetectionResponse;
    const drawing = detectedFacetsToDrawing(offset, "Metal Roof");
    const bytes = await roofDrawingPdf(
      "Sketch Report",
      drawing,
      "Test Customer",
      "1 Main Street",
      [],
      {},
      { theme: "roofsnap" },
    );
    expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThanOrEqual(5);
  });
});

describe("report layout (Fredy, 2026-11-30)", () => {
  // 1x1 PNG: valid bytes for pdf-lib's embedPng, used as the cover
  // aerial and a job photo. Photos no longer get their own pages,
  // so both cases below must render the same page count.
  const onePxPng = new Uint8Array(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  const photo = (category: string, name: string) => ({
    bytes: onePxPng,
    mime: "image/png",
    category,
    name,
    source: "USGS National Map",
    matchedAddress: "3062 Southwest 189th Avenue, Miramar, FL 33029",
  });
  const pageTexts = async (bytes: Uint8Array) => {
    // The main pdfjs-dist entry needs a browser worker; the legacy
    // build extracts text in this jsdom test env (standardFontDataUrl
    // warnings are harmless here).
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({
      data: bytes,
      // `isEvalSupported` is a valid pdf.js runtime option; the legacy
      // build's bundled types omit it.
      isEvalSupported: false,
    } as never).promise;
    const texts: string[] = [];
    for (let index = 1; index <= doc.numPages; index++) {
      const page = await doc.getPage(index);
      const content = await page.getTextContent();
      texts.push(content.items.map((item) => (item as { str: string }).str).join(" "));
    }
    return texts;
  };
  const countOccurrences = (text: string, needle: string) => text.split(needle).length - 1;

  it("shows title, date and address on the page-1 picture, the address exactly once per page, no quality-check block, the takeoff table, and no photo pages", async () => {
    const drawing = detectedFacetsToDrawing(response, "Metal Roof");
    const address = "3062 Southwest 189th Avenue, Miramar, FL 33029";
    const withPhotos = await roofDrawingPdf(
      "Sketch Report",
      drawing,
      "Ricardo Rodriguez",
      address,
      [photo("aerial", "Aerial view"), photo("exterior", "Front elevation")],
      { phone: "7866410582", email: "roofermasters@gmail.com" },
      { theme: "roofsnap" },
    );
    const withoutPhotos = await roofDrawingPdf(
      "Sketch Report",
      drawing,
      "Ricardo Rodriguez",
      address,
      [],
      {},
      { theme: "roofsnap" },
    );
    expect((await PDFDocument.load(withPhotos)).getPageCount()).toBe(
      (await PDFDocument.load(withoutPhotos)).getPageCount(),
    );
    const texts = await pageTexts(withPhotos);
    expect(texts.length).toBeGreaterThanOrEqual(6);
    expect(texts[0]).toContain("SKETCH REPORT");
    expect(texts[0]).toContain("Project from");
    for (const text of texts)
      expect(countOccurrences(text, "3062 SW 189th Ave, Miramar, FL 33029")).toBe(1);
    const all = texts.join(" ");
    expect(all).not.toContain("AUTOMATED REPORT QUALITY CHECK");
    expect(all).not.toContain("REVIEW REQUIRED");
    expect(all).not.toContain("unclassified edge");
    expect(all).not.toContain("PROJECT PHOTO");
    expect(all).toContain("ROOF PLANE TAKEOFF");
    expect(all).toContain("LiDAR facet-1");
  });

  it("still shows the address exactly once per page when the report title is the address", async () => {
    const drawing = detectedFacetsToDrawing(response, "Metal Roof");
    const address = "3062 Southwest 189th Avenue, Miramar, FL 33029";
    const bytes = await roofDrawingPdf(
      "Sketch Report",
      drawing,
      address,
      address,
      [],
      {},
      { theme: "roofsnap" },
    );
    const texts = await pageTexts(bytes);
    for (const text of texts)
      expect(countOccurrences(text, "3062 SW 189th Ave, Miramar, FL 33029")).toBe(1);
  });

  it("prints the long geocoded form once per page, short, with no county (Fredy, 2026-12-05)", async () => {
    const drawing = detectedFacetsToDrawing(response, "Metal Roof");
    // Fredy's 18100 report: the stored address is Nominatim's long
    // form, and the placeholder customer is named with it too.
    const address = "18100, Southwest 139th Court, Miami, Miami-Dade County";
    const bytes = await roofDrawingPdf(
      "Sketch Report",
      drawing,
      address,
      address,
      [],
      {},
      { theme: "roofsnap" },
    );
    const texts = await pageTexts(bytes);
    const all = texts.join(" ");
    expect(all).not.toContain("Miami-Dade County");
    expect(all).not.toContain("Southwest 139th Court");
    for (const text of texts)
      expect(countOccurrences(text, "18100 SW 139th Ct, Miami, FL")).toBe(1);
  });
});

describe("sketch report themes", () => {
  it("renders every theme with the same structure and a resizable logo", async () => {
    const drawing = detectedFacetsToDrawing(response, "Metal Roof");
    const themeIds = Object.keys(ROOF_REPORT_THEMES) as RoofReportThemeId[];
    expect(themeIds.length).toBeGreaterThanOrEqual(4);
    let expectedPages: number | null = null;
    for (const theme of themeIds) {
      const bytes = await roofDrawingPdf(
        "Sketch Report",
        drawing,
        "Ricardo Rodriguez",
        "3062 Southwest 189th Avenue, Miramar, FL 33029",
        [],
        {},
        { theme, logoScale: theme === "navy" ? 1.3 : 1 },
      );
      expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
      const doc = await PDFDocument.load(bytes);
      if (expectedPages === null) expectedPages = doc.getPageCount();
      expect(doc.getPageCount()).toBe(expectedPages);
      expect(doc.getPageCount()).toBeGreaterThanOrEqual(5);
    }
  });
});

describe("PDF report sketch fixes (Fredy, 2026-11-30)", () => {
  const onePxPng = new Uint8Array(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  const pageTexts = async (bytes: Uint8Array) => {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false } as never).promise;
    const texts: string[] = [];
    for (let index = 1; index <= doc.numPages; index++) {
      const page = await doc.getPage(index);
      const content = await page.getTextContent();
      texts.push(content.items.map((item) => (item as { str: string }).str).join(" "));
    }
    return texts;
  };

  it("maps the sketch onto the aerial through the photo's own geographic frame", async () => {
    const { aerialOverlayFrame, aerialOverlayPoint } = await import("@/lib/roof-drawing-pdf");
    const visualBox = { x: 0, y: 348, width: 612, height: 444 };
    const frame = aerialOverlayFrame(100, 100, visualBox, 25.998, -80.3995, 42);
    expect(frame).not.toBeNull();
    // Cover-fit of a square image into the 612x444 box: the image
    // spans the full width and overflows top and bottom equally.
    expect(frame!.rect).toEqual({ x: 0, y: 264, width: 612, height: 612 });
    expect(frame!.north).toBeCloseTo(25.998 + 42 / 110540, 6);
    expect(frame!.south).toBeCloseTo(25.998 - 42 / 110540, 6);
    const origin = { originLatitude: 25.998, originLongitude: -80.3995 };
    // The drawing origin is the photo centre: it maps to the centre
    // of the placed photo rect.
    const centre = aerialOverlayPoint(frame!, origin, { x: 0, z: 0 });
    expect(centre.x).toBeCloseTo(306, 0);
    expect(centre.y).toBeCloseTo(570, 0);
    // 10 ft east of the origin lands ~10 ft east on the page
    // (612 pt across 84 m of photo).
    const east = aerialOverlayPoint(frame!, origin, { x: 10, z: 0 });
    expect(east.x).toBeCloseTo(328.2, 0);
    expect(east.y).toBeCloseTo(570, 0);
    expect(aerialOverlayFrame(0, 100, visualBox, 25.998, -80.3995, 42)).toBeNull();
    expect(aerialOverlayFrame(100, 100, visualBox, 25.998, -80.3995, 0)).toBeNull();
  });

  it("renders with a georeferenced aerial cover, one eave number, and the placement check", async () => {
    const drawing = detectedFacetsToDrawing(response, "Metal Roof");
    const address = "3062 Southwest 189th Avenue, Miramar, FL 33029";
    const aerial = {
      bytes: onePxPng,
      mime: "image/png",
      category: "aerial",
      name: "Aerial view",
      source: "USGS National Map",
      latitude: 25.998,
      longitude: -80.3995,
      halfExtentMeters: 42,
    };
    const withAerial = await roofDrawingPdf(
      "Sketch Report",
      drawing,
      "Ricardo Rodriguez",
      address,
      [aerial],
      {},
      { theme: "roofsnap" },
    );
    const aerialNoExtent = {
      bytes: onePxPng,
      mime: "image/png",
      category: "aerial",
      name: "Aerial view",
      source: "USGS National Map",
      latitude: 25.998,
      longitude: -80.3995,
    };
    const withoutExtent = await roofDrawingPdf(
      "Sketch Report",
      drawing,
      "Ricardo Rodriguez",
      address,
      [aerialNoExtent],
      {},
      { theme: "roofsnap" },
    );
    // The overlay never changes the page count, and a photo without
    // a framed window still renders (no overlay, old cover).
    expect((await PDFDocument.load(withAerial)).getPageCount()).toBe(
      (await PDFDocument.load(withoutExtent)).getPageCount(),
    );
    const texts = await pageTexts(withAerial);
    const all = texts.join(" ");
    // L3: the zero "Category measurements" table is gone, so the
    // second eave number ("Eave edge 0.0 ft") with it; the takeoff
    // carries one TOTAL row counting each edge once.
    expect(all).not.toContain("Category measurements");
    expect(all).not.toContain("Eave edge");
    expect(all).not.toContain("Rake edge");
    expect(all).toContain("TOTAL (each edge once)");
    expect(all).toContain("Line measurements");
    // L4: the placement check is present; the old quality-check
    // block stays removed.
    expect(all).toContain("SKETCH PLACEMENT CHECK");
    expect(all).not.toContain("AUTOMATED REPORT QUALITY CHECK");
    // The synthetic gable drawing is clean: no lines flagged.
    expect(all).toContain("No lines flagged");
  });
});

describe("diagram orientation is north-up (Fredy, 2026-12-01)", () => {
  it("maps a north point above a south point and east right of west", async () => {
    const { diagramPlanPoint } = await import("@/lib/roof-drawing-pdf");
    const bounds = { minX: -30, maxX: 30, minZ: -30, maxZ: 20 };
    const box = { x: 0, y: 100, width: 500, height: 400 };
    const north = diagramPlanPoint({ x: 0, z: -30 }, bounds, box);
    const south = diagramPlanPoint({ x: 0, z: 20 }, bounds, box);
    // Drawing z grows southward while PDF page y grows upward, so
    // the north point must print higher on the page (greater y).
    expect(north.y).toBeGreaterThan(south.y);
    const east = diagramPlanPoint({ x: 30, z: 0 }, bounds, box);
    const west = diagramPlanPoint({ x: -30, z: 0 }, bounds, box);
    expect(east.x).toBeGreaterThan(west.x);
  });

  it("draws sw139's front-wing valley and hips on the north side of the front", async () => {
    // Live sw139 drawing (fixture: geometry real, geo-reference
    // longitude shifted +2 like the w7 fixtures, fake address):
    // the front (east) wing meets the main roof on its north side
    // with one valley (f5~f6) and two hips (f3~f5, f4~f6). Before
    // the fix the diagram pages mirrored the sketch north-south,
    // so that cluster printed on the south side instead and Fredy
    // reported it missing on the front-left (2026-12-01).
    const drawing = JSON.parse(
      readFileSync(resolve(process.cwd(), "src/test/fixtures/sw139-live-drawing.json"), "utf8"),
    ) as import("@/lib/roof-geometry").RoofDrawing;
    const bytes = await roofDrawingPdf(
      "Sketch Report",
      drawing,
      "Test Customer",
      "1 Test Street",
      [],
      {},
      { theme: "roofsnap" },
    );
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({ data: bytes, isEvalSupported: false } as never).promise;
    let diagramItems: { str: string; transform: number[] }[] | null = null;
    for (let index = 1; index <= doc.numPages; index++) {
      const page = await doc.getPage(index);
      const content = await page.getTextContent();
      const items = content.items as { str: string; transform: number[] }[];
      if (
        items
          .map((item) => item.str)
          .join(" ")
          .includes("MEASUREMENTS DIAGRAM")
      )
        diagramItems = items;
    }
    expect(diagramItems).not.toBeNull();
    const yOf = (label: string) => {
      const item = diagramItems!.find((entry) => entry.str === label);
      expect(item, `label ${label} on the measurements diagram`).toBeDefined();
      return item!.transform[5]!;
    };
    const southEaveY = yOf("53'0\"");
    // The valley labels (the shared seam is stored once per facet,
    // so the diagram carries both sides' labels) sit north of the
    // south eave, so they must print HIGHER on the page (greater
    // PDF y). Before the fix they printed below it.
    for (const valley of ["26'11\"", "27'0\""]) expect(yOf(valley)).toBeGreaterThan(southEaveY);
    // The north eaves print above the south eave too.
    expect(yOf("24'8\"")).toBeGreaterThan(southEaveY);
    expect(yOf("16'11\"")).toBeGreaterThan(southEaveY);
  });
});

describe("stage AO report fixes (step/wall rows, cover frame)", () => {
  const pageItems = async (bytes: Uint8Array) => {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({
      data: bytes,
      isEvalSupported: false,
    } as never).promise;
    const pages: { str: string; x: number; y: number }[][] = [];
    for (let index = 1; index <= doc.numPages; index++) {
      const page = await doc.getPage(index);
      const content = await page.getTextContent();
      pages.push(
        content.items.map((item) => {
          const typed = item as { str: string; transform: number[] };
          return { str: typed.str, x: typed.transform[4]!, y: typed.transform[5]! };
        }),
      );
    }
    return pages;
  };
  const renderVariant = async (edgeLengths: Record<string, number>) => {
    const variant = {
      ...response,
      roof: { ...response.roof, edge_lengths_lf: edgeLengths },
    } as unknown as RoofDetectionResponse;
    const drawing = detectedFacetsToDrawing(variant, "Metal Roof");
    const bytes = await roofDrawingPdf(
      "Sketch Report",
      drawing,
      "Ricardo Rodriguez",
      "3062 Southwest 189th Avenue, Miramar, FL 33029",
      [],
      {},
      { theme: "roofsnap" },
    );
    return { drawing, pages: await pageItems(bytes) };
  };
  const allText = (pages: { str: string }[][]) =>
    pages.map((items) => items.map((item) => item.str).join(" ")).join("\n");

  it("prints the service Step and Wall totals instead of the hardcoded 0.0 ft", async () => {
    const { drawing, pages } = await renderVariant({
      ridge: 14,
      hip: 108,
      valley: 0,
      eave: 172,
      rake: 0,
      pitch_change: 0,
      step: 34.3,
      wall: 12.5,
    });
    expect(drawing.service_edge_lengths_lf?.step).toBe(34.3);
    expect(drawing.service_edge_lengths_lf?.wall).toBe(12.5);
    const text = allText(pages);
    expect(text).toContain("Step");
    expect(text).toContain("34.3 ft.");
    expect(text).toContain("Wall");
    expect(text).toContain("12.5 ft.");
  }, 60000);

  it("falls back to the drawing's own step/wall when the totals predate D3", async () => {
    // One flat plane whose perimeter carries a 30 ft step edge and
    // a 30 ft wall edge. With pre-D3 service totals (no step/wall
    // keys) — and with no service totals at all — the rows must
    // print the drawing's own 30.0 ft, not the old hardcoded 0.0.
    const base: RoofDrawing = {
      planes: [
        {
          id: "plane-1",
          name: "Main roof",
          points: [
            { x: 0, y: 10, z: 0 },
            { x: 40, y: 10, z: 0 },
            { x: 40, y: 10, z: 30 },
            { x: 0, y: 10, z: 30 },
          ],
          edges: ["eave", "step", "rake", "wall"],
        },
      ],
      penetrations: [],
      waste: 10,
      roof_type: "Flat Roof",
      notes: "",
      condition: "",
      verified: false,
    };
    const preD3: RoofDrawing = {
      ...base,
      service_edge_lengths_lf: {
        ridge: 0,
        hip: 0,
        valley: 0,
        eave: 70,
        rake: 40,
        pitch_change: 0,
      },
    };
    for (const drawing of [preD3, base]) {
      const bytes = await roofDrawingPdf(
        "Sketch Report",
        drawing,
        "Test Customer",
        "1 Main Street",
        [],
        {},
        { theme: "roofsnap" },
      );
      const text = allText(await pageItems(bytes));
      expect(text).toContain("Step");
      expect(text).toContain("Wall");
      // Step and Wall are both 30.0 ft of the drawing's own edges;
      // the eave row prints the service total (70.0) when present,
      // so count at least the two step/wall occurrences.
      expect(text.split("30.0 ft.").length - 1).toBeGreaterThanOrEqual(2);
    }
  }, 60000);

  it("frames the no-photo cover sketch above the caption band, in the diagrams' orientation", async () => {
    // Per-facet pitches, so the pitch labels print in the decimal
    // form the label matcher below looks for (the shared fixture's
    // uniform 6/12 prints as a bare "6", indistinguishable from a
    // page number). The converter reads ring elevations as metres
    // over this fixture's 18 ft run, so a facet's ridge elevation
    // is E + pitch * 0.4572, and its pitch_degrees /
    // pitch_rise_per_12 must agree with that geometry or the
    // converter rejects the facet as inconsistent.
    const pitches = [5.3, 5.6, 6.2, 4.8];
    const pitched = {
      ...response,
      roof: {
        ...response.roof,
        facets: response.roof.facets.map((f, i) => {
          const pitch = pitches[i]!;
          return {
            ...f,
            pitch_degrees: (Math.atan(pitch / 12) * 180) / Math.PI,
            pitch_rise_per_12: pitch,
            boundary_latlon: f.boundary_latlon.map(
              ([lat, lon, elev]) =>
                [lat, lon, elev === R ? E + pitch * 0.4572 : elev] as [number, number, number],
            ),
          };
        }),
      },
    } as unknown as RoofDetectionResponse;
    const drawing = detectedFacetsToDrawing(pitched, "Metal Roof");
    const bytes = await roofDrawingPdf(
      "Sketch Report",
      drawing,
      "Ricardo Rodriguez",
      "3062 Southwest 189th Avenue, Miramar, FL 33029",
      [],
      {},
      { theme: "roofsnap" },
    );
    const pages = await pageItems(bytes);
    const pitchLabels = (items: { str: string; x: number; y: number }[]) =>
      items.filter((item) => /^\d\.\d$/.test(item.str));
    const cover = pitchLabels(pages[0]!);
    const diagram = pitchLabels(pages[1]!);
    expect(cover.length).toBe(4);
    expect(diagram.length).toBe(cover.length);
    // The frame: 26 pt side margins, bottom edge 14 pt above the
    // caption band's top (440), top edge 14 pt below the page top
    // (792). Before Stage AO the box ran y 362..778 and this
    // fixture's southern label printed at y ~436 — under the band.
    for (const label of cover) {
      expect(label.x).toBeGreaterThanOrEqual(26);
      expect(label.x).toBeLessThanOrEqual(586);
      expect(label.y).toBeGreaterThanOrEqual(454);
      expect(label.y).toBeLessThanOrEqual(778);
    }
    // Orientation: the cover labels must be the diagram labels
    // under a pure similarity (uniform scale, no rotation, no
    // mirror) — the same north-up frame the aerial and the
    // diagram pages use. Fit by facet order (both pages draw the
    // labels in plane order).
    const centroid = (pts: { x: number; y: number }[]) => ({
      x: pts.reduce((sum, p) => sum + p.x, 0) / pts.length,
      y: pts.reduce((sum, p) => sum + p.y, 0) / pts.length,
    });
    const ca = centroid(cover);
    const cb = centroid(diagram);
    let dot = 0;
    let cross = 0;
    let den = 0;
    cover.forEach((p, i) => {
      const ax = p.x - ca.x;
      const ay = p.y - ca.y;
      const bx = diagram[i]!.x - cb.x;
      const by = diagram[i]!.y - cb.y;
      dot += ax * bx + ay * by;
      cross += ax * by - ay * bx;
      den += ax * ax + ay * ay;
    });
    const rotationDeg = (Math.atan2(cross, dot) * 180) / Math.PI;
    const scale = Math.hypot(dot, cross) / den;
    expect(Math.abs(rotationDeg)).toBeLessThan(1);
    expect(scale).toBeGreaterThan(0);
    const cos = Math.cos((rotationDeg * Math.PI) / 180);
    const sin = Math.sin((rotationDeg * Math.PI) / 180);
    for (let i = 0; i < cover.length; i++) {
      const ax = cover[i]!.x - ca.x;
      const ay = cover[i]!.y - ca.y;
      const px = cb.x + scale * (cos * ax - sin * ay);
      const py = cb.y + scale * (sin * ax + cos * ay);
      expect(Math.hypot(px - diagram[i]!.x, py - diagram[i]!.y)).toBeLessThan(2);
    }
  }, 60000);
});
