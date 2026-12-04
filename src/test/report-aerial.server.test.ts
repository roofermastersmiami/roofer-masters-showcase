import { describe, expect, it } from "vitest";
import { encode as encodeJpeg } from "jpeg-js";
import { aerialTilePlan } from "@/lib/aerial-photo";
import {
  AERIAL_SOURCE_BROWARD,
  AERIAL_SOURCE_MIAMI_DADE,
  REPORT_AERIAL_SOURCE,
  aerialCountyFor,
  exportCropRect,
  exportWindowMismatchPx,
  fetchReportAerialImage,
  fpacExportImageUrl,
  woolpertExportImageUrl,
  type GeoWindow,
} from "@/lib/report-aerial.server";

// Minimal JPEG: SOI + APP0 + payload + EOI (enough for the
// exportImage paths, which check the SOI marker and content type,
// not full decodability).
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 1, 2, 3, 0xff, 0xd9]);

// A real, decodable 256×256 JPEG tile for the Broward stitch,
// which decodes every tile it composites. The pattern is
// position-dependent on purpose — R follows x, G follows y, B is
// constant — so a channel rotation or a misaligned composite in
// the stitch changes the expected pixel values and fails the
// test, instead of passing on a solid colour.
const TILE_JPEG: Uint8Array = (() => {
  const data = new Uint8Array(256 * 256 * 4);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const i = (y * 256 + x) * 4;
      data[i] = x;
      data[i + 1] = y;
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  return new Uint8Array(encodeJpeg({ width: 256, height: 256, data }, 95).data);
})();

function jpegResponse(bytes: Uint8Array = JPEG_BYTES) {
  return new Response(bytes as BodyInit, {
    status: 200,
    headers: { "content-type": "image/jpeg" },
  });
}

/** A fetcher that routes by URL substring; unmatched URLs 404.
 * Handlers receive the URL and may return a Response or an Error
 * (thrown). Every requested URL is recorded in `calls`. */
