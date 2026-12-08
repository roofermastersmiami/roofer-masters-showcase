import type { DrawingQuality, RoofDrawing } from "./roof-geometry";
import type { RefreshState } from "./report-refresh";

/**
 * Report confidence badge (CRM improvement #3, approved by Fredy
 * 2026-12-06): a plain-language verdict on how much a measurement
 * report can be trusted, computed at render time from fields
 * already stored on the drawing and its order. Nothing here writes
 * anything — the badge never changes a measurement, a total, a
 * drawing or a stored report.
 *
 * The verdict has TWO independent halves, and the worse one wins:
 *
 * 1. TOTALS AGREEMENT — AREA-AGREEMENT VOTES: each independent
 *    total for the same roof contributes one vote (its signed
 *    percent difference from the drawing's measured area), and the
 *    worst vote governs. The first vote is the detection service's
 *    headline total, recorded on every service drawing by the
 *    converter as `service_area_check` (the comparison the report's
 *    SERVICE TOTAL CHECK section prints). The Google referee is
 *    the second vote: it arrives through `extraVotes` from the
 *    stored verdict in roof_referee_checks (see
 *    src/lib/google-referee.ts) with no change to the thresholds
 *    or the callers.
 *
 * 2. DRAWING QUALITY (added 2026-12-07, Fredy's review of Miramar
 *    3062): a report whose totals agree can still carry a drawing
 *    the owner can see is flawed — seams off the line where their
 *    planes meet, a section whose plane does not describe the
 *    points inside it, an outline wobbling around the real edge.
 *    A badge that says "High confidence" over such a drawing is
 *    worse than no badge, so HIGH now also requires the drawing
 *    itself to pass the quality gates on the evidence the service
 *    measured on the shipped rings (the payload's
 *    `drawing_quality` block, stored on the drawing by the
 *    converter). The referee's vote stays what it always was — one
 *    totals vote among several; it can never lift a flawed drawing
 *    to HIGH on its own. A drawing with no quality block (it
 *    predates the checks, or was hand-made) has no positive
 *    evidence its lines are right, so it caps at "check".
 *
 * Thresholds, anchored to the standards already in force:
 * - SERVICE_CHECK_TOLERANCE_PCT (1%) mirrors the converter's own
 *   `within_tolerance` tolerance. A report the SERVICE TOTAL CHECK
 *   flags (beyond 1%) can therefore never read "High confidence" —
 *   the badge never contradicts the existing check.
 * - VALIDATION_BAR_PCT (4%) is Fredy's ±4% validation bar: agreement
 *   worse than that is not a rounding difference, it is a
 *   measurement that needs a human look before anyone orders from it.
 * - The drawing gates are the Phase 5i audit gates (Fredy's ~0.3 m
 *   seam gate; a facet plane missing its own polygon's points by
 *   more than 0.3 m at the median does not explain them), with the
 *   HIGH bar set tighter where clean drawings sit far inside it
 *   (facet residuals on good facets measure 0.01–0.03 m).
 */

export type ReportConfidenceLevel = "high" | "check" | "review";

/** One independent total compared against the drawing's area. */
export type AreaAgreementVote = {
  /** Who produced the independent total ("Detection service" today). */
  source: string;
  /** Signed percent difference: drawing area vs this source's area. */
  deltaPct: number;
  /** The source's total, when known — shown in the badge detail. */
  sourceAreaSqft?: number;
  /** The drawing's measured area at the time of the check. */
  drawingAreaSqft?: number;
  /**
   * A plain-language explanation from the vote's own source, used
   * in the badge detail when this vote governs the verdict. The
   * Google referee's scope flags set it ("Google counts about 386
   * sq ft more low-slope roof than the drawing — a patio cover or
   * flat section…"): the numbers alone cannot say WHY the two
   * measurements differ, and the why is the actionable part.
   */
  note?: string;
};

export type ReportConfidenceSignals = {
  votes: AreaAgreementVote[];
  /**
   * The producing payload's drawing_ready flag (pipeline stamp);
   * false marks a deficient fit — the fitted planes did not cover
   * the whole roof. Null when unknown (legacy or hand-made drawing).
   */
  drawingReady: boolean | null;
  /** The order's refresh bookkeeping state, when the caller has it. */
  refreshState: RefreshState | null;
  /** Whether the drawing carries a pipeline stamp at all. */
  hasPipelineStamp: boolean;
  /**
   * Additional independent votes beyond the stored service check —
   * the slot the Google referee fills (src/lib/google-referee.ts
   * builds them from the stored verdict). Callers without a
   * verdict simply omit it.
   */
  extraVotes?: AreaAgreementVote[];
  /**
   * The service's drawing-quality evidence for this drawing, or
   * null when the drawing carries none (predates the checks, or
   * hand-made). HIGH is impossible without it — see the module
   * note.
   */
  drawingQuality?: DrawingQuality | null;
};

