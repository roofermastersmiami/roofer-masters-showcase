import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ReportConfidenceBadge } from "@/components/dashboard/ReportConfidenceBadge";
import {
  assessDrawingConfidence,
  assessReportConfidence,
  reportConfidenceSignals,
  type ReportConfidenceSignals,
} from "@/lib/report-confidence";
import { drawingSchema, type RoofDrawing, type RoofPlane } from "@/lib/roof-geometry";

// ---------------------------------------------------------------------------
// Fixtures. Drawing points are local feet with y up: a flat facet is
// a rectangle in the x/z plan at a constant height y (the same
// fixture shape as report-refresh.test.ts).
// ---------------------------------------------------------------------------

function flatPlane(id: string, x0: number, size = 20, z0 = 0): RoofPlane {
  return {
    id,
    name: id,
    points: [
      { x: x0, y: 10, z: z0 },
      { x: x0 + size, y: 10, z: z0 },
      { x: x0 + size, y: 10, z: z0 + size },
      { x: x0, y: 10, z: z0 + size },
    ],
    edges: ["eave", "rake", "eave", "rake"],
  };
}

function makeDrawing(overrides: Partial<RoofDrawing> = {}): RoofDrawing {
  return drawingSchema.parse({
    roof_type: "Shingle Roof",
    waste: 10,
    condition: "good",
    notes: "",
    verified: false,
    penetrations: [],
    planes: [flatPlane("p1", 0)],
    ...overrides,
  });
}

function serviceCheck(deltaPct: number, serviceArea = 2000) {
  return {
    service_area_sqft: serviceArea,
    converted_area_sqft: Math.round(serviceArea * (1 + deltaPct / 100) * 10) / 10,
    delta_pct: deltaPct,
    within_tolerance: Math.abs(deltaPct) <= 1,
  };
}

function signals(overrides: Partial<ReportConfidenceSignals> = {}): ReportConfidenceSignals {
  return {
    votes: [{ source: "Detection service", deltaPct: -0.9 }],
    drawingReady: true,
    refreshState: "current",
    hasPipelineStamp: true,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
});

describe("assessReportConfidence", () => {
  it("rates a clean house high — the drawing and the service agree inside 1%", () => {
    // Francisco's situation: a post-5j drawing whose totals landed
    // about -0.9% from the independent total.
    const result = assessReportConfidence(signals());
    expect(result.level).toBe("high");
    expect(result.label).toBe("High confidence");
    expect(result.worstDeltaPct).toBe(0.9);
  });

  it("never contradicts the service total check: past its 1% tolerance is not high", () => {
    const result = assessReportConfidence(
      signals({ votes: [{ source: "Detection service", deltaPct: 2.5 }] }),
    );
    expect(result.level).toBe("check");
    expect(result.label).toBe("Check before ordering");
    expect(result.worstDeltaPct).toBe(2.5);
  });

  it("holds the check level at exactly Fredy's 4% validation bar", () => {
    const result = assessReportConfidence(
      signals({ votes: [{ source: "Detection service", deltaPct: -4 }] }),
    );
    expect(result.level).toBe("check");
  });

  it("flags the 18100 situation as needs review — +6.4% is past the 4% bar", () => {
    const result = assessReportConfidence(
      signals({ votes: [{ source: "Detection service", deltaPct: 6.4 }] }),
    );
    expect(result.level).toBe("review");
    expect(result.label).toBe("Needs review");
    expect(result.worstDeltaPct).toBe(6.4);
  });

  it("rates a deficient drawing needs review even when its totals agree — the Miramar situation", () => {
    const result = assessReportConfidence(signals({ drawingReady: false }));
    expect(result.level).toBe("review");
    expect(result.detail).toContain("could not draw the whole roof");
  });

  it("rates an awaiting_pipeline report needs review", () => {
    const result = assessReportConfidence(signals({ refreshState: "awaiting_pipeline" }));
    expect(result.level).toBe("review");
  });

  it("gives a legacy report with no stamp and no check a check verdict, not a pass", () => {
    const result = assessReportConfidence(
      signals({ votes: [], drawingReady: null, refreshState: null, hasPipelineStamp: false }),
    );
    expect(result.level).toBe("check");
    expect(result.worstDeltaPct).toBeNull();
    expect(result.detail).toContain("before automatic cross-checks existed");
  });

  it("caps a failed-refresh report at check even when its numbers agree", () => {
    const result = assessReportConfidence(signals({ refreshState: "failed" }));
    expect(result.level).toBe("check");
  });

  it("does not downgrade a kept owner-edited report whose numbers agree", () => {
    const result = assessReportConfidence(signals({ refreshState: "kept_owner_edited" }));
    expect(result.level).toBe("high");
  });

  it("lets a referee vote slot in: the worst vote governs", () => {
    // The Google referee arrives as an extra vote (wired in
    // src/lib/google-referee.ts) and must be able to pull a
    // clean-looking report down without any change to the badge
    // rules.
    const result = assessReportConfidence(
      signals({ extraVotes: [{ source: "Google referee", deltaPct: -5.2 }] }),
    );
    expect(result.level).toBe("review");
    expect(result.worstDeltaPct).toBe(5.2);
    expect(result.detail).toContain("Google referee");
  });

  it("prints the referee's own explanation when its flag governs — the 18100 scope story", () => {
    const note =
      "Google counts about 126 sq ft more low-slope roof than the drawing (386 against 260 sq ft) — a patio cover or flat section the two measurements count differently. Worth a human look before ordering from this measurement.";
    const result = assessReportConfidence(
      signals({
        votes: [{ source: "Detection service", deltaPct: 6.4 }],
        extraVotes: [
          {
            source: "Google referee",
            deltaPct: -8.5,
            sourceAreaSqft: 3042.6,
            drawingAreaSqft: 2784.3,
            note,
          },
        ],
      }),
    );
    expect(result.level).toBe("review");
    expect(result.worstDeltaPct).toBe(8.5);
    expect(result.detail).toContain("patio cover");
    expect(result.detail).toContain("Google referee total 3042.6 sq ft vs drawing 2784.3 sq ft");
  });

  it("surfaces the referee's section explanation when a combined-scope backing vote governs", () => {
    // 2602 under the main-house scope rule: Google agreed with
    // the full roof (main house + patio cover) at +0.8%, and its
    // vote carries the section explanation as its note. At a
    // governing delta past the 1% service tolerance the badge
    // detail must show WHY the vote's drawing area is the
    // combined total, not the headline.
    const note =
      "Google counts the patio cover (261 sq ft) as roof; this report prices it separately as a detachable structure.";
    const result = assessReportConfidence(
      signals({
        extraVotes: [
          {
            source: "Google referee",
            deltaPct: 2.5,
            sourceAreaSqft: 2269.4,
            drawingAreaSqft: 2287.3,
            note,
          },
        ],
      }),
    );
    expect(result.level).toBe("check");
    expect(result.detail).toContain("patio cover (261 sq ft)");
    expect(result.detail).toContain("Google referee total 2269.4 sq ft vs drawing 2287.3 sq ft");
  });

  it("a backing referee vote inside the service tolerance keeps a clean report high", () => {
    const result = assessReportConfidence(
      signals({ extraVotes: [{ source: "Google referee", deltaPct: 0.7 }] }),
    );
    expect(result.level).toBe("high");
    expect(result.worstDeltaPct).toBe(0.9);
  });
});

