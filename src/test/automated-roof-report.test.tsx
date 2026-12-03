import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutomatedRoofReport } from "@/components/dashboard/AutomatedRoofReport";

describe("AutomatedRoofReport automatic analysis", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_ROOF_DETECTION_API_URL", "");
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("uses the published Render service's jobs API when no frontend environment override is configured", async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ detail: "Service temporarily unavailable" }),
    } as Response);

    render(
      <AutomatedRoofReport
        address="123 Main Street, Miami, FL"
        roofType="Shingle Roof"
        onApply={vi.fn()}
      />,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("Service temporarily unavailable");
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls[0]?.[0]).toBe(
      "https://roofer-masters-roof-detection-w909.onrender.com/v1/roof/analyze/jobs",
    );
    expect(calls[0]?.[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ street_address: "123 Main Street, Miami, FL" }),
    });
    // The old synchronous endpoint is gone: every attempt goes through
    // the jobs API (initial submit + the resubmit budget), never the
    // legacy /v1/roof/analyze request.
    expect(calls.length).toBe(4);
    expect(calls.every(([url]) => String(url).endsWith("/v1/roof/analyze/jobs"))).toBe(true);
  });

  it("starts analysis automatically when an address and service URL are available", async () => {
    vi.stubEnv("VITE_ROOF_DETECTION_API_URL", "https://roof-detection.example.com/");
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ detail: "Service temporarily unavailable" }),
    } as Response);

    render(
      <AutomatedRoofReport
        address="456 Oak Avenue, Miami, FL"
        roofType="Shingle Roof"
        onApply={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        "https://roof-detection.example.com/v1/roof/analyze/jobs",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ street_address: "456 Oak Avenue, Miami, FL" }),
        }),
      );
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("Service temporarily unavailable");
  });

  it("does not start an address analysis when no property address is selected", () => {
    render(<AutomatedRoofReport address=" " roofType="Shingle Roof" onApply={vi.fn()} />);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("re-runs the analysis when the workspace requests a retry", async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ detail: "Service temporarily unavailable" }),
    } as Response);

    const { rerender } = render(
      <AutomatedRoofReport
        address="123 Main Street, Miami, FL"
        roofType="Metal Roof"
        retrySignal={0}
        onApply={vi.fn()}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Service temporarily unavailable");
    const firstRunCalls = vi.mocked(fetch).mock.calls.length;
    expect(firstRunCalls).toBeGreaterThan(0);

    rerender(
      <AutomatedRoofReport
        address="123 Main Street, Miami, FL"
        roofType="Metal Roof"
        retrySignal={1}
        onApply={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(firstRunCalls);
    });
  });
});

const FOOTPRINT_ONLY_RESULT = {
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

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

// A minimal valid lidar_facets result: a two-facet gable, 40 ft wide,
// 15 ft per slope at 6/12, centred on 25.7, -80.3, with drawing-ready
// rings so the converter applies it as-is. The south slope runs from
// the eave (10 m) up to the ridge (12.286 m); the north slope mirrors
// it. Plan 40 x 15 ft per slope; slope area 600 / cos(26.565°) ≈ 670.8.
const LIDAR_FACETS_RESULT = {
  status: "lidar_facets",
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
    facet_count: 2,
    area_sqft: 1341.6,
    total_squares: 13.42,
    dominant_pitch_rise_per_12: 6,
    facets: [
      {
        id: "facet-1",
        point_count: 100,
        pitch_degrees: 26.565,
        pitch_rise_per_12: 6,
        azimuth_degrees: 180,
        area_sqft: 670.8,
        squares: 6.71,
        boundary_latlon: [
          [25.7, -80.3, 10],
          [25.7, -80.2998785, 10],
          [25.7000414, -80.2998785, 12.286],
          [25.7000414, -80.3, 12.286],
          [25.7, -80.3, 10],
        ],
      },
      {
        id: "facet-2",
        point_count: 100,
        pitch_degrees: 26.565,
        pitch_rise_per_12: 6,
        azimuth_degrees: 0,
        area_sqft: 670.8,
        squares: 6.71,
        boundary_latlon: [
          [25.7000414, -80.3, 12.286],
          [25.7000414, -80.2998785, 12.286],
          [25.7000828, -80.2998785, 10],
          [25.7000828, -80.3, 10],
          [25.7000414, -80.3, 12.286],
        ],
      },
    ],
    edge_lengths_lf: {
      ridge: 40,
      hip: 0,
      valley: 0,
      eave: 80,
      rake: 33.5,
      pitch_change: 0,
    },
    drawing_ready: true,
  },
  fallback: {
    available: true,
    mode: null,
    footprint_area_sqft: 1200,
    message: null,
  },
  disclaimer: "Preliminary public-data result.",
};