export type ReportConfidence = {
  level: ReportConfidenceLevel;
  /** The badge's plain-language headline. */
  label: string;
  /** One plain sentence (plus the numbers) explaining the verdict. */
  detail: string;
  /** The worst absolute agreement across votes, or null when there are none. */
  worstDeltaPct: number | null;
  /**
   * The drawing-quality problems behind the verdict, in plain
   * language (empty when the drawing passed or was not the reason
   * for the verdict). The badge detail carries the same sentences.
   */
  reasons: string[];
};

/** The SERVICE TOTAL CHECK's own tolerance — see the module note. */
export const SERVICE_CHECK_TOLERANCE_PCT = 1;
/** Fredy's ±4% validation bar — see the module note. */
export const VALIDATION_BAR_PCT = 4;

/** Fredy's seam gate: a seam chain's mean distance from the line
 * where its two planes meet must sit inside this for HIGH. */
export const DRAWING_SEAM_GATE_M = 0.3;
/** A seam may touch this far off its line at a single point and
 * still read HIGH; past it the chain visibly leaves the line. */
export const DRAWING_SEAM_MAX_GATE_M = 0.6;
/** A seam whose MEAN deviation passes this is a misplaced line,
 * not a wobble — review severity. */
export const DRAWING_SEAM_REVIEW_MEAN_M = 0.6;
/** A seam whose worst point passes this is review severity. */
export const DRAWING_SEAM_REVIEW_MAX_M = 1.5;
/** HIGH bar for a facet's plane against the points inside its own
 * drawn polygon (median residual). Good facets measure 0.01–0.03 m;
 * the service flags a facet unexplained past 0.30 m. */
export const DRAWING_FACET_RESIDUAL_GATE_M = 0.1;
/** A seam chain may wander this far from its own straight chord
 * and still read HIGH (clean chains measure 0.000 m). */
export const DRAWING_WIGGLE_GATE_M = 0.3;
/** Wander past this is a staircase, not a line — review severity. */
export const DRAWING_WIGGLE_REVIEW_M = 1.0;
/** The outline's typical (median) offset from the point-supported
 * roof edge must sit inside this for HIGH. */
export const DRAWING_OUTLINE_MEDIAN_GATE_M = 0.3;
/** …and its bad stretches (p90 of |offset|) inside this. */
export const DRAWING_OUTLINE_P90_GATE_M = 0.75;
/** A typical outline offset past this is review severity. */
export const DRAWING_OUTLINE_REVIEW_MEDIAN_M = 0.6;
/** Share of shared-seam length whose two sides may carry different
 * labels and still read HIGH. */
export const DRAWING_LABEL_DISAGREEMENT_GATE = 0.05;
/** Label disagreement past this share is review severity. */
export const DRAWING_LABEL_DISAGREEMENT_REVIEW = 0.2;
/** Share of shared-seam length labelled "other" (unclassified)
 * past which the labels cannot be trusted for HIGH. */
export const DRAWING_LABEL_OTHER_GATE = 0.2;

export const REPORT_CONFIDENCE_LABELS: Record<ReportConfidenceLevel, string> = {
  high: "High confidence",
  check: "Check before ordering",
  review: "Needs review",
};

const round1 = (value: number) => Math.round(value * 10) / 10;
const feet = (metres: number) => `${round1(metres * 3.28084)} ft`;

function voteDetail(vote: AreaAgreementVote): string {
  const apart = `${round1(Math.abs(vote.deltaPct))}%`;
  if (vote.sourceAreaSqft != null && vote.drawingAreaSqft != null) {
    return `${vote.source} total ${vote.sourceAreaSqft.toFixed(1)} sq ft vs drawing ${vote.drawingAreaSqft.toFixed(1)} sq ft — ${apart} apart`;
  }
  return `${vote.source} total is ${apart} from the drawing`;
}

export type DrawingQualityAssessment = {
  /** "unknown" when the drawing carries no quality block at all. */
  level: ReportConfidenceLevel | "unknown";
  reasons: string[];
};

