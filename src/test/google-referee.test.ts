import { describe, expect, it } from "vitest";
import {
  assessGoogleReferee,
  drawingScopeSplit,
  drawingScopeSplits,
  googleScopeSplit,
  refereeCardNote,
  refereeCheckIsFresh,
  refereeExtraVotes,
  scopeFromParts,
  type GoogleRefereeCheckRow,
  type RoofScopeSplit,
} from "@/lib/google-referee";
import { drawingSchema, type RoofDrawing, type RoofPlane } from "@/lib/roof-geometry";

// The verdict fixtures are the benchmark's own houses
// (google-solar-benchmark-20261206.md): the referee wired into the
// CRM must reproduce the calls the benchmark made by hand.

const NOW = new Date("2026-12-06T17:00:00Z");
const FRESH_IMAGERY = "2023-05-03";

function scope(overrides: Partial<RoofScopeSplit>): RoofScopeSplit {
  return {
    totalSqft: 2000,
    pitchedSqft: 1900,
    lowSlopeSqft: 100,
    dominantPitchX12: 4,
    ...overrides,
  };
}

describe("scope splits", () => {
  it("splits parts at the 2/12 pitched line and takes the dominant pitch from the largest part", () => {
    const split = scopeFromParts([
      { pitchX12: 1.9, areaSqft: 300 },
      { pitchX12: 2, areaSqft: 500 },
      { pitchX12: 6, areaSqft: 700 },
    ]);
    expect(split.totalSqft).toBe(1500);
    expect(split.pitchedSqft).toBe(1200);
    expect(split.lowSlopeSqft).toBe(300);
    expect(split.dominantPitchX12).toBe(6);
  });

  it("splits Google segments with the same line it applies to the drawing", () => {
    const split = googleScopeSplit([
      { pitchX12: 0.53, areaSqft: 385.5 },
      { pitchX12: 6.11, areaSqft: 2657.1 },
    ]);
    expect(split.pitchedSqft).toBe(2657.1);
    expect(split.lowSlopeSqft).toBe(385.5);
  });

  it("splits a real drawing's planes into pitched and low-slope scope", () => {
    const flat: RoofPlane = {
      id: "flat",
      name: "flat",
      points: [
        { x: 0, y: 10, z: 0 },
        { x: 20, y: 10, z: 0 },
        { x: 20, y: 10, z: 20 },
        { x: 0, y: 10, z: 20 },
      ],
      edges: ["eave", "rake", "eave", "rake"],
    };
    const sloped: RoofPlane = {
      id: "sloped",
      name: "sloped",
      points: [
        { x: 30, y: 10, z: 0 },
        { x: 50, y: 10, z: 0 },
        { x: 50, y: 15, z: 20 },
        { x: 30, y: 15, z: 20 },
      ],
      edges: ["eave", "rake", "eave", "rake"],
    };
    const drawing: RoofDrawing = drawingSchema.parse({
      roof_type: "Shingle Roof",
      waste: 10,
      condition: "good",
      notes: "",
      verified: false,
      penetrations: [],
      planes: [flat, sloped],
    });
    const split = drawingScopeSplit(drawing);
    // Flat plane: 400 sq ft at 0/12. Sloped plane: 20 ft wide,
    // rising 5 over a 20 ft run = 3/12, surface ~412.3 sq ft.
    expect(split.lowSlopeSqft).toBeCloseTo(400, 0);
    expect(split.pitchedSqft).toBeCloseTo(412.3, 0);
    expect(split.totalSqft).toBeCloseTo(812.3, 0);
    expect(split.dominantPitchX12).toBeCloseTo(3, 1);
  });
});

