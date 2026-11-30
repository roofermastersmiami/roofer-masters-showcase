import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  locateAddressByService,
  locateBuildingPin,
  verifyPinOnBuilding,
} from "@/lib/roof-analysis";

// The Miramar pattern from Fredy's 2026-11-27 report: the geocoder
// lands at (25.980179, -80.399509), on the street; the house is
// centred near (25.980211, -80.399791). Locate must place pin 1 on
// the footprint centroid the service selects, and any failure must
// fall back to the geocoded point (null here) exactly as before.
const GEOCODE = { lat: 25.980179, lon: -80.399509 };
const HOUSE_CENTROID = { lat: 25.98021, lon: -80.39979 };

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe("locateBuildingPin", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("returns the selected footprint centroid for the geocoded point", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(200, {
        status: "found",
        location: GEOCODE,
        footprint: {
          candidate_id: "6935a40f62203af2213020bf",
          provider: "Broward County Building Footprints",
          centroid: HOUSE_CENTROID,
          address_point_inside_footprint: false,
          address_to_footprint_distance_m: 8.0,
          source_id: 3587935,
          area_sqft: 3995.3,
        },
      }),
    );

    const result = await locateBuildingPin(
      "https://roof-detection.example.com",
      GEOCODE,
      "3062 SW 189TH AVE, MIRAMAR, FL, 33029",
    );

    expect(result).toEqual({
      lat: HOUSE_CENTROID.lat,
      lon: HOUSE_CENTROID.lon,
      candidateId: "6935a40f62203af2213020bf",
      // The Miramar geocode point sits on the street, 8 m outside
      // the (correct) footprint — the snap is usable, but it is NOT
      // a verified inside-footprint pin, and the caller must say so.
      inside: false,
      distanceM: 8.0,
      sourceId: 3587935,
      areaSqft: 3995.3,
    });
    expect(fetch).toHaveBeenCalledWith(
      "https://roof-detection.example.com/v1/roof/locate",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          lat: GEOCODE.lat,
          lon: GEOCODE.lon,
          street_address: "3062 SW 189TH AVE, MIRAMAR, FL, 33029",
        }),
      }),
    );
  });

  it("returns null when the service finds no footprint near the point", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(200, { status: "not_found", location: GEOCODE }),
    );

    await expect(
      locateBuildingPin("https://roof-detection.example.com", GEOCODE),
    ).resolves.toBeNull();
  });

  it("returns null on a service error so the caller keeps the geocoded point", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(503, { detail: "providers unavailable" }));

    await expect(
      locateBuildingPin("https://roof-detection.example.com", GEOCODE),
    ).resolves.toBeNull();
  });

  it("returns null when the service cannot be reached", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("network down"));

    await expect(
      locateBuildingPin("https://roof-detection.example.com", GEOCODE),
    ).resolves.toBeNull();
  });

  it("returns null for a malformed centroid instead of placing a bad pin", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(200, {
        status: "found",
        footprint: { candidate_id: "x", centroid: { lat: "25.98", lon: -80.39979 } },
      }),
    );

    await expect(
      locateBuildingPin("https://roof-detection.example.com", GEOCODE),
    ).resolves.toBeNull();
  });

  it("carries the match evidence for the 2875 Census point: the snap is the neighbour", async () => {
    // Live repro 2026-11-30: the US Census geocoder puts 2875 NW
    // 4th St at (25.7763065, -80.2420502), 73 m east of its own
    // house; /locate selects 2831 NW 4th St's footprint (source_id
    // 111519), 8.67 m away, point outside it. The pin must carry
    // that evidence so the form refuses to trust the snap.
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(200, {
        status: "found",
        location: { lat: 25.7763065, lon: -80.2420502 },
        matched_address: "2875 NW 4TH ST, MIAMI, FL, 33125",
        footprint: {
          candidate_id: "6ec9540b40daec1596f1f241",
          provider: "Miami-Dade County Building Footprints",
          source_id: 111519,
          area_sqft: 1315.6,
          centroid: { lat: 25.776432, lon: -80.2420324 },
          address_point_inside_footprint: false,
          address_to_footprint_distance_m: 8.67,
        },
      }),
    );

    const result = await locateBuildingPin(
      "https://roof-detection.example.com",
      { lat: 25.7763065, lon: -80.2420502 },
      "2875 NW 4TH ST, MIAMI, FL, 33125",
    );

    expect(result).toEqual({
      lat: 25.776432,
      lon: -80.2420324,
      candidateId: "6ec9540b40daec1596f1f241",
      inside: false,
      distanceM: 8.67,
      sourceId: 111519,
      areaSqft: 1315.6,
    });
  });
});