describe("assessDrawingConfidence (from stored drawings)", () => {
  it("reads the service check and stamp off a post-5j drawing", () => {
    const drawing = makeDrawing({
      pipeline: { version: 3, origin: "auto_measurement", drawing_ready: true },
      service_area_check: serviceCheck(-0.9),
    });
    const extracted = reportConfidenceSignals(drawing, "current");
    expect(extracted.votes).toHaveLength(1);
    expect(extracted.votes[0]?.source).toBe("Detection service");
    expect(assessDrawingConfidence(drawing, "current").level).toBe("high");
  });

  it("flags a drawing carrying the 18100 check (+6.40%) as needs review", () => {
    const drawing = makeDrawing({
      pipeline: { version: 3, origin: "auto_measurement", drawing_ready: true },
      service_area_check: serviceCheck(6.4, 2616.7),
    });
    expect(assessDrawingConfidence(drawing, "current").level).toBe("review");
  });

  it("flags a drawing_ready=false drawing as needs review", () => {
    const drawing = makeDrawing({
      pipeline: { version: 2, origin: "auto_measurement", drawing_ready: false },
      service_area_check: serviceCheck(0.4),
    });
    expect(assessDrawingConfidence(drawing, "awaiting_pipeline").level).toBe("review");
  });

  it("treats a legacy unstamped drawing with no service check as unverified", () => {
    const drawing = makeDrawing();
    const extracted = reportConfidenceSignals(drawing);
    expect(extracted.hasPipelineStamp).toBe(false);
    expect(extracted.drawingReady).toBeNull();
    expect(assessDrawingConfidence(drawing).level).toBe("check");
  });

  it("passes caller-supplied referee votes through to the verdict", () => {
    const drawing = makeDrawing({
      pipeline: { version: 3, origin: "auto_measurement", drawing_ready: true },
      service_area_check: serviceCheck(-0.9),
    });
    const result = assessDrawingConfidence(drawing, "current", [
      { source: "Google referee", deltaPct: -8.5 },
    ]);
    expect(result.level).toBe("review");
    expect(result.worstDeltaPct).toBe(8.5);
  });
});

describe("ReportConfidenceBadge", () => {
  it("renders the plain-language label for a clean report", () => {
    const drawing = makeDrawing({
      pipeline: { version: 3, origin: "auto_measurement", drawing_ready: true },
      service_area_check: serviceCheck(-0.9),
    });
    render(<ReportConfidenceBadge drawing={drawing} refreshState="current" />);
    expect(screen.getByText("High confidence")).toBeTruthy();
  });

  it("renders Needs review for a deficient drawing, with the explanation available", () => {
    const drawing = makeDrawing({
      pipeline: { version: 2, origin: "auto_measurement", drawing_ready: false },
      service_area_check: serviceCheck(0.4),
    });
    render(<ReportConfidenceBadge drawing={drawing} refreshState="awaiting_pipeline" />);
    expect(screen.getByText("Needs review")).toBeTruthy();
    expect(screen.getByLabelText(/Report confidence: Needs review/)).toBeTruthy();
  });

  it("shows the detail line when asked", () => {
    const drawing = makeDrawing({
      pipeline: { version: 3, origin: "auto_measurement", drawing_ready: true },
      service_area_check: serviceCheck(6.4, 2616.7),
    });
    render(<ReportConfidenceBadge drawing={drawing} refreshState="current" showDetail />);
    expect(screen.getByText(/more than the 4% limit/)).toBeTruthy();
  });

  it("renders the referee flag through the badge when given its vote", () => {
    const drawing = makeDrawing({
      pipeline: { version: 3, origin: "auto_measurement", drawing_ready: true },
      service_area_check: serviceCheck(-0.9),
    });
    render(
      <ReportConfidenceBadge
        drawing={drawing}
        refreshState="current"
        extraVotes={[{ source: "Google referee", deltaPct: -8.5 }]}
        showDetail
      />,
    );
    expect(screen.getByText("Needs review")).toBeTruthy();
    expect(screen.getByText(/Google referee total is 8.5% from the drawing/)).toBeTruthy();
  });
});