describe("assessGoogleReferee — the benchmark houses", () => {
  it("backs Francisco: pitched totals within ~3% and the pitch agrees", () => {
    const result = assessGoogleReferee({
      drawingScope: scope({
        totalSqft: 2303.4,
        pitchedSqft: 2164.9,
        lowSlopeSqft: 138.5,
        dominantPitchX12: 4.35,
      }),
      googleScope: scope({
        totalSqft: 2272.4,
        pitchedSqft: 2113.7,
        lowSlopeSqft: 158.7,
        dominantPitchX12: 4.51,
      }),
      imageryDate: FRESH_IMAGERY,
      now: NOW,
    });
    expect(result.verdict).toBe("backs");
    expect(result.vote?.source).toBe("Google referee");
    expect(result.vote?.deltaPct).toBe(2.4);
    expect(result.vote?.sourceAreaSqft).toBe(2113.7);
    expect(result.vote?.drawingAreaSqft).toBe(2164.9);
  });

  it("flags 18100 on scope: Google counts the patio cover the drawing counts differently", () => {
    const result = assessGoogleReferee({
      drawingScope: scope({
        totalSqft: 2784.3,
        pitchedSqft: 2524.3,
        lowSlopeSqft: 260,
        dominantPitchX12: 6.1,
      }),
      googleScope: scope({
        totalSqft: 3042.6,
        pitchedSqft: 2657.1,
        lowSlopeSqft: 385.5,
        dominantPitchX12: 6.11,
      }),
      serviceHeadlineSqft: 2616.7,
      imageryDate: FRESH_IMAGERY,
      now: NOW,
    });
    expect(result.verdict).toBe("flag");
    expect(result.explanation).toContain("more low-slope roof");
    expect(result.explanation).toContain("patio cover");
    // The vote is the total-scope disagreement — the number the
    // human has to resolve — not the pitched delta.
    expect(result.vote?.deltaPct).toBe(-8.5);
    expect(result.vote?.sourceAreaSqft).toBe(3042.6);
    expect(result.vote?.note).toContain("patio cover");
  });

  it("flags Maria's drawing: Google's pitched total says the drawing is the inflated side", () => {
    const result = assessGoogleReferee({
      drawingScope: scope({
        totalSqft: 1972.4,
        pitchedSqft: 1917.2,
        lowSlopeSqft: 55.2,
        dominantPitchX12: 2.5,
      }),
      googleScope: scope({
        totalSqft: 1758.6,
        pitchedSqft: 1703.4,
        lowSlopeSqft: 55.2,
        dominantPitchX12: 2.7,
      }),
      imageryDate: "2021-02-01",
      now: NOW,
    });
    expect(result.verdict).toBe("flag");
    expect(result.explanation).toContain("pitched-roof total");
    expect(result.vote?.deltaPct).toBe(12.6);
  });

  it("abstains on Miramar: 2017 imagery cannot referee a 2026 measurement", () => {
    const result = assessGoogleReferee({
      drawingScope: scope({
        totalSqft: 5684.5,
        pitchedSqft: 5400,
        lowSlopeSqft: 284.5,
        dominantPitchX12: 5.43,
      }),
      googleScope: scope({
        totalSqft: 4742.4,
        pitchedSqft: 4500,
        lowSlopeSqft: 242.4,
        dominantPitchX12: 5.55,
      }),
      imageryDate: "2017-01-25",
      now: NOW,
    });
    expect(result.verdict).toBe("stale");
    expect(result.vote).toBeNull();
    expect(result.explanation).toContain("2017");
  });

  it("abstains when Google reports no imagery date at all", () => {
    const result = assessGoogleReferee({
      drawingScope: scope({}),
      googleScope: scope({}),
      imageryDate: null,
      now: NOW,
    });
    expect(result.verdict).toBe("unavailable");
    expect(result.vote).toBeNull();
  });

  it("flags a pitch dispute even when the areas agree", () => {
    const result = assessGoogleReferee({
      drawingScope: scope({ dominantPitchX12: 4 }),
      googleScope: scope({
        totalSqft: 2010,
        pitchedSqft: 1905,
        lowSlopeSqft: 105,
        dominantPitchX12: 6.5,
      }),
      imageryDate: FRESH_IMAGERY,
      now: NOW,
    });
    expect(result.verdict).toBe("flag");
    expect(result.explanation).toContain("main pitch");
    expect(result.explanation).toContain("6.5/12");
  });

  it("compares a wholly flat roof on its whole total", () => {
    const result = assessGoogleReferee({
      drawingScope: scope({
        totalSqft: 1500,
        pitchedSqft: 0,
        lowSlopeSqft: 1500,
        dominantPitchX12: 0.5,
      }),
      googleScope: scope({
        totalSqft: 1470,
        pitchedSqft: 0,
        lowSlopeSqft: 1470,
        dominantPitchX12: 0.6,
      }),
      imageryDate: FRESH_IMAGERY,
      now: NOW,
    });
    expect(result.verdict).toBe("backs");
    expect(result.vote?.deltaPct).toBe(2);
    expect(result.vote?.sourceAreaSqft).toBe(1470);
  });

  it("does not flag segmentation noise: a 20 sq ft flat split difference is not a scope story", () => {
    const result = assessGoogleReferee({
      drawingScope: scope({ lowSlopeSqft: 180 }),
      googleScope: scope({
        totalSqft: 1980,
        pitchedSqft: 1780,
        lowSlopeSqft: 200,
        dominantPitchX12: 4.1,
      }),
      imageryDate: FRESH_IMAGERY,
      now: NOW,
    });
    // Pitched delta here is (1900-1780)/1780 = 6.7% — a pitched
    // flag, but the explanation must lead with the pitched totals,
    // not invent a low-slope scope story over 20 sq ft.
    expect(result.verdict).toBe("flag");
    expect(result.explanation).toContain("pitched-roof total");
    expect(result.explanation).not.toContain("patio cover");
  });
});