function routingFetcher(
  routes: { match: string; respond: (url: string) => Response | Error }[],
  calls: string[],
) {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    for (const route of routes) {
      if (url.includes(route.match)) {
        const result = route.respond(url);
        if (result instanceof Error) throw result;
        return result;
      }
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

/** A pjson probe answer for an exportImage request: the JSON
 * body ArcGIS returns, carrying the extent the service
 * actually rendered (real answers also carry a generated-file
 * href; the flow deliberately does not use it — see the
 * module). By default the extent equals the requested bbox
 * (no adjustment); `expandNs` widens the latitude span around
 * the centre, mimicking the square-pixel expansion measured
 * live on Woolpert2025 (the returned north–south span is
 * ~1.1037x the requested one at Miami latitudes). */
function exportProbeResponse(url: string, expandNs = 1) {
  const bbox = new URL(url).searchParams.get("bbox")!.split(",").map(Number);
  const [west, south, east, north] = bbox as [number, number, number, number];
  const midLat = (south + north) / 2;
  const halfNs = ((north - south) / 2) * expandNs;
  return new Response(
    JSON.stringify({
      href: "https://arcgisoutput.invalid/exported-image.jpg",
      extent: { xmin: west, ymin: midLat - halfNs, xmax: east, ymax: midLat + halfNs },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

/** Routes for one export source under the two-step flow: the
 * f=pjson probe is answered from the request's own bbox; the
 * f=image fetch goes to the supplied image handler. */
function exportRoutes(match: string, respond: (url: string) => Response | Error, expandNs = 1) {
  return [
    {
      match,
      respond: (url: string) =>
        url.includes("f=pjson") ? exportProbeResponse(url, expandNs) : respond(url),
    },
  ];
}

// Test points (verified against the live services, 2026-11-27).
const MIRAMAR = { lat: 25.9802103, lon: -80.399521 }; // Broward
const WEST_PARK = { lat: 25.979306, lon: -80.186822 }; // Broward
const MIAMI = { lat: 25.7617, lon: -80.1918 }; // Miami-Dade
const SW_MIAMI_DADE = { lat: 25.65, lon: -80.42 }; // Miami-Dade (18100 SW 139th Ct area)
const JACKSONVILLE = { lat: 30.3322, lon: -81.6557 }; // neither county

describe("aerialCountyFor", () => {
  it("routes Broward points to the Broward chain", () => {
    expect(aerialCountyFor(MIRAMAR.lat, MIRAMAR.lon)).toBe("broward");
    expect(aerialCountyFor(WEST_PARK.lat, WEST_PARK.lon)).toBe("broward");
    expect(aerialCountyFor(26.1224, -80.1373)).toBe("broward"); // Fort Lauderdale
  });

  it("routes Miami-Dade points to the Miami-Dade chain", () => {
    expect(aerialCountyFor(MIAMI.lat, MIAMI.lon)).toBe("miami-dade");
    expect(aerialCountyFor(SW_MIAMI_DADE.lat, SW_MIAMI_DADE.lon)).toBe("miami-dade");
  });

  it("sends everything else to the universal fallback", () => {
    expect(aerialCountyFor(JACKSONVILLE.lat, JACKSONVILLE.lon)).toBe("other");
    // Broward latitude but west of the Aerials2026_V2 extent (the
    // Everglades): no county chain claims it.
    expect(aerialCountyFor(26.1, -80.6)).toBe("other");
  });
});

describe("export URL builders", () => {
  it("builds a Woolpert2025 exportImage URL for the ±42 m property window at native resolution", () => {
    const url = woolpertExportImageUrl(MIAMI.lat, MIAMI.lon);
    expect(url).toContain("imageserverintra.miamidade.gov");
    expect(url).toContain("Woolpert2025");
    expect(url).toContain("format=jpg");
    // The extent probe: the JSON answer carries the extent the
    // service actually rendered (see the extent-honesty tests).
    expect(url).toContain("f=pjson");
    // Native pixels are 0.0762 m: an 84 m window is ~1102 px.
    expect(url).toContain("size=1102%2C1102");
    const bbox = new URL(url).searchParams.get("bbox")!.split(",").map(Number);
    expect(bbox[2]! - bbox[0]!).toBeCloseTo(
      (2 * 42) / (111320 * Math.cos((MIAMI.lat * Math.PI) / 180)),
      5,
    );
    expect(bbox[3]! - bbox[1]!).toBeCloseTo((2 * 42) / 110540, 5);
  });

  it("builds an FPAC NAIP exportImage URL (the universal fallback)", () => {
    const url = fpacExportImageUrl(MIRAMAR.lat, MIRAMAR.lon);
    expect(url).toContain("apps.geo.fpac.usda.gov");
    expect(url).toContain("conus_naip");
    expect(url).toContain("format=jpg");
    expect(url).toContain("size=1024%2C1024");
    const bbox = new URL(url).searchParams.get("bbox")!.split(",").map(Number);
    expect(bbox[3]! - bbox[1]!).toBeCloseTo((2 * 42) / 110540, 5);
  });
});

describe("report aerial source chain", () => {
  it("Miami-Dade: Woolpert probe + image, county attribution, bytes round-trip", async () => {
    const calls: string[] = [];
    const result = await fetchReportAerialImage(
      MIAMI.lat,
      MIAMI.lon,
      routingFetcher(
        exportRoutes("Woolpert2025", () => jpegResponse()),
        calls,
      ),
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("Woolpert2025");
    expect(calls[0]).toContain("f=pjson");
    expect(calls[1]).toContain("Woolpert2025");
    expect(calls[1]).toContain("f=image");
    if (!("imageBase64" in result))
      throw new Error(`expected success, got ${JSON.stringify(result)}`);
    expect(new Uint8Array(Buffer.from(result.imageBase64, "base64"))).toEqual(JPEG_BYTES);
    expect(result.mime).toBe("image/jpeg");
    expect(result.source).toBe(AERIAL_SOURCE_MIAMI_DADE);
    expect(result.source).toBe("Miami-Dade County GIS");
  });

  it("Miami-Dade: a Woolpert failure falls back to FPAC NAIP", async () => {
    const calls: string[] = [];
    const result = await fetchReportAerialImage(
      MIAMI.lat,
      MIAMI.lon,
      routingFetcher(
        [
          { match: "Woolpert2025", respond: () => new Response("nope", { status: 503 }) },
          ...exportRoutes("conus_naip", () => jpegResponse()),
        ],
        calls,
      ),
    );
    expect(calls).toHaveLength(3);
    if (!("imageBase64" in result))
      throw new Error(`expected success, got ${JSON.stringify(result)}`);
    expect(result.source).toBe(REPORT_AERIAL_SOURCE);
    expect(result.source).toContain("NAIP");
  });

  it("other counties go straight to FPAC NAIP — no county source is touched", async () => {
    const calls: string[] = [];
    const result = await fetchReportAerialImage(
      JACKSONVILLE.lat,
      JACKSONVILLE.lon,
      routingFetcher(
        exportRoutes("conus_naip", () => jpegResponse()),
        calls,
      ),
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("conus_naip");
    expect(calls[1]).toContain("conus_naip");
    expect(calls[1]).toContain("f=image");
    if (!("imageBase64" in result))
      throw new Error(`expected success, got ${JSON.stringify(result)}`);
    expect(result.source).toBe(REPORT_AERIAL_SOURCE);
  });

  it("reports the fallback's HTTP failure when every source fails", async () => {
    const calls: string[] = [];
    const result = await fetchReportAerialImage(
      JACKSONVILLE.lat,
      JACKSONVILLE.lon,
      routingFetcher(
        [{ match: "conus_naip", respond: () => new Response("nope", { status: 503 }) }],
        calls,
      ),
    );
    expect(result).toEqual({ error: expect.stringContaining("503"), stage: "imagery" });
  });

  it("rejects a 200 response that is not a JPEG (ArcGIS error page)", async () => {
    const result = await fetchReportAerialImage(
      JACKSONVILLE.lat,
      JACKSONVILLE.lon,
      routingFetcher(
        [
          {
            match: "conus_naip",
            respond: () =>
              new Response("<html>error</html>", {
                status: 200,
                headers: { "content-type": "text/html" },
              }),
          },
        ],
        [],
      ),
    );
    expect(result).toMatchObject({ stage: "imagery_response" });
  });

  it("rejects unusable coordinates without calling the fetcher", async () => {
    const calls: string[] = [];
    const result = await fetchReportAerialImage(91, -80.39, routingFetcher([], calls));
    expect(result).toMatchObject({ stage: "coordinates" });
    expect(calls).toHaveLength(0);
  });
});

describe("Broward cover stitch", () => {
  it("stitches Aerials2026_V2 z20 tiles into one JPEG with county attribution", async () => {
    const calls: string[] = [];
    const result = await fetchReportAerialImage(
      MIRAMAR.lat,
      MIRAMAR.lon,
      routingFetcher([{ match: "Aerials2026_V2", respond: () => jpegResponse(TILE_JPEG) }], calls),
    );
    if (!("imageBase64" in result))
      throw new Error(`expected success, got ${JSON.stringify(result)}`);
    expect(result.source).toBe(AERIAL_SOURCE_BROWARD);
    // Only county tiles were requested — no Esri, no FPAC.
    expect(calls.length).toBeGreaterThan(0);
    for (const url of calls) {
      expect(url).toContain("Aerials2026_V2");
      expect(url).toContain("/tile/20/");
    }
    // The stitched JPEG is exactly the framed crop of the z20
    // tile plan, and it really decodes.
    const bytes = new Uint8Array(Buffer.from(result.imageBase64, "base64"));
    expect(bytes[0]).toBe(0xff);
    expect(bytes[1]).toBe(0xd8);
    const plan = aerialTilePlan(MIRAMAR.lat, MIRAMAR.lon, 20, 42);
    expect(calls).toHaveLength(plan.tiles.length);
    const { decode } = await import("jpeg-js");
    const decoded = decode(bytes, { useTArray: true });
    expect(decoded.width).toBe(plan.crop.size);
    expect(decoded.height).toBe(plan.crop.size);
    // Channel integrity: the output's top-left pixel is the tile
    // pattern at the crop origin (tile-local x ≈ crop.x, y ≈
    // crop.y within the first tile), and R still increases with x
    // across the frame. A one-byte misalignment in the composite
    // would put alpha (255) in the red channel everywhere and
    // fail both checks.
    const cropX = Math.round(plan.crop.x) % 256;
    const cropY = Math.round(plan.crop.y) % 256;
    const px = (x: number, y: number) => {
      const i = (y * decoded.width + x) * 4;
      return [decoded.data[i]!, decoded.data[i + 1]!, decoded.data[i + 2]!] as const;
    };
    const [r0, g0, b0] = px(0, 0);
    expect(Math.abs(r0 - cropX)).toBeLessThanOrEqual(16);
    expect(Math.abs(g0 - cropY)).toBeLessThanOrEqual(16);
    expect(Math.abs(b0 - 128)).toBeLessThanOrEqual(16);
    expect(px(200, 0)[0]).toBeGreaterThan(px(10, 0)[0]);
  });

  it("fills 404'd county slots with Esri tiles and says so in the attribution", async () => {
    const calls: string[] = [];
    let browardServed = 0;
    const result = await fetchReportAerialImage(
      MIRAMAR.lat,
      MIRAMAR.lon,
      routingFetcher(
        [
          {
            match: "Aerials2026_V2",
            respond: () => {
              browardServed += 1;
              // Only the first slot has county coverage; the rest
              // 404 (flight-block edge) and must fall back per tile.
              return browardServed === 1
                ? jpegResponse(TILE_JPEG)
                : new Response("no tile", { status: 404 });
            },
          },
          { match: "World_Imagery", respond: () => jpegResponse(TILE_JPEG) },
        ],
        calls,
      ),
    );
    if (!("imageBase64" in result))
      throw new Error(`expected success, got ${JSON.stringify(result)}`);
    expect(result.source).toContain("Broward County");
    expect(result.source).toContain("Esri");
    expect(calls.some((url) => url.includes("World_Imagery"))).toBe(true);
    expect(calls.some((url) => url.includes("conus_naip"))).toBe(false);
  });

  it("attributes an all-Esri stitch to Esri when the county has no tiles at all", async () => {
    const result = await fetchReportAerialImage(
      MIRAMAR.lat,
      MIRAMAR.lon,
      routingFetcher(
        [
          { match: "Aerials2026_V2", respond: () => new Response("no tile", { status: 404 }) },
          { match: "World_Imagery", respond: () => jpegResponse(TILE_JPEG) },
        ],
        [],
      ),
    );
    if (!("imageBase64" in result))
      throw new Error(`expected success, got ${JSON.stringify(result)}`);
    expect(result.source).toContain("Esri World Imagery");
    expect(result.source).not.toContain("Broward");
  });

  it("abandons the stitch for FPAC NAIP when a slot can't be filled either way", async () => {
    const calls: string[] = [];
    const result = await fetchReportAerialImage(
      MIRAMAR.lat,
      MIRAMAR.lon,
      routingFetcher(
        [
          { match: "Aerials2026_V2", respond: () => new Response("no tile", { status: 404 }) },
          { match: "World_Imagery", respond: () => new Response("no tile", { status: 404 }) },
          ...exportRoutes("conus_naip", () => jpegResponse()),
        ],
        calls,
      ),
    );
    if (!("imageBase64" in result))
      throw new Error(`expected success, got ${JSON.stringify(result)}`);
    expect(result.source).toBe(REPORT_AERIAL_SOURCE);
    expect(calls.some((url) => url.includes("conus_naip"))).toBe(true);
  });
});

describe("report aerial framing", () => {
  it("threads a caller-supplied half extent into the Woolpert window", async () => {
    const calls: string[] = [];
    const result = await fetchReportAerialImage(
      MIAMI.lat,
      MIAMI.lon,
      routingFetcher(
        exportRoutes("Woolpert2025", () => jpegResponse()),
        calls,
      ),
      25,
    );
    expect("imageBase64" in result).toBe(true);
    const bbox = new URL(calls[0]!).searchParams.get("bbox")!.split(",").map(Number);
    expect(bbox[3]! - bbox[1]!).toBeCloseTo((2 * 25) / 110540, 5);
    expect(bbox[2]! - bbox[0]!).toBeCloseTo(
      (2 * 25) / (111320 * Math.cos((MIAMI.lat * Math.PI) / 180)),
      5,
    );
  });

  it("clamps an out-of-range half extent to the supported window", async () => {
    const calls: string[] = [];
    await fetchReportAerialImage(
      MIAMI.lat,
      MIAMI.lon,
      routingFetcher([{ match: "Woolpert2025", respond: () => jpegResponse() }], calls),
      500,
    );
    const bbox = new URL(calls[0]!).searchParams.get("bbox")!.split(",").map(Number);
    expect(bbox[3]! - bbox[1]!).toBeCloseTo((2 * 60) / 110540, 5);
  });
});

describe("export extent honesty", () => {
  // The window a ±42 m Miami-Dade request asks for, and the
  // extent Woolpert2025 actually returned for it live on
  // 2026-12-04: same centre and longitude span, latitude span
  // widened by the square-pixel rule (x1.1037).
  const WINDOW: GeoWindow = {
    west: -80.3366882,
    south: 25.8864424,
    east: -80.3352452,
    north: 25.8877424,
  };
  const EXPANDED: GeoWindow = {
    west: -80.3366882,
    south: 25.886375083711126,
    east: -80.3352452,
    north: 25.887809716288874,
  };

  it("measures the live Woolpert expansion at ~89 px on a 1897x1886 image", () => {
    expect(exportWindowMismatchPx(1897, 1886, EXPANDED, WINDOW)).toBeGreaterThan(80);
    expect(exportWindowMismatchPx(1897, 1886, EXPANDED, WINDOW)).toBeLessThan(97);
    expect(exportWindowMismatchPx(1897, 1886, WINDOW, WINDOW)).toBe(0);
  });

  it("crops an expanded extent symmetrically back to the window", () => {
    const rect = exportCropRect(1897, 1886, EXPANDED, WINDOW);
    if (!rect) throw new Error("expected a crop rect");
    expect(rect.x).toBe(0);
    expect(rect.width).toBe(1897);
    // The requested window is the middle 1/1.1037 of the height.
    expect(rect.y).toBeGreaterThan(80);
    expect(rect.y).toBeLessThan(97);
    expect(Math.abs(rect.height - 1886 / 1.1037)).toBeLessThan(3);
    expect(Math.abs(rect.y - (1886 - rect.height) / 2)).toBeLessThanOrEqual(1);
  });

  it("needs no crop when the extent already equals the window", () => {
    expect(exportCropRect(1102, 1102, WINDOW, WINDOW)).toBeNull();
  });

  it("refuses to crop when the window is not inside the returned extent", () => {
    const elsewhere: GeoWindow = {
      west: WINDOW.west + 0.01,
      south: WINDOW.south,
      east: WINDOW.east + 0.01,
      north: WINDOW.north,
    };
    expect(exportCropRect(1102, 1102, elsewhere, WINDOW)).toBeNull();
  });

  it("crops the fetched photo back to the requested window end to end", async () => {
    // A position-dependent pattern (R follows x, G follows y)
    // so the crop's placement is checkable pixel by pixel.
    const SIZE = 512;
    const data = new Uint8Array(SIZE * SIZE * 4);
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const i = (y * SIZE + x) * 4;
        data[i] = Math.round((x / (SIZE - 1)) * 255);
        data[i + 1] = Math.round((y / (SIZE - 1)) * 255);
        data[i + 2] = 64;
        data[i + 3] = 255;
      }
    }
    const pattern = new Uint8Array(encodeJpeg({ width: SIZE, height: SIZE, data }, 95).data);
    const result = await fetchReportAerialImage(
      MIAMI.lat,
      MIAMI.lon,
      routingFetcher(
        exportRoutes("Woolpert2025", () => jpegResponse(pattern), 1.1037),
        [],
      ),
    );
    if (!("imageBase64" in result))
      throw new Error(`expected success, got ${JSON.stringify(result)}`);
    const bytes = new Uint8Array(Buffer.from(result.imageBase64, "base64"));
    const { decode } = await import("jpeg-js");
    const decoded = decode(bytes, { useTArray: true });
    // Width untouched; height is the requested window's share
    // of the expanded image, and the kept rows are the middle
    // ones: the top row's G matches the source row the crop
    // starts at, not row 0.
    expect(decoded.width).toBe(SIZE);
    expect(Math.abs(decoded.height - SIZE / 1.1037)).toBeLessThanOrEqual(2);
    const px = (x: number, y: number) => {
      const i = (y * decoded.width + x) * 4;
      return [decoded.data[i]!, decoded.data[i + 1]!] as const;
    };
    const y0 = Math.round(((SIZE - decoded.height) / 2) * (255 / (SIZE - 1)));
    expect(Math.abs(px(0, 0)[1] - y0)).toBeLessThanOrEqual(10);
    expect(px(0, 0)[1]).toBeGreaterThan(6);
    expect(px(SIZE - 1, 0)[0]).toBeGreaterThan(px(0, 0)[0]);
    const yLast = Math.round(
      ((SIZE - decoded.height) / 2 + decoded.height - 1) * (255 / (SIZE - 1)),
    );
    expect(Math.abs(px(0, decoded.height - 1)[1] - yLast)).toBeLessThanOrEqual(10);
  });

  it("fails the attempt when the probe carries no usable extent", async () => {
    const result = await fetchReportAerialImage(
      JACKSONVILLE.lat,
      JACKSONVILLE.lon,
      routingFetcher(
        [
          {
            match: "conus_naip",
            respond: () =>
              new Response(JSON.stringify({}), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
          },
        ],
        [],
      ),
    );
    expect(result).toMatchObject({ stage: "imagery_response" });
  });
});
