import type { RoofDrawing } from "./roof-geometry";
import type { RefreshState } from "./report-refresh";

/**
 * Report confidence badge (CRM improvement #3, approved by Fredy
 * 2026-12-06): a plain-language verdict on how well the independent
 * numbers behind a measurement report agree, computed at render time
 * from fields already stored on the drawing and its order. Nothing
 * here writes anything — the badge never changes a measurement, a
 * total, a drawing or a stored report.
 *
 * The verdict is built from AREA-AGREEMENT VOTES: each independent
 * total for the same roof contributes one vote (its signed percent
 * difference from the drawing's measured area), and the worst vote
 * governs. The first vote is the detection service's headline
 * total, recorded on every service drawing by the converter as
 * `service_area_check` (the comparison the report's SERVICE TOTAL
 * CHECK section prints). The Google referee is the second vote: it
 * arrives through `extraVotes` from the stored verdict in
 * roof_referee_checks (see src/lib/google-referee.ts) with no
 * change to the thresholds or the callers.
 *
 * Thresholds, anchored to the standards already in force:
 * - SERVICE_CHECK_TOLERANCE_PCT (1%) mirrors the converter's own
 *   `within_tolerance` tolerance. A report the SERVICE TOTAL CHECK
 *   flags (beyond 1%) can therefore never read "High confidence" —
 *   the badge never contradicts the existing check.
 * - VALIDATION_BAR_PCT (4%) is Fredy's ±4% validation bar: agreement
 *   worse than that is not a rounding difference, it is a
 *   measurement that needs a human look before anyone orders from it.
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
};

export type ReportConfidence = {
  level: ReportConfidenceLevel;
  /** The badge's plain-language headline. */
  label: string;
  /** One plain sentence (plus the numbers) explaining the verdict. */
  detail: string;
  /** The worst absolute agreement across votes, or null when there are none. */
  worstDeltaPct: number | null;
};

/** The SERVICE TOTAL CHECK's own tolerance — see the module note. */
export const SERVICE_CHECK_TOLERANCE_PCT = 1;
/** Fredy's ±4% validation bar — see the module note. */
export const VALIDATION_BAR_PCT = 4;

export const REPORT_CONFIDENCE_LABELS: Record<ReportConfidenceLevel, string> = {
  high: "High confidence",
  check: "Check before ordering",
  review: "Needs review",
};

const round1 = (value: number) => Math.round(value * 10) / 10;

function voteDetail(vote: AreaAgreementVote): string {
  const apart = `${round1(Math.abs(vote.deltaPct))}%`;
  if (vote.sourceAreaSqft != null && vote.drawingAreaSqft != null) {
    return `${vote.source} total ${vote.sourceAreaSqft.toFixed(1)} sq ft vs drawing ${vote.drawingAreaSqft.toFixed(1)} sq ft — ${apart} apart`;
  }
  return `${vote.source} total is ${apart} from the drawing`;
}

/**
 * The verdict for one report, from its agreement signals. Pure: the
 * same signals always give the same badge, on the report card, in
 * the measurement workspace, and in tests.
 */
export function assessReportConfidence(signals: ReportConfidenceSignals): ReportConfidence {
  const votes = [...signals.votes, ...(signals.extraVotes ?? [])];
  const worstVote = votes.reduce<AreaAgreementVote | null>(
    (worst, vote) =>
      worst === null || Math.abs(vote.deltaPct) > Math.abs(worst.deltaPct) ? vote : worst,
    null,
  );
  const worstDeltaPct = worstVote ? round1(Math.abs(worstVote.deltaPct)) : null;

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
    };
  }
  if (signals.refreshState === "awaiting_pipeline") {
    return {
      level: "review",
      label: REPORT_CONFIDENCE_LABELS.review,
      detail:
        "A fuller measurement is still pending for this roof, so treat these numbers as unfinished for now.",
      worstDeltaPct,
    };
  }

  // No independent total was ever recorded against this drawing
  // (legacy reports from before the service check existed, and
  // hand-drawn or hand-edited drawings). Nothing says the numbers
  // are wrong — but nothing independent backs them either, so they
  // do not earn the top badge.
  if (!worstVote || worstDeltaPct === null) {
    return {
      level: "check",
      label: REPORT_CONFIDENCE_LABELS.check,
      detail: signals.hasPipelineStamp
        ? "No second measurement was recorded to compare this drawing against, so it has not been cross-checked."
        : "This report was saved before automatic cross-checks existed, so no second measurement backs its numbers.",
      worstDeltaPct: null,
    };
  }

  if (worstDeltaPct > VALIDATION_BAR_PCT) {
    return {
      level: "review",
      label: REPORT_CONFIDENCE_LABELS.review,
      detail: worstVote.note
        ? `${voteDetail(worstVote)} — more than the ${VALIDATION_BAR_PCT}% limit. ${worstVote.note}`
        : `${voteDetail(worstVote)} — more than the ${VALIDATION_BAR_PCT}% limit. Look at this measurement before ordering from it.`,
      worstDeltaPct,
    };
  }

  if (worstDeltaPct > SERVICE_CHECK_TOLERANCE_PCT) {
    return {
      level: "check",
      label: REPORT_CONFIDENCE_LABELS.check,
      detail: worstVote.note
        ? `${voteDetail(worstVote)} — close, but past the ${SERVICE_CHECK_TOLERANCE_PCT}% match the service total check expects. ${worstVote.note}`
        : `${voteDetail(worstVote)} — close, but past the ${SERVICE_CHECK_TOLERANCE_PCT}% match the service total check expects. Worth a look before ordering.`,
      worstDeltaPct,
    };
  }

  // The numbers agree inside the service check's own tolerance. A
  // report whose automatic re-check failed still caps here at
  // "check": its stored numbers agree, but they could not be
  // re-verified against the current pipeline.
  if (signals.refreshState === "failed") {
    return {
      level: "check",
      label: REPORT_CONFIDENCE_LABELS.check,
      detail: `${voteDetail(worstVote)}, but the automatic re-check of this report did not finish, so the numbers have not been re-verified lately.`,
      worstDeltaPct,
    };
  }

  return {
    level: "high",
    label: REPORT_CONFIDENCE_LABELS.high,
    detail: `${voteDetail(worstVote)} — the independent totals agree, so this measurement is ready to use.`,
    worstDeltaPct,
  };
}

/**
 * Extract the badge's signals from a stored drawing (and, when the
 * caller has it, its order's refresh state). Reads only fields the
 * schema already carries: `service_area_check`, the pipeline stamp's
 * `drawing_ready`, and the order's refresh_state.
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