describe("locateAddressByService", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("resolves the address and its footprint in one service call", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(200, {
        status: "found",
        location: { lat: 25.7764444, lon: -80.2427649 },
        matched_address:
          "2875, Northwest 4th Street, Miami, Miami-Dade County, Florida, 33125, United States",
        footprint: {
          candidate_id: "f64afa5d59dc3eebb973526c",
          provider: "Miami-Dade County Building Footprints",
          source_id: 18468,
          area_sqft: 1988.6,
          centroid: { lat: 25.7764308, lon: -80.2427715 },
          address_point_inside_footprint: true,
          address_to_footprint_distance_m: 0.0,
        },
      }),
    );

    const result = await locateAddressByService(
      "https://roof-detection.example.com",
      "2875 NW 4TH ST, MIAMI, FL, 33125",
    );

    expect(result).toEqual({
      matchedAddress:
        "2875, Northwest 4th Street, Miami, Miami-Dade County, Florida, 33125, United States",
      lat: 25.7764444,
      lon: -80.2427649,
      footprint: {
        lat: 25.7764308,
        lon: -80.2427715,
        candidateId: "f64afa5d59dc3eebb973526c",
        inside: true,
        distanceM: 0,
        sourceId: 18468,
        areaSqft: 1988.6,
      },
    });
    expect(fetch).toHaveBeenCalledWith(
      "https://roof-detection.example.com/v1/roof/locate",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ street_address: "2875 NW 4TH ST, MIAMI, FL, 33125" }),
      }),
    );
  });

  it("keeps the service geocoded point when no outline is found", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(200, {
        status: "not_found",
        location: { lat: 25.7764444, lon: -80.2427649 },
        matched_address: "2875 NW 4TH ST, MIAMI, FL, 33125",
      }),
    );

    await expect(
      locateAddressByService(
        "https://roof-detection.example.com",
        "2875 NW 4TH ST, MIAMI, FL, 33125",
      ),
    ).resolves.toEqual({
      matchedAddress: "2875 NW 4TH ST, MIAMI, FL, 33125",
      lat: 25.7764444,
      lon: -80.2427649,
      footprint: null,
    });
  });

  it("returns null when the service is unavailable so the caller falls back to Census", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(503, { detail: "providers unavailable" }));

    await expect(
      locateAddressByService(
        "https://roof-detection.example.com",
        "2875 NW 4TH ST, MIAMI, FL, 33125",
      ),
    ).resolves.toBeNull();
  });
});

describe("verifyPinOnBuilding", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("passes a pin that lies inside its building outline", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(200, {
        status: "found",
        footprint: {
          candidate_id: "f64afa5d59dc3eebb973526c",
          centroid: { lat: 25.7764308, lon: -80.2427715 },
          address_point_inside_footprint: true,
          address_to_footprint_distance_m: 0.0,
          source_id: 18468,
          area_sqft: 1988.6,
        },
      }),
    );

    await expect(
      verifyPinOnBuilding(
        "https://roof-detection.example.com",
        { lat: 25.776408, lon: -80.242761 },
        "2875 NW 4TH ST, MIAMI, FL, 33125",
      ),
    ).resolves.toBeNull();
  });

  it("refuses a pin that is off-outline so the neighbour is never measured", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(200, {
        status: "found",
        footprint: {
          candidate_id: "6ec9540b40daec1596f1f241",
          centroid: { lat: 25.776432, lon: -80.2420324 },
          address_point_inside_footprint: false,
          address_to_footprint_distance_m: 8.67,
          source_id: 111519,
          area_sqft: 1315.6,
        },
      }),
    );

    const message = await verifyPinOnBuilding(
      "https://roof-detection.example.com",
      { lat: 25.7763065, lon: -80.2420502 },
      "2875 NW 4TH ST, MIAMI, FL, 33125",
    );

    expect(message).toMatch(/not on a building outline/);
    expect(message).toMatch(/wrong building/);
  });

  it("passes when nothing can be proven, so an outage never blocks a measurement", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(503, { detail: "providers unavailable" }));

    await expect(
      verifyPinOnBuilding(
        "https://roof-detection.example.com",
        { lat: 25.776408, lon: -80.242761 },
        "2875 NW 4TH ST, MIAMI, FL, 33125",
      ),
    ).resolves.toBeNull();
  });
});