describe("drawingScopeSplits — the detachable-section line", () => {
  const flat: RoofPlane = {
    id: "lidar-facet-3",
    name: "flat",
    points: [
      { x: 0, y: 10, z: 0 },
      { x: 20, y: 10, z: 0 },
      { x: 20, y: 10, z: 20 },
      { x: 0, y: 10, z: 20 },
    ],
    edges: ["eave", "rake", "eave", "rake"],
  };
  const sloped: RoofPlane = {
    id: "lidar-facet-1",
    name: "sloped",
    points: [
      { x: 30, y: 10, z: 0 },
      { x: 50, y: 10, z: 0 },
      { x: 50, y: 15, z: 20 },
      { x: 30, y: 15, z: 20 },
    ],
    edges: ["eave", "rake", "eave", "rake"],
  };
  const base = {
    roof_type: "Shingle Roof" as const,
    waste: 10,
    condition: "good",
    notes: "",
    verified: false,
    penetrations: [],
    planes: [flat, sloped],
  };

  it("subtracts the section's planes from the main-house scope and keeps them in combined", () => {
    const drawing: RoofDrawing = drawingSchema.parse({
      ...base,
      detachable_sections: [
        {
          section_id: "detachable-1",
          label: "Patio cover — detachable structure",
          area_sqft: 400,
          squares: 4,
          facet_ids: ["facet-3"],
        },
      ],
      service_combined_area_sqft: 812.3,
    });
    const splits = drawingScopeSplits(drawing);
    expect(splits.sections).toEqual([
      { label: "Patio cover — detachable structure", areaSqft: 400 },
    ]);
    expect(splits.combined.totalSqft).toBeCloseTo(812.3, 0);
    expect(splits.main.totalSqft).toBeCloseTo(412.3, 0);
    expect(splits.main.lowSlopeSqft).toBeCloseTo(0, 0);
    expect(splits.main.pitchedSqft).toBeCloseTo(412.3, 0);
  });

  it("treats a drawing with no sections field as single-scope (legacy reports)", () => {
    const drawing: RoofDrawing = drawingSchema.parse({ ...base });
    const splits = drawingScopeSplits(drawing);
    expect(splits.sections).toEqual([]);
    expect(splits.main).toEqual(splits.combined);
  });

  it("falls back to the payload subtotals when the facet ids match no plane", () => {
    const drawing: RoofDrawing = drawingSchema.parse({
      ...base,
      detachable_sections: [
        {
          section_id: "detachable-1",
          label: "Patio cover — detachable structure",
          area_sqft: 400,
          squares: 4,
          facet_ids: ["facet-99"],
        },
      ],
    });
    const splits = drawingScopeSplits(drawing);
    expect(splits.main.totalSqft).toBeCloseTo(412.3, 0);
    expect(splits.main.lowSlopeSqft).toBeCloseTo(0, 0);
  });
});