/**
 * Gate one drawing's quality evidence. Pure: the same evidence
 * always gives the same assessment. Each failing gate contributes
 * one plain-language reason, worst first, so the badge can say WHY
 * — a roofer should be able to act on the sentence without knowing
 * what a residual is.
 */
export function assessDrawingQuality(
  quality: DrawingQuality | null | undefined,
): DrawingQualityAssessment {
  if (!quality) {
    return {
      level: "unknown",
      reasons: [
        "This drawing has not been quality-checked — it was saved before the drawing checks existed, so nothing verifies its lines.",
      ],
    };
  }
  const review: string[] = [];
  const check: string[] = [];

  if (quality.facets_drawn < quality.facets_fitted) {
    review.push(
      `Part of the roof is missing from the drawing — the measurement found ${quality.facets_fitted} sections but only ${quality.facets_drawn} were drawn.`,
    );
  }
  if (quality.facets_malformed > 0) {
    review.push("Part of the drawing is malformed — a section's outline could not be read.");
  }
  if (quality.facets_unexplained > 0 && quality.facet_residual_worst_m != null) {
    const where =
      quality.facet_residual_worst_facet != null
        ? `Section ${quality.facet_residual_worst_facet}'s`
        : "One section's";
    review.push(
      `${where} drawn shape does not match the roof surface under it — the measured points sit about ${feet(quality.facet_residual_worst_m)} off its plane.`,
    );
  } else if (
    quality.facet_residual_worst_m != null &&
    quality.facet_residual_worst_m > DRAWING_FACET_RESIDUAL_GATE_M
  ) {
    check.push(
      `One section's drawn shape sits about ${feet(quality.facet_residual_worst_m)} off the roof surface its plane predicts.`,
    );
  } else if (quality.facet_residual_worst_m == null && quality.facets_drawn > 0) {
    check.push("The drawing's sections could not be checked against the measured roof surface.");
  }

  if (quality.seam_mean_worst_m != null) {
    const pair =
      quality.seam_worst_pair != null
        ? ` between sections ${quality.seam_worst_pair[0]} and ${quality.seam_worst_pair[1]}`
        : "";
    const seamClass = quality.seam_worst_class
      ? `The ${quality.seam_worst_class} seam`
      : "One seam";
    if (
      quality.seam_mean_worst_m > DRAWING_SEAM_REVIEW_MEAN_M ||
      (quality.seam_max_worst_m != null && quality.seam_max_worst_m > DRAWING_SEAM_REVIEW_MAX_M)
    ) {
      review.push(
        `${seamClass}${pair} sits about ${feet(quality.seam_mean_worst_m)} off the line where those two roof planes actually meet.`,
      );
    } else if (quality.seam_mean_worst_m > DRAWING_SEAM_GATE_M) {
      check.push(
        `${seamClass}${pair} sits about ${feet(quality.seam_mean_worst_m)} off the line where those two roof planes actually meet.`,
      );
    } else if (
      quality.seam_max_worst_m != null &&
      quality.seam_max_worst_m > DRAWING_SEAM_MAX_GATE_M
    ) {
      check.push(
        `One seam wanders as much as ${feet(quality.seam_max_worst_m)} off the line where its two roof planes meet.`,
      );
    }
  } else if (
    quality.facets_drawn > 1 &&
    quality.seam_chains + quality.seam_step_chains + quality.seam_unscored_chains === 0
  ) {
    // A multi-section drawing whose boundary graph produced no
    // interior chains at all: the seams were not checked by any
    // ruler (pitch-change and step borders are checked by the
    // facet-residual gate instead, and count as covered).
    check.push(
      "The drawing's seams could not be checked against the lines where the roof planes meet.",
    );
  }

  if (quality.wiggle_max_m != null) {
    if (quality.wiggle_max_m > DRAWING_WIGGLE_REVIEW_M) {
      review.push(
        `Some seam lines wander instead of running straight — the worst wanders about ${feet(quality.wiggle_max_m)} off a straight line.`,
      );
    } else if (quality.wiggle_max_m > DRAWING_WIGGLE_GATE_M) {
      check.push(
        `Some seam lines wander instead of running straight — the worst wanders about ${feet(quality.wiggle_max_m)} off a straight line.`,
      );
    }
  }

  if (quality.outline_offset_median_m != null && quality.outline_samples > 0) {
    const medianAbs = Math.abs(quality.outline_offset_median_m);
    if (medianAbs > DRAWING_OUTLINE_REVIEW_MEDIAN_M) {
      review.push(
        `The outline sits off the roof's real edge — typically about ${feet(medianAbs)}${
          quality.outline_offset_p90_abs_m != null
            ? `, and up to about ${feet(quality.outline_offset_p90_abs_m)} in places`
            : ""
        }.`,
      );
    } else if (
      medianAbs > DRAWING_OUTLINE_MEDIAN_GATE_M ||
      (quality.outline_offset_p90_abs_m != null &&
        quality.outline_offset_p90_abs_m > DRAWING_OUTLINE_P90_GATE_M)
    ) {
      check.push(
        `The outline sits off the roof's real edge — typically about ${feet(medianAbs)}${
          quality.outline_offset_p90_abs_m != null
            ? `, and up to about ${feet(quality.outline_offset_p90_abs_m)} in places`
            : ""
        }.`,
      );
    }
  } else {
    check.push("The outline's alignment with the roof's edge could not be checked.");
  }

  if (quality.label_disagreement_share != null) {
    if (quality.label_disagreement_share > DRAWING_LABEL_DISAGREEMENT_REVIEW) {
      review.push(
        "Many seams are labelled differently on their two sides, so the edge totals may not match the drawing.",
      );
    } else if (quality.label_disagreement_share > DRAWING_LABEL_DISAGREEMENT_GATE) {
      check.push(
        "Some seams are labelled differently on their two sides, so the edge totals may not match the drawing.",
      );
    }
  }
  if (quality.label_other_share != null && quality.label_other_share > DRAWING_LABEL_OTHER_GATE) {
    check.push("A large share of the seams could not be classified as ridge, hip, valley or eave.");
  }

  if (review.length > 0) return { level: "review", reasons: [...review, ...check] };
  if (check.length > 0) return { level: "check", reasons: check };
  return { level: "high", reasons: [] };
}

