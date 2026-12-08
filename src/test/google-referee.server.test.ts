import { describe, expect, it, vi } from "vitest";
import {
  googleRefereeApiKey,
  refereeMonthlyCallCap,
  refereeMonthKey,
  runGoogleReferee,
} from "@/lib/google-referee.server";
import { drawingSchema, type RoofDrawing } from "@/lib/roof-geometry";

// The referee's server half, with Google and the database both
// faked: no test ever calls the live API (the free-tier rules and
// Fredy's key discipline both forbid it), and the counting/caching
// behaviour is pinned against the fake store.

const COMPANY_ID = "b54b9973-66bc-4cc9-aa33-5020d6f8a7e1";
const PROPERTY_ID = "33333333-3333-4333-8333-333333333333";
const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const DRAWING_ID = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-06T17:00:00Z");
const KEY_ENV = { GOOGLE_SOLAR_API_KEY: "test-key-not-a-real-key" };

type Row = Record<string, unknown>;

class FakeQuery {
  private filters: Array<(r: Row) => boolean> = [];
  constructor(
    private store: FakeStore,
    private table: string,
  ) {}
  select(): this {
    return this;
  }
  eq(col: string, val: unknown): this {
    this.filters.push((r) => r[col] === val);
    return this;
  }
  async maybeSingle(): Promise<{ data: Row | null; error: null }> {
    const rows = (this.store.tables[this.table] ?? []).filter((r) =>
      this.filters.every((f) => f(r)),
    );
    return { data: rows[0] ?? null, error: null };
  }
  async upsert(row: Row, opts: { onConflict: string }): Promise<{ data: null; error: null }> {
    const table = (this.store.tables[this.table] ??= []);
    const key = opts.onConflict;
    const idx = table.findIndex((r) => r[key] === row[key]);
    if (idx >= 0) table[idx] = { ...table[idx], ...row };
    else table.push({ ...row });
    this.store.upserts.push({ table: this.table, row });
    return { data: null, error: null };
  }
}

class FakeStore {
  tables: Record<string, Row[]> = {};
  upserts: { table: string; row: Row }[] = [];
  from(table: string): FakeQuery {
    return new FakeQuery(this, table);
  }
}

function flatDrawing(withGeoReference = true): RoofDrawing {
  return drawingSchema.parse({
    roof_type: "Shingle Roof",
    waste: 10,
    condition: "good",
    notes: "",
    verified: false,
    penetrations: [],
    planes: [
      {
        id: "p1",
        name: "p1",
        points: [
          { x: 0, y: 10, z: 0 },
          { x: 20, y: 10, z: 0 },
          { x: 20, y: 10, z: 20 },
          { x: 0, y: 10, z: 20 },
        ],
        edges: ["eave", "rake", "eave", "rake"],
      },
    ],
    ...(withGeoReference
      ? {
          geo_reference: {
            addressLatitude: 25.7617,
            addressLongitude: -80.1918,
            originLatitude: 25.7617,
            originLongitude: -80.1918,
          },
        }
      : {}),
  });
}