// The 2602 worked check, on the stored numbers: the Dec-7 service
// payload (main 2,026.6 + patio cover 260.7 = 2,287.3 combined)
// against the benchmark's Google read (2,269.3 total; pitched
// 1,881.2 / low-slope 388.2 at the 2/12 line; dominant 4.15/12;
// imagery 2023-05-05).
const GOOGLE_2602 = {
  totalSqft: 2269.4,
  pitchedSqft: 1881.2,
  lowSlopeSqft: 388.2,
  dominantPitchX12: 4.15,
};
const SECTION_2602 = [{ label: "Patio cover — detachable structure", areaSqft: 260.7 }];

describe("assessGoogleReferee — detachable sections (2602)", () => {
  it("OLD scope: the all-in drawing flags on low-slope scope despite a +0.8% total", () => {
    const result = assessGoogleReferee({
      drawingScope: scope({
        totalSqft: 2287.3,
        pitchedSqft: 2026.6,
        lowSlopeSqft: 260.7,
        dominantPitchX12: 3.87,
      }),
      googleScope: scope(GOOGLE_2602),
      imageryDate: "2023-05-05",
      now: NOW,
    });
    expect(result.verdict).toBe("flag");
    expect(result.explanation).toContain("more low-slope roof");
    expect(result.vote?.deltaPct).toBe(0.8);
  });

  it("NEW scope: Google agreeing with the combined total backs it, naming the section", () => {
    const result = assessGoogleReferee({
      drawingScope: scope({
        totalSqft: 2026.6,
        pitchedSqft: 2026.6,
        lowSlopeSqft: 0,
        dominantPitchX12: 3.87,
      }),
      combinedScope: scope({
        totalSqft: 2287.3,
        pitchedSqft: 2026.6,
        lowSlopeSqft: 260.7,
        dominantPitchX12: 3.87,
      }),
      detachableSections: SECTION_2602,
      googleScope: scope(GOOGLE_2602),
      imageryDate: "2023-05-05",
      now: NOW,
    });
    expect(result.verdict).toBe("backs");
    expect(result.explanation).toContain("patio cover (261 sq ft)");
    expect(result.explanation).toContain("prices it separately as a detachable structure");
    expect(result.explanation).not.toContain("Worth a human look");
    expect(result.combinedTotalDeltaPct).toBe(0.8);
    expect(result.totalDeltaPct).toBe(-10.7);
    // The vote is the combined-scope agreement, with the
    // explanation attached so the badge can reconcile its
    // drawing area (2,287.3) against the main-house headline.
    expect(result.vote?.deltaPct).toBe(0.8);
    expect(result.vote?.sourceAreaSqft).toBe(2269.4);
    expect(result.vote?.drawingAreaSqft).toBe(2287.3);
    expect(result.vote?.note).toBe(result.explanation);
  });

  it("backs on the main house directly when Google's excess low-slope is just the section", () => {
    const result = assessGoogleReferee({
      drawingScope: scope({
        totalSqft: 2056.6,
        pitchedSqft: 2026.6,
        lowSlopeSqft: 30,
        dominantPitchX12: 3.87,
      }),
      combinedScope: scope({
        totalSqft: 2317.3,
        pitchedSqft: 2026.6,
        lowSlopeSqft: 290.7,
        dominantPitchX12: 3.87,
      }),
      detachableSections: SECTION_2602,
      googleScope: scope({
        totalSqft: 2290,
        pitchedSqft: 2000,
        lowSlopeSqft: 290,
        dominantPitchX12: 3.9,
      }),
      imageryDate: "2023-05-05",
      now: NOW,
    });
    expect(result.verdict).toBe("backs");
    expect(result.vote?.deltaPct).toBe(1.3);
    expect(result.explanation).toContain("patio cover (261 sq ft)");
    expect(result.explanation).toContain("prices separately");
  });

  it("flags with the section context when Google agrees with neither scope", () => {
    const result = assessGoogleReferee({
      drawingScope: scope({
        totalSqft: 2026.6,
        pitchedSqft: 2026.6,
        lowSlopeSqft: 0,
        dominantPitchX12: 3.87,
      }),
      combinedScope: scope({
        totalSqft: 2287.3,
        pitchedSqft: 2026.6,
        lowSlopeSqft: 260.7,
        dominantPitchX12: 3.87,
      }),
      detachableSections: SECTION_2602,
      googleScope: scope({
        totalSqft: 2600,
        pitchedSqft: 2400,
        lowSlopeSqft: 200,
        dominantPitchX12: 4.0,
      }),
      imageryDate: "2023-05-05",
      now: NOW,
    });
    expect(result.verdict).toBe("flag");
    expect(result.explanation).toContain("pitched-roof total");
    expect(result.explanation).toContain("Scope note:");
    expect(result.explanation).toContain("patio cover (261 sq ft)");
    expect(result.explanation).toContain("main-house total 2,027 sq ft");
    expect(result.combinedTotalDeltaPct).toBe(-12);
  });

  it("adds the scope-review context to a flag when the service raised it", () => {
    const result = assessGoogleReferee({
      drawingScope: scope({
        totalSqft: 2026.6,
        pitchedSqft: 2026.6,
        lowSlopeSqft: 0,
        dominantPitchX12: 3.87,
      }),
      combinedScope: scope({
        totalSqft: 2287.3,
        pitchedSqft: 2026.6,
        lowSlopeSqft: 260.7,
        dominantPitchX12: 3.87,
      }),
      detachableSections: SECTION_2602,
      scopeReview: true,
      googleScope: scope({
        totalSqft: 2600,
        pitchedSqft: 2400,
        lowSlopeSqft: 200,
        dominantPitchX12: 4.0,
      }),
      imageryDate: "2023-05-05",
      now: NOW,
    });
    expect(result.verdict).toBe("flag");
    expect(result.explanation).toContain("flagged this roof for a scope review");
  });

  it("still flags when Google's low-slope excess runs well past the sections", () => {
    const result = assessGoogleReferee({
      drawingScope: scope({
        totalSqft: 2026.6,
        pitchedSqft: 2026.6,
        lowSlopeSqft: 0,
        dominantPitchX12: 3.87,
      }),
      combinedScope: scope({
        totalSqft: 2287.3,
        pitchedSqft: 2026.6,
        lowSlopeSqft: 260.7,
        dominantPitchX12: 3.87,
      }),
      detachableSections: SECTION_2602,
      googleScope: scope({
        totalSqft: 2900,
        pitchedSqft: 2100,
        lowSlopeSqft: 800,
        dominantPitchX12: 3.9,
      }),
      imageryDate: "2023-05-05",
      now: NOW,
    });
    expect(result.verdict).toBe("flag");
    expect(result.explanation).toContain("does not explain the difference");
    expect(result.explanation).toContain("539 sq ft more low-slope");
    expect(result.vote?.deltaPct).toBe(-30.1);
  });

  it("West Park's stored Dec-7 run has no sections to name — the flag stands as before", () => {
    // The stored drawing predates the sections payload (and the
    // run's own variant drew no low-slope section at all), so the
    // referee must NOT invent a detachable section: the honest
    // low-slope scope flag is the verdict, unchanged.
    const result = assessGoogleReferee({
      drawingScope: scope({
        totalSqft: 1514.1,
        pitchedSqft: 1514.1,
        lowSlopeSqft: 0,
        dominantPitchX12: 2.4,
      }),
      googleScope: scope({
        totalSqft: 1341.4,
        pitchedSqft: 1178,
        lowSlopeSqft: 163.4,
        dominantPitchX12: 2.63,
      }),
      imageryDate: "2023-03-18",
      now: NOW,
    });
    expect(result.verdict).toBe("flag");
    expect(result.explanation).toContain("163 sq ft more low-slope roof");
    expect(result.explanation).not.toContain("detachable");
    expect(result.vote?.deltaPct).toBe(12.9);
    expect(result.combinedTotalDeltaPct).toBeNull();
  });
});