const LEVEL_RANK: Record<ReportConfidenceLevel, number> = { high: 0, check: 1, review: 2 };
const worse = (a: ReportConfidenceLevel, b: ReportConfidenceLevel): ReportConfidenceLevel =>
  LEVEL_RANK[a] >= LEVEL_RANK[b] ? a : b;

/**
 * The verdict for one report, from its agreement signals and its
 * drawing-quality evidence. Pure: the same signals always give the
 * same badge, on the report card, in the measurement workspace,
 * and in tests.
 */
export function assessReportConfidence(signals: ReportConfidenceSignals): ReportConfidence {
  const votes = [...signals.votes, ...(signals.extraVotes ?? [])];
  const worstVote = votes.reduce<AreaAgreementVote | null>(
    (worst, vote) =>
      worst === null || Math.abs(vote.deltaPct) > Math.abs(worst.deltaPct) ? vote : worst,
    null,
  );
  const worstDeltaPct = worstVote ? round1(Math.abs(worstVote.deltaPct)) : null;
  const drawing = assessDrawingQuality(signals.drawingQuality ?? null);

  // A drawing the service itself marked deficient — the fitted
  // planes did not cover the whole roof — is never presented as
  // trustworthy, whatever its totals happen to say: the numbers are
  // known to be incomplete. The order-level mirror of the same fact
  // is an awaiting_pipeline refresh state.
  if (signals.drawingReady === false) {
    return {
      level: "review",
      label: REPORT_CONFIDENCE_LABELS.review,
      detail:
        "The measurement could not draw the whole roof, so these numbers are incomplete. The report updates itself when a fuller measurement is possible.",
      worstDeltaPct,
      reasons: drawing.reasons,
    };
  }
  if (signals.refreshState === "awaiting_pipeline") {
    return {
      level: "review",
      label: REPORT_CONFIDENCE_LABELS.review,
      detail:
        "A fuller measurement is still pending for this roof, so treat these numbers as unfinished for now.",
      worstDeltaPct,
      reasons: drawing.reasons,
    };
  }

  // The totals half of the verdict, exactly as it has always been
  // computed — the drawing half can only pull it down, never up.
  let totalsLevel: ReportConfidenceLevel;
  let totalsDetail: string;
  if (!worstVote || worstDeltaPct === null) {
    // No independent total was ever recorded against this drawing
    // (legacy reports from before the service check existed, and
    // hand-drawn or hand-edited drawings). Nothing says the numbers
    // are wrong — but nothing independent backs them either, so they
    // do not earn the top badge.
    totalsLevel = "check";
    totalsDetail = signals.hasPipelineStamp
      ? "No second measurement was recorded to compare this drawing against, so it has not been cross-checked."
      : "This report was saved before automatic cross-checks existed, so no second measurement backs its numbers.";
  } else if (worstDeltaPct > VALIDATION_BAR_PCT) {
    totalsLevel = "review";
    totalsDetail = worstVote.note
      ? `${voteDetail(worstVote)} — more than the ${VALIDATION_BAR_PCT}% limit. ${worstVote.note}`
      : `${voteDetail(worstVote)} — more than the ${VALIDATION_BAR_PCT}% limit. Look at this measurement before ordering from it.`;
  } else if (worstDeltaPct > SERVICE_CHECK_TOLERANCE_PCT) {
    totalsLevel = "check";
    totalsDetail = worstVote.note
      ? `${voteDetail(worstVote)} — close, but past the ${SERVICE_CHECK_TOLERANCE_PCT}% match the service total check expects. ${worstVote.note}`
      : `${voteDetail(worstVote)} — close, but past the ${SERVICE_CHECK_TOLERANCE_PCT}% match the service total check expects. Worth a look before ordering.`;
  } else if (signals.refreshState === "failed") {
    // The numbers agree inside the service check's own tolerance,
    // but a report whose automatic re-check failed still caps here:
    // its stored numbers could not be re-verified lately.
    totalsLevel = "check";
    totalsDetail = `${voteDetail(worstVote)}, but the automatic re-check of this report did not finish, so the numbers have not been re-verified lately.`;
  } else {
    totalsLevel = "high";
    totalsDetail = `${voteDetail(worstVote)} — the independent totals agree, so this measurement is ready to use.`;
  }

  // Combine the halves: the worse verdict governs. An unchecked
  // drawing caps the badge at "check" — HIGH requires positive
  // evidence about the drawing itself, not just agreeing totals.
  if (drawing.level === "high") {
    return {
      level: totalsLevel,
      label: REPORT_CONFIDENCE_LABELS[totalsLevel],
      detail: totalsDetail,
      worstDeltaPct,
      reasons: [],
    };
  }
  if (drawing.level === "unknown") {
    const level = totalsLevel === "high" ? "check" : totalsLevel;
    return {
      level,
      label: REPORT_CONFIDENCE_LABELS[level],
      detail:
        totalsLevel === "high"
          ? `${voteDetail(worstVote!)} — the totals agree, but ${drawing.reasons[0]!.charAt(0).toLowerCase()}${drawing.reasons[0]!.slice(1)}`
          : `${totalsDetail} ${drawing.reasons[0]}`,
      worstDeltaPct,
      reasons: drawing.reasons,
    };
  }
  const level = worse(totalsLevel, drawing.level);
  const drawingGoverns = LEVEL_RANK[drawing.level] >= LEVEL_RANK[totalsLevel];
  const detail = drawingGoverns
    ? totalsLevel === "high"
      ? `${drawing.reasons.join(" ")} The totals themselves agree (${voteDetail(worstVote!).toLowerCase()}) — it is the drawing that needs a look.`
      : `${drawing.reasons.join(" ")} ${totalsDetail}`
    : totalsDetail;
  return {
    level,
    label: REPORT_CONFIDENCE_LABELS[level],
    detail,
    worstDeltaPct,
    reasons: drawing.reasons,
  };
}