function insightsBody(areaSqft: number, imagery = { year: 2023, month: 5, day: 3 }) {
  return {
    imageryDate: imagery,
    imageryQuality: "HIGH",
    solarPotential: {
      wholeRoofStats: { areaMeters2: areaSqft / 10.7639 },
      roofSegmentStats: [
        { pitchDegrees: 0, azimuthDegrees: 90, stats: { areaMeters2: areaSqft / 10.7639 } },
      ],
    },
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const ORDER = {
  id: ORDER_ID,
  company_id: COMPANY_ID,
  property_id: PROPERTY_ID,
  address: "1 Test Way, Miami, FL 33101",
};

function runWith(
  store: FakeStore,
  fetchImpl: never,
  drawing = flatDrawing(),
  env: Record<string, string | undefined> = KEY_ENV,
) {
  return runGoogleReferee(store as never, {
    order: ORDER,
    drawingId: DRAWING_ID,
    drawing,
    now: NOW,
    env,
    fetchImpl,
  });
}

describe("referee configuration", () => {
  it("is off without a key, and off outright when the kill switch is set", () => {
    expect(googleRefereeApiKey({})).toBeNull();
    expect(
      googleRefereeApiKey({ GOOGLE_SOLAR_API_KEY: "x", GOOGLE_SOLAR_REFEREE: "off" }),
    ).toBeNull();
    expect(googleRefereeApiKey({ GOOGLE_SOLAR_API_KEY: "x" })).toBe("x");
  });

  it("caps the month far below the free allowance, whatever the env asks", () => {
    expect(refereeMonthlyCallCap({})).toBe(2000);
    expect(refereeMonthlyCallCap({ GOOGLE_SOLAR_REFEREE_MONTHLY_CAP: "50" })).toBe(50);
    expect(refereeMonthlyCallCap({ GOOGLE_SOLAR_REFEREE_MONTHLY_CAP: "999999" })).toBe(10000);
    expect(refereeMonthlyCallCap({ GOOGLE_SOLAR_REFEREE_MONTHLY_CAP: "banana" })).toBe(2000);
  });

  it("keys usage by UTC month", () => {
    expect(refereeMonthKey(NOW)).toBe("2026-12");
  });
});

describe("runGoogleReferee", () => {
  it("does nothing at all without a key — no fetch, no writes", async () => {
    const store = new FakeStore();
    const fetchImpl = vi.fn(async () => jsonResponse(200, insightsBody(400)));
    const outcome = await runWith(store, fetchImpl as never, flatDrawing(), {});
    expect(outcome).toEqual({ kind: "off" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(store.upserts).toEqual([]);
  });

  it("fetches once for a geo-referenced drawing, stores the verdict, counts one call", async () => {
    const store = new FakeStore();
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      urls.push(url);
      return jsonResponse(200, insightsBody(396));
    });
    const outcome = await runWith(store, fetchImpl as never);
    expect(outcome).toEqual({ kind: "stored", verdict: "backs" });
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("solar.googleapis.com");
    expect(urls[0]).not.toContain("geocode");
    const checks = store.tables["roof_referee_checks"] ?? [];
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({
      drawing_id: DRAWING_ID,
      verdict: "backs",
      company_id: COMPANY_ID,
    });
    const usage = store.tables["roof_referee_usage"] ?? [];
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ month: "2026-12", calls: 1 });
  });

  it("never re-fetches a drawing that already holds a fresh verdict", async () => {
    const store = new FakeStore();
    store.tables["roof_referee_checks"] = [
      {
        drawing_id: DRAWING_ID,
        verdict: "flag",
        fetched_at: "2026-12-06T10:00:00.000Z",
        explanation: "Earlier verdict.",
      },
    ];
    const fetchImpl = vi.fn(async () => jsonResponse(200, insightsBody(396)));
    const outcome = await runWith(store, fetchImpl as never);
    expect(outcome).toEqual({ kind: "cached", verdict: "flag" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("hard-stops at the monthly cap before any call is made", async () => {
    const store = new FakeStore();
    store.tables["roof_referee_usage"] = [{ month: "2026-12", calls: 2 }];
    const fetchImpl = vi.fn(async () => jsonResponse(200, insightsBody(396)));
    const outcome = await runWith(store, fetchImpl as never, flatDrawing(), {
      ...KEY_ENV,
      GOOGLE_SOLAR_REFEREE_MONTHLY_CAP: "2",
    });
    expect(outcome).toEqual({ kind: "capped" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(store.tables["roof_referee_checks"] ?? []).toHaveLength(0);
  });

  it("counts every HTTP call, including quality fallbacks", async () => {
    const store = new FakeStore();
    let insightsCalls = 0;
    const fetchImpl = vi.fn(async () => {
      insightsCalls += 1;
      return insightsCalls === 1 ? jsonResponse(404, {}) : jsonResponse(200, insightsBody(396));
    });
    const outcome = await runWith(store, fetchImpl as never);
    expect(outcome).toEqual({ kind: "stored", verdict: "backs" });
    expect(store.tables["roof_referee_usage"]?.[0]).toMatchObject({ calls: 2 });
  });

  it("records 'no building data' as an unavailable verdict when every quality 404s", async () => {
    const store = new FakeStore();
    const fetchImpl = vi.fn(async () => jsonResponse(404, {}));
    const outcome = await runWith(store, fetchImpl as never);
    expect(outcome).toEqual({ kind: "stored", verdict: "unavailable" });
    const checks = store.tables["roof_referee_checks"] ?? [];
    expect(checks[0]?.["explanation"]).toContain("no building data");
    expect(store.tables["roof_referee_usage"]?.[0]).toMatchObject({ calls: 3 });
  });

  it("pays a geocode call only when the drawing carries no geo-reference", async () => {
    const store = new FakeStore();
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      urls.push(url);
      if (url.includes("geocode")) {
        return jsonResponse(200, {
          status: "OK",
          results: [{ geometry: { location: { lat: 25.7617, lng: -80.1918 } } }],
        });
      }
      return jsonResponse(200, insightsBody(396));
    });
    const outcome = await runWith(store, fetchImpl as never, flatDrawing(false));
    expect(outcome).toEqual({ kind: "stored", verdict: "backs" });
    expect(urls.some((u) => u.includes("geocode"))).toBe(true);
    expect(store.tables["roof_referee_usage"]?.[0]).toMatchObject({ calls: 2 });
  });

  it("judges a sectioned drawing on its main house and stores the main-house split", async () => {
    // Two flat 400 sq ft planes: the house and a patio cover the
    // payload split off as a detachable section. Google's all-in
    // read (800 sq ft) agrees with the COMBINED total, so the
    // verdict backs on the combined scope — and the stored
    // drawing_* fields are the MAIN-HOUSE split (400), the scope
    // the verdict's LiDAR side judged.
    const store = new FakeStore();
    const plane = (id: string, x0: number) => ({
      id,
      name: id,
      points: [
        { x: x0, y: 10, z: 0 },
        { x: x0 + 20, y: 10, z: 0 },
        { x: x0 + 20, y: 10, z: 20 },
        { x: x0, y: 10, z: 20 },
      ],
      edges: ["eave", "rake", "eave", "rake"] as const,
    });
    const drawing = drawingSchema.parse({
      roof_type: "Shingle Roof",
      waste: 10,
      condition: "good",
      notes: "",
      verified: false,
      penetrations: [],
      planes: [plane("lidar-facet-1", 0), plane("lidar-facet-3", 30)],
      detachable_sections: [
        {
          section_id: "detachable-1",
          label: "Patio cover — detachable structure",
          area_sqft: 400,
          squares: 4,
          facet_ids: ["facet-3"],
        },
      ],
      service_combined_area_sqft: 800,
      geo_reference: {
        addressLatitude: 25.7617,
        addressLongitude: -80.1918,
        originLatitude: 25.7617,
        originLongitude: -80.1918,
      },
    });
    const fetchImpl = vi.fn(async () => jsonResponse(200, insightsBody(800)));
    const outcome = await runWith(store, fetchImpl as never, drawing);
    expect(outcome).toEqual({ kind: "stored", verdict: "backs" });
    const checks = store.tables["roof_referee_checks"] ?? [];
    expect(checks[0]).toMatchObject({
      verdict: "backs",
      delta_pct: 0,
      drawing_total_sqft: 400,
      vote_drawing_area_sqft: 800,
      vote_source_area_sqft: 800,
    });
    expect(checks[0]?.["explanation"]).toContain("patio cover (400 sq ft)");
  });

  it("stores stale imagery as a stale verdict instead of voting on it", async () => {
    const store = new FakeStore();
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, insightsBody(396, { year: 2017, month: 1, day: 25 })),
    );
    const outcome = await runWith(store, fetchImpl as never);
    expect(outcome).toEqual({ kind: "stored", verdict: "stale" });
    const checks = store.tables["roof_referee_checks"] ?? [];
    expect(checks[0]).toMatchObject({ verdict: "stale", delta_pct: null });
    expect(checks[0]?.["explanation"]).toContain("2017");
  });

  it("survives an API failure as an unavailable verdict, never a throw", async () => {
    const store = new FakeStore();
    const fetchImpl = vi.fn(async () => jsonResponse(500, { error: { status: "INTERNAL" } }));
    const outcome = await runWith(store, fetchImpl as never);
    expect(outcome).toEqual({ kind: "stored", verdict: "unavailable" });
  });
});