function mockLidarJob(fetchMock: ReturnType<typeof vi.fn>, resultBody: unknown) {
  fetchMock.mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith("/v1/roof/analyze/jobs") && init?.method === "POST") {
      return jsonResponse(202, { job_id: "job-1", status: "queued" });
    }
    if (url.endsWith("/v1/roof/analyze/jobs/job-1")) {
      return jsonResponse(200, { job_id: "job-1", status: "complete", result: resultBody });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
}

describe("AutomatedRoofReport background job analysis", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_ROOF_DETECTION_API_URL", "https://roof-detection.example.com");
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("submits a background job and polls it to completion", async () => {
    const calls: string[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/v1/roof/analyze/jobs")) {
        return jsonResponse(202, { job_id: "job-1", status: "queued" });
      }
      if (url.endsWith("/v1/roof/analyze/jobs/job-1")) {
        return jsonResponse(200, {
          job_id: "job-1",
          status: "complete",
          result: FOOTPRINT_ONLY_RESULT,
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    render(
      <AutomatedRoofReport
        address="123 Main Street, Miami, FL"
        roofType="Shingle Roof"
        onApply={vi.fn()}
      />,
    );

    expect(
      await screen.findByText("Footprint found; roof facets were not measurable"),
    ).toBeTruthy();
    expect(calls[0]).toBe("POST https://roof-detection.example.com/v1/roof/analyze/jobs");
  });

  it("resubmits automatically when the service loses the job (restart)", async () => {
    let submits = 0;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/roof/analyze/jobs") && init?.method === "POST") {
        submits += 1;
        return jsonResponse(202, { job_id: `job-${submits}`, status: "queued" });
      }
      if (url.endsWith("/v1/roof/analyze/jobs/job-1")) {
        return jsonResponse(404, {
          detail: { code: "job_not_found", message: "resubmit" },
        });
      }
      if (url.endsWith("/v1/roof/analyze/jobs/job-2")) {
        return jsonResponse(200, {
          job_id: "job-2",
          status: "complete",
          result: FOOTPRINT_ONLY_RESULT,
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    render(
      <AutomatedRoofReport
        address="123 Main Street, Miami, FL"
        roofType="Shingle Roof"
        onApply={vi.fn()}
      />,
    );

    expect(
      await screen.findByText("Footprint found; roof facets were not measurable"),
    ).toBeTruthy();
    expect(submits).toBe(2);
  });

  it("stops after the resubmit budget when the service keeps losing jobs", async () => {
    let submits = 0;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/roof/analyze/jobs") && init?.method === "POST") {
        submits += 1;
        return jsonResponse(202, { job_id: `job-${submits}`, status: "queued" });
      }
      if (url.includes("/v1/roof/analyze/jobs/")) {
        return jsonResponse(404, {
          detail: { code: "job_not_found", message: "resubmit" },
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    render(
      <AutomatedRoofReport
        address="123 Main Street, Miami, FL"
        roofType="Shingle Roof"
        onApply={vi.fn()}
      />,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("kept restarting");
    // Initial submission plus the full resubmit budget, then it stops.
    expect(submits).toBe(4);
  });

  it("warns when the geocoded point falls outside the selected building", async () => {
    const mismatchResult = {
      ...FOOTPRINT_ONLY_RESULT,
      footprint: {
        ...FOOTPRINT_ONLY_RESULT.footprint,
        address_point_inside_footprint: false,
        address_to_footprint_distance_m: 8.4,
      },
    };
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/roof/analyze/jobs") && init?.method === "POST") {
        return jsonResponse(202, { job_id: "job-1", status: "queued" });
      }
      if (url.endsWith("/v1/roof/analyze/jobs/job-1")) {
        return jsonResponse(200, { job_id: "job-1", status: "complete", result: mismatchResult });
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    render(
      <AutomatedRoofReport
        address="123 Main Street, Miami, FL"
        roofType="Shingle Roof"
        onApply={vi.fn()}
      />,
    );

    expect(
      await screen.findByText(/Verify the selected building before using these measurements/),
    ).toBeTruthy();
  });

  it("does not show the geocode warning when the run was confirmed with a pin", async () => {
    const mismatchResult = {
      ...FOOTPRINT_ONLY_RESULT,
      footprint: {
        ...FOOTPRINT_ONLY_RESULT.footprint,
        address_point_inside_footprint: false,
        address_to_footprint_distance_m: 8.4,
      },
    };
    let submittedBody = "";
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/roof/analyze/jobs") && init?.method === "POST") {
        submittedBody = String(init.body ?? "");
        return jsonResponse(202, { job_id: "job-1", status: "queued" });
      }
      if (url.endsWith("/v1/roof/analyze/jobs/job-1")) {
        return jsonResponse(200, { job_id: "job-1", status: "complete", result: mismatchResult });
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    render(
      <AutomatedRoofReport
        address="123 Main Street, Miami, FL"
        pointHint={{ lat: 25.97935, lon: -80.18659 }}
        roofType="Shingle Roof"
        onApply={vi.fn()}
      />,
    );

    expect(
      await screen.findByText("Footprint found; roof facets were not measurable"),
    ).toBeTruthy();
    expect(screen.queryByText(/Verify the selected building/)).toBeNull();
    expect(JSON.parse(submittedBody)).toMatchObject({
      pin_lat: 25.97935,
      pin_lon: -80.18659,
    });
  });

  it("shows live download progress while the job runs", async () => {
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/roof/analyze/jobs") && init?.method === "POST") {
        return jsonResponse(202, { job_id: "job-1", status: "queued" });
      }
      if (url.endsWith("/v1/roof/analyze/jobs/job-1")) {
        return jsonResponse(200, {
          job_id: "job-1",
          status: "running",
          stage: "downloading_tiles",
          detail: "Downloading USGS LiDAR tiles — 42 MB of 178 MB",
          download_fraction: 0.24,
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    render(
      <AutomatedRoofReport
        address="123 Main Street, Miami, FL"
        roofType="Shingle Roof"
        onApply={vi.fn()}
      />,
    );

    expect(await screen.findByText(/Downloading USGS LiDAR tiles — 42 MB of 178 MB/)).toBeTruthy();
    // The big number is the overall measurement progress, not the raw
    // tile fraction: 24% through the download band (14–76%) reads 29%.
    expect(screen.getByRole("status").textContent).toContain("29%");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("29");
  });

  it("shows a low overall percent while the job is queued", async () => {
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/roof/analyze/jobs") && init?.method === "POST") {
        return jsonResponse(202, { job_id: "job-1", status: "queued" });
      }
      if (url.endsWith("/v1/roof/analyze/jobs/job-1")) {
        return jsonResponse(200, {
          job_id: "job-1",
          status: "queued",
          stage: "queued",
          detail: "Waiting for a worker",
          download_fraction: null,
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    render(
      <AutomatedRoofReport
        address="123 Main Street, Miami, FL"
        roofType="Shingle Roof"
        onApply={vi.fn()}
      />,
    );

    expect(await screen.findByText(/Waiting for a worker/)).toBeTruthy();
    const shown = Number(screen.getByRole("progressbar").getAttribute("aria-valuenow"));
    expect(shown).toBeGreaterThanOrEqual(1);
    expect(shown).toBeLessThanOrEqual(3);
    expect(screen.getByRole("status").textContent).toContain("Elapsed");
  });
});

describe("AutomatedRoofReport auto-apply offers each result once", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_ROOF_DETECTION_API_URL", "https://roof-detection.example.com");
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("does not re-offer a declined result when the parent re-renders", async () => {
    // Miramar: the parent's onApply is an inline prop, so every
    // parent render recreates it and the apply effect re-runs. A
    // declined apply (Cancel, or a validation failure on OK) used to
    // re-prompt on the next render — the same replacement dialog
    // popping up again after every answer, with no way out.
    mockLidarJob(vi.mocked(fetch), LIDAR_FACETS_RESULT);
    const onApply = vi.fn(() => false);
    const { rerender } = render(
      <AutomatedRoofReport
        address="123 Main Street, Miami, FL"
        roofType="Metal Roof"
        onApply={onApply}
      />,
    );
    await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));

    // A parent re-render hands the component a fresh onApply
    // identity — the same thing a poll tick or a toast does in the
    // workspace. The declined result must not be offered again.
    const onApplyAgain = vi.fn(() => false);
    rerender(
      <AutomatedRoofReport
        address="123 Main Street, Miami, FL"
        roofType="Metal Roof"
        onApply={onApplyAgain}
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(onApplyAgain).not.toHaveBeenCalled();
  });

  it("offers a fresh measurement again after Retry", async () => {
    // A declined result stays declined, but a new measurement is a
    // new offer: Retry must still be able to apply.
    let submits = 0;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/roof/analyze/jobs") && init?.method === "POST") {
        submits += 1;
        return jsonResponse(202, { job_id: `job-${submits}`, status: "queued" });
      }
      if (url.includes("/v1/roof/analyze/jobs/")) {
        return jsonResponse(200, {
          job_id: `job-${submits}`,
          status: "complete",
          result: LIDAR_FACETS_RESULT,
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    const onApply = vi.fn(() => false);
    render(
      <AutomatedRoofReport
        address="123 Main Street, Miami, FL"
        roofType="Metal Roof"
        onApply={onApply}
      />,
    );
    await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));

    screen.getByRole("button", { name: "Retry" }).click();
    await waitFor(() => expect(onApply).toHaveBeenCalledTimes(2));
    expect(submits).toBe(2);
  });
});