/**
 * Extract the badge's signals from a stored drawing (and, when the
 * caller has it, its order's refresh state). Reads only fields the
 * schema already carries: `service_area_check`, the pipeline stamp's
 * `drawing_ready`, the drawing's `drawing_quality` block, and the
 * order's refresh_state.
 */
export function reportConfidenceSignals(
  drawing: RoofDrawing,
  refreshState: RefreshState | null = null,
  extraVotes: AreaAgreementVote[] = [],
): ReportConfidenceSignals {
  const check = drawing.service_area_check;
  return {
    votes: check
      ? [
          {
            source: "Detection service",
            deltaPct: check.delta_pct,
            sourceAreaSqft: check.service_area_sqft,
            drawingAreaSqft: check.converted_area_sqft,
          },
        ]
      : [],
    drawingReady: drawing.pipeline?.drawing_ready ?? null,
    refreshState,
    hasPipelineStamp: drawing.pipeline != null,
    extraVotes,
    drawingQuality: drawing.drawing_quality ?? null,
  };
}

/** Convenience: the badge verdict straight from a drawing. */
export function assessDrawingConfidence(
  drawing: RoofDrawing,
  refreshState: RefreshState | null = null,
  extraVotes: AreaAgreementVote[] = [],
): ReportConfidence {
  return assessReportConfidence(reportConfidenceSignals(drawing, refreshState, extraVotes));
}