function verdictRow(overrides: Partial<GoogleRefereeCheckRow> = {}): GoogleRefereeCheckRow {
  return {
    id: "99999999-9999-4999-8999-999999999999",
    company_id: "b54b9973-66bc-4cc9-aa33-5020d6f8a7e1",
    property_id: null,
    order_id: null,
    drawing_id: "22222222-2222-4222-8222-222222222222",
    verdict: "backs",
    delta_pct: 2.4,
    pitched_delta_pct: 2.4,
    total_delta_pct: 1.4,
    google_pitched_sqft: 2113.7,
    google_low_slope_sqft: 158.7,
    google_total_sqft: 2272.4,
    drawing_pitched_sqft: 2164.9,
    drawing_low_slope_sqft: 138.5,
    drawing_total_sqft: 2303.4,
    google_dominant_pitch_x12: 4.51,
    drawing_dominant_pitch_x12: 4.35,
    vote_source_area_sqft: 2113.7,
    vote_drawing_area_sqft: 2164.9,
    imagery_date: "2023-05-03",
    imagery_quality: "HIGH",
    explanation: "Google backs this one.",
    fetched_at: "2026-12-06T16:00:00.000Z",
    ...overrides,
  };
}

describe("stored verdicts feeding the badge", () => {
  it("a fresh backing verdict contributes exactly one vote", () => {
    const votes = refereeExtraVotes(verdictRow(), NOW);
    expect(votes).toHaveLength(1);
    expect(votes[0]).toMatchObject({
      source: "Google referee",
      deltaPct: 2.4,
      sourceAreaSqft: 2113.7,
      drawingAreaSqft: 2164.9,
    });
    expect(votes[0]?.note).toBeUndefined();
  });

  it("a combined-scope backing verdict (2602) keeps its explanation as the note", () => {
    // The vote's drawing area is the COMBINED total (2,287.3) —
    // larger than the stored main-house total (2,026.6) — so the
    // badge needs the explanation to reconcile the two numbers.
    const votes = refereeExtraVotes(
      verdictRow({
        verdict: "backs",
        delta_pct: 0.8,
        total_delta_pct: -10.7,
        drawing_total_sqft: 2026.6,
        vote_source_area_sqft: 2269.4,
        vote_drawing_area_sqft: 2287.3,
        explanation: "Google counts the patio cover (261 sq ft) as roof…",
      }),
      NOW,
    );
    expect(votes).toHaveLength(1);
    expect(votes[0]?.note).toBe("Google counts the patio cover (261 sq ft) as roof…");
  });

  it("a fresh flag verdict contributes its vote with the explanation as the note", () => {
    const votes = refereeExtraVotes(
      verdictRow({ verdict: "flag", delta_pct: -8.5, explanation: "Scope story." }),
      NOW,
    );
    expect(votes).toHaveLength(1);
    expect(votes[0]?.note).toBe("Scope story.");
  });

  it("stale and unavailable verdicts abstain — no vote either way", () => {
    expect(refereeExtraVotes(verdictRow({ verdict: "stale", delta_pct: null }), NOW)).toEqual([]);
    expect(refereeExtraVotes(verdictRow({ verdict: "unavailable", delta_pct: null }), NOW)).toEqual(
      [],
    );
    expect(refereeExtraVotes(null, NOW)).toEqual([]);
  });

  it("a verdict older than Google's 30-day window is not used, however it voted", () => {
    const old = verdictRow({ fetched_at: "2026-10-01T16:00:00.000Z" });
    expect(refereeCheckIsFresh(old, NOW)).toBe(false);
    expect(refereeExtraVotes(old, NOW)).toEqual([]);
    expect(refereeCardNote(old, NOW)).toBeNull();
  });

  it("the card note speaks for flags and stale reads, and stays quiet for backing ones", () => {
    expect(refereeCardNote(verdictRow({ verdict: "flag" }), NOW)).toBe("Google backs this one.");
    expect(refereeCardNote(verdictRow({ verdict: "stale", delta_pct: null }), NOW)).toBe(
      "Google backs this one.",
    );
    expect(refereeCardNote(verdictRow({ verdict: "backs" }), NOW)).toBeNull();
    expect(
      refereeCardNote(verdictRow({ verdict: "unavailable", delta_pct: null }), NOW),
    ).toBeNull();
  });
});
