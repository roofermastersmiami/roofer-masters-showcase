import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Pre-load the job schema module: requestAnalysis dynamically imports it
// on every poll, and a first dynamic import never resolves while the
// fake timers are running — the module must already be in the cache.
import "@/lib/roof-detection";
import { friendlyMeasurementError, requestAnalysis } from "@/lib/roof-analysis";

const BASE = "https://roof-detection.example.com";
const SIGNAL = new AbortController().signal;
const noopProgress = () => {};

function runningJob(overrides: Record<string, unknown> = {}) {
  return {
    job_id: "job-1",
    status: "running",
    stage: "fitting_planes",
    detail: "Fitting roof planes to the LiDAR points",
    download_fraction: null,
    elapsed_seconds: 10,
    ...overrides,
  };
}

function okJson(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

// Minimal valid RoofDetectionResponse for completed-job envelopes
// (the job schema validates the result with the response schema).
const COMPLETE_RESULT = {
  status: "footprint_only",
  verification: "unverified_public_data",
  matched_address: "123 Main Street, Miami, FL",
  location: { lat: 25.7, lon: -80.3 },
  footprint: {
    source: "Test footprints",
    area_sqft: 1200,
    polygon_geojson: {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
          [0, 0],
        ],
      ],
    },
  },
  roof: {
    facet_count: 0,
    area_sqft: null,
    total_squares: null,
    dominant_pitch_rise_per_12: null,
    facets: [],
    edge_lengths_lf: null,
  },
  fallback: {
    available: true,
    mode: "manual_pitch_and_facet_review",
    footprint_area_sqft: 1200,
    message: "No LiDAR coverage for this address.",
  },
  disclaimer: "Preliminary public-data result.",
};

describe("friendlyMeasurementError", () => {
  it("rewrites the pre-fix raw TNM 500 error to plain language without the URL", () => {
    const raw =
      "USGS TNM product search failed: Server error '500 Internal Server Error' " +
      "for url 'https://tnmaccess.nationalmap.gov/api/v1/products?datasets=Lidar+Point+Cloud+%28LPC%29&bbox=-80.418,25.599'";
    const friendly = friendlyMeasurementError(raw);
    expect(friendly).toContain("government elevation service (USGS National Map)");
    expect(friendly).toContain("temporarily down");
    expect(friendly).toContain("Retry");
    expect(friendly).not.toContain("tnmaccess");
    expect(friendly).not.toContain("http");
  });

  it("leaves the service's own plain-language error unchanged (idempotent)", () => {
    const plain =
      "The USGS National Map elevation service is temporarily down " +
      "(it kept returning HTTP 500 after 4 attempts). No measurement was made — please retry in a few minutes.";
    expect(friendlyMeasurementError(plain)).toBe(
      "The government elevation service (USGS National Map) is temporarily down. " +
        "No measurement was made — please use Retry in a few minutes.",
    );
  });

  it("leaves a USGS coverage message unchanged — no tiles is not an outage", () => {
    const coverage = "No USGS Lidar Point Cloud tiles are published for this footprint.";
    expect(friendlyMeasurementError(coverage)).toBe(coverage);
  });

  it("leaves unrelated errors unchanged", () => {
    const other = "The measurement service could not accept the measurement job.";
    expect(friendlyMeasurementError(other)).toBe(other);
  });

  it("maps a 503 with a USGS mention even without a status code in the text", () => {
    expect(friendlyMeasurementError("USGS TNM product search failed", 503)).toContain(
      "temporarily down",
    );
  });
});

describe("requestAnalysis stall and resubmit behaviour", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("ends a job stuck on one stage for over 10 minutes with a plain error and no resubmit", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (url) => {
      if (String(url).endsWith("/v1/roof/analyze/jobs")) {
        return okJson({ job_id: "job-1" }, 202);
      }
      return okJson(runningJob());
    });

    const promise = requestAnalysis(
      BASE,
      { street_address: "123 Main Street, Miami, FL" },
      SIGNAL,
      noopProgress,
    );
    await vi.advanceTimersByTimeAsync(11 * 60 * 1000);
    const outcome = await promise;

    expect(outcome.kind).toBe("error");
    if (outcome.kind === "error") {
      expect(outcome.message).toContain("stalled");
      expect(outcome.message).toContain("Retry");
    }
    // One submit only: a stalled job is never resubmitted into the same wait.
    const submits = fetchMock.mock.calls.filter(([url]) =>
      String(url).endsWith("/v1/roof/analyze/jobs"),
    );
    expect(submits).toHaveLength(1);
  });

  it("still resubmits automatically when a job is lost (404), then returns its result", async () => {
    const fetchMock = vi.mocked(fetch);
    let submits = 0;
    fetchMock.mockImplementation(async (url) => {
      const target = String(url);
      if (target.endsWith("/v1/roof/analyze/jobs")) {
        submits += 1;
        return okJson({ job_id: `job-${submits}` }, 202);
      }
      if (submits === 1) {
        return { ok: false, status: 404, json: async () => ({}) } as Response;
      }
      return okJson({
        ...runningJob({ job_id: "job-2" }),
        status: "complete",
        result: COMPLETE_RESULT,
      });
    });

    const outcome = await requestAnalysis(
      BASE,
      { street_address: "123 Main Street, Miami, FL" },
      SIGNAL,
      noopProgress,
    );
    expect(outcome.kind).toBe("result");
    expect(submits).toBe(2);
  });

  it("ends terminally when the total budget runs out even while the job keeps advancing", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.mocked(fetch);
    let polls = 0;
    fetchMock.mockImplementation(async (url) => {
      if (String(url).endsWith("/v1/roof/analyze/jobs")) {
        return okJson({ job_id: "job-1" }, 202);
      }
      polls += 1;
      // The job keeps "advancing" (new detail each poll) so the stall
      // clock never fires; only the total budget can end this.
      return okJson(runningJob({ detail: `Working — step ${polls}`, download_fraction: 0.5 }));
    });

    const promise = requestAnalysis(
      BASE,
      { street_address: "123 Main Street, Miami, FL" },
      SIGNAL,
      noopProgress,
    );
    await vi.advanceTimersByTimeAsync(61 * 60 * 1000);
    const outcome = await promise;

    expect(outcome.kind).toBe("error");
    if (outcome.kind === "error") {
      expect(outcome.message).toContain("took too long");
      expect(outcome.message).toContain("Retry");
    }
    // Two submits: the per-attempt 45-minute deadline fires once (the
    // job was still "advancing", so it resubmits), then the 60-minute
    // total budget ends the second attempt terminally.
    const submits = fetchMock.mock.calls.filter(([url]) =>
      String(url).endsWith("/v1/roof/analyze/jobs"),
    );
    expect(submits).toHaveLength(2);
  });

  it("maps a failed job's raw USGS error to plain language", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (url) => {
      if (String(url).endsWith("/v1/roof/analyze/jobs")) {
        return okJson({ job_id: "job-1" }, 202);
      }
      return okJson({
        ...runningJob(),
        status: "failed",
        stage: "failed",
        detail: null,
        error:
          "USGS TNM product search failed: Server error '500 Internal Server Error' " +
          "for url 'https://tnmaccess.nationalmap.gov/api/v1/products?bbox=1'",
        error_status: 503,
      });
    });

    const outcome = await requestAnalysis(
      BASE,
      { street_address: "123 Main Street, Miami, FL" },
      SIGNAL,
      noopProgress,
    );
    expect(outcome.kind).toBe("error");
    if (outcome.kind === "error") {
      expect(outcome.message).toContain("temporarily down");
      expect(outcome.message).not.toContain("tnmaccess");
    }
  });
});
