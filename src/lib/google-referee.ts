import { measureDrawing, type RoofDrawing } from "./roof-geometry";
import type { AreaAgreementVote } from "./report-confidence";

/**
 * The Google referee (CRM measurement cross-check, wired 2026-12-06
 * from the benchmark in
 * ~/workspace/roof-measurement-validation/google-solar-benchmark-20261206.md):
 * Google Building Insights serves as an INDEPENDENT REFEREE on the
 * SERVICE TOTAL CHECK — never a geometry source, never a totals
 * oracle. LiDAR draws the roof; Google cross-checks the totals.
 *
 * The benchmark's verdict, which this module encodes:
 * - Accuracy comparable to LiDAR's against pro reports (mean |error|
 *   4.0% vs 4.8% on 7 houses), with independent errors — a good
 *   second witness, not a replacement.
 * - The comparison is LIKE-FOR-LIKE PITCHED SCOPE: Google's
 *   pitched-segment area against the drawing's pitched-plane area,
 *   plus dominant-pitch agreement. Google's segment breakdown is
 *   the valuable part; its bare total mixes in low-slope scope the
 *   drawing may count differently (the 18100 patio cover).
 * - Agreement within ~3% on the pitched scope (with pitch agreeing)
 *   = Google backs the drawing: a supporting vote into the
 *   confidence badge through `extraVotes` (see report-confidence.ts).
 * - Anything else = a SCOPE FLAG for human review with a
 *   plain-language explanation. The referee NEVER overwrites or
 *   adjusts a stored number — its only outputs are a vote and an
 *   explanation.
 * - Imagery freshness is a gate: a referee reading years-old
 *   imagery (Miramar's was from 2017) cannot arbitrate today's
 *   measurement, so it abstains and says why.
 * - Segment counts are NOT compared (Google's segments are not our
 *   facets; the benchmark showed counts are a weak signal).
 *
 * This module is the pure core: scope splits, the verdict rules and
 * the explanation copy. The network/storage half lives in
 * google-referee.server.ts. Google's terms require its data to be
 * re-downloaded every 30 days, so a stored verdict is only ever
 * USED inside that window (REFEREE_VERDICT_MAX_AGE_DAYS) — it is a
 * verdict cache keyed to one drawing revision, refreshed when the
 * report re-measures, never a warehoused copy of Google's dataset.
 */

/** Pitch (rise per 12) at or above which a segment/plane counts as
 * pitched scope; below it, the area is low-slope scope. The same
 * line is applied to Google's segments and the drawing's planes —
 * that symmetry is what makes the comparison like-for-like. The
 * benchmark's "flat" segments all sit at or below ~1/12; 2/12 is
 * the roofing trade's usual low-slope boundary. */
export const REFEREE_PITCHED_MIN_X12 = 2;

/** The benchmark's backing rule: Google's like-for-like total
 * within ~3% of the drawing backs the drawing. */
export const REFEREE_BACKING_TOLERANCE_PCT = 3;

/** Dominant pitches within this many x12 units agree. Every
 * benchmark house's two dominant pitches landed within ~0.35. */
export const REFEREE_PITCH_AGREEMENT_X12 = 1;

/** Imagery older than this cannot referee a current measurement.
 * The benchmark's trusted reads ran 2021–2023 (up to ~6 years old
 * at the time); the one read it refused to trust was 2017 — nine
 * years old at Miramar. Six years is the line between them. */
export const REFEREE_MAX_IMAGERY_AGE_YEARS = 6;

/** A low-slope scope disagreement becomes a flag when it is at
 * least this many square feet AND at least this share of the
 * drawing's total — small splits are segmentation noise (Francisco:
 * 20 sq ft), while the real scope stories (18100's cover ~125 sq
 * ft, West Park's absorbed section ~163 sq ft) clear both bars. */
export const REFEREE_SCOPE_GAP_MIN_SQFT = 100;
export const REFEREE_SCOPE_GAP_MIN_PCT = 3;

/** Google's terms: data used on an ongoing basis is re-downloaded
 * every 30 days. A stored verdict older than this is not used —
 * the badge falls back to the LiDAR-side votes alone until a
 * re-measurement refreshes the verdict. */
export const REFEREE_VERDICT_MAX_AGE_DAYS = 30;

/** One roof's area split into the scopes the referee compares. */
export type RoofScopeSplit = {
  totalSqft: number;
  pitchedSqft: number;
  lowSlopeSqft: number;
  /** Pitch of the largest single segment/plane, in rise per 12. */
  dominantPitchX12: number | null;
};

/** Split a set of pitched parts (segments or planes) into scopes. */
export function scopeFromParts(parts: { pitchX12: number; areaSqft: number }[]): RoofScopeSplit {
  let totalSqft = 0;
  let pitchedSqft = 0;
  let dominant: { pitchX12: number; areaSqft: number } | null = null;
  for (const part of parts) {
    if (!Number.isFinite(part.areaSqft) || part.areaSqft <= 0) continue;
    totalSqft += part.areaSqft;
    if (part.pitchX12 >= REFEREE_PITCHED_MIN_X12) pitchedSqft += part.areaSqft;
    if (!dominant || part.areaSqft > dominant.areaSqft) dominant = part;
  }
  return {
    totalSqft,
    pitchedSqft,
    lowSlopeSqft: totalSqft - pitchedSqft,
    dominantPitchX12: dominant ? dominant.pitchX12 : null,
  };
}

/** The drawing's scope split, from its measured planes. */
export function drawingScopeSplit(drawing: RoofDrawing): RoofScopeSplit {
  const measured = measureDrawing(drawing);
  const split = scopeFromParts(
    measured.planes.map((plane) => ({ pitchX12: plane.pitch, areaSqft: plane.area })),
  );
  // The drawing's headline total is the measured area; anchor the
  // split to it so pitched + low-slope always reconcile to it.
  return { ...split, totalSqft: measured.area, lowSlopeSqft: measured.area - split.pitchedSqft };
}

/** Google's scope split, from Building Insights segment stats. */
export function googleScopeSplit(
  segments: { pitchX12: number; areaSqft: number }[],
): RoofScopeSplit {
  return scopeFromParts(segments);
}

export type GoogleRefereeVerdict = "backs" | "flag" | "stale" | "unavailable";

export type RefereeAssessment = {
  verdict: GoogleRefereeVerdict;
  /** The plain-language sentence(s) a roofer reads. */
  explanation: string;
  /** The badge vote, or null when the referee abstains. */
  vote: AreaAgreementVote | null;
  /** (drawing pitched − Google pitched) / Google pitched, %. */
  pitchedDeltaPct: number | null;
  /** (drawing total − Google total) / Google total, %. */
  totalDeltaPct: number | null;
};

const round1 = (value: number) => Math.round(value * 10) / 10;
const whole = (value: number) => Math.round(value).toLocaleString("en-US");

function imageryAgeYears(imageryDate: string, now: Date): number | null {
  const parsed = new Date(`${imageryDate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  return (now.getTime() - parsed.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
}

/**
 * Judge one measurement against Google's independent read. Pure:
 * the same scopes and imagery date always give the same verdict.
 */
export function assessGoogleReferee(input: {
  drawingScope: RoofScopeSplit;
  googleScope: RoofScopeSplit;
  /** The detection service's headline total, when the drawing
   * carries one (context for the explanation; the vote itself is
   * always drawing-vs-Google). */
  serviceHeadlineSqft?: number | null;
  /** Google's imagery date for the property, ISO `YYYY-MM-DD`. */
  imageryDate: string | null;
  now: Date;
}): RefereeAssessment {
  const { drawingScope, googleScope, imageryDate, now } = input;

  if (!imageryDate || imageryAgeYears(imageryDate, now) === null) {
    return {
      verdict: "unavailable",
      explanation:
        "Google did not say when its aerial imagery of this house was taken, so its cross-check sat this one out.",
      vote: null,
      pitchedDeltaPct: null,
      totalDeltaPct: null,
    };
  }
  const ageYears = imageryAgeYears(imageryDate, now)!;
  if (ageYears > REFEREE_MAX_IMAGERY_AGE_YEARS) {
    return {
      verdict: "stale",
      explanation: `Google's imagery of this house is from ${imageryDate.slice(0, 4)} — too old to referee a measurement taken today, so its cross-check sat this one out.`,
      vote: null,
      pitchedDeltaPct: null,
      totalDeltaPct: null,
    };
  }

  const drawingTotal = drawingScope.totalSqft;
  const googleTotal = googleScope.totalSqft;
  const totalDeltaPct =
    googleTotal > 0 ? round1(((drawingTotal - googleTotal) / googleTotal) * 100) : null;

  // The like-for-like basis: pitched scope when either side has a
  // pitched roof to compare; a wholly low-slope roof compares on
  // its whole (low-slope) total instead. A pitched roof on only one
  // side has no like-for-like basis — that is itself the flag.
  const hasPitched = googleScope.pitchedSqft > 0 && drawingScope.pitchedSqft > 0;
  const bothFlat = googleScope.pitchedSqft <= 0 && drawingScope.pitchedSqft <= 0;
  const pitchedDeltaPct = hasPitched
    ? round1(((drawingScope.pitchedSqft - googleScope.pitchedSqft) / googleScope.pitchedSqft) * 100)
    : null;
  const basisDeltaPct = hasPitched ? pitchedDeltaPct : bothFlat ? totalDeltaPct : null;
  const basisGoogleSqft = hasPitched ? googleScope.pitchedSqft : googleTotal;
  const basisDrawingSqft = hasPitched ? drawingScope.pitchedSqft : drawingTotal;

  const pitchAgrees =
    drawingScope.dominantPitchX12 !== null &&
    googleScope.dominantPitchX12 !== null &&
    Math.abs(drawingScope.dominantPitchX12 - googleScope.dominantPitchX12) <=
      REFEREE_PITCH_AGREEMENT_X12;

  const lowSlopeGap = googleScope.lowSlopeSqft - drawingScope.lowSlopeSqft;
  const scopeGap =
    Math.abs(lowSlopeGap) >= REFEREE_SCOPE_GAP_MIN_SQFT &&
    drawingTotal > 0 &&
    (Math.abs(lowSlopeGap) / drawingTotal) * 100 >= REFEREE_SCOPE_GAP_MIN_PCT;

  if (
    basisDeltaPct !== null &&
    Math.abs(basisDeltaPct) <= REFEREE_BACKING_TOLERANCE_PCT &&
    pitchAgrees &&
    !scopeGap
  ) {
    return {
      verdict: "backs",
      explanation: `Google's independent look at this roof lands within ${round1(Math.abs(basisDeltaPct))}% of the drawing on the ${hasPitched ? "pitched roof" : "roof"}, and its main pitch (about ${round1(googleScope.dominantPitchX12 ?? 0)}/12) matches — a second measurement backing this one.`,
      vote: {
        source: "Google referee",
        deltaPct: basisDeltaPct,
        sourceAreaSqft: Math.round(basisGoogleSqft * 10) / 10,
        drawingAreaSqft: Math.round(basisDrawingSqft * 10) / 10,
      },
      pitchedDeltaPct,
      totalDeltaPct,
    };
  }

  // Flag: name the biggest disagreement in plain words. A scope
  // gap (the two measurements counting different low-slope roof)
  // is the benchmark's headline story, so it leads when present;
  // its vote is the total-scope delta, the disagreement the human
  // actually has to resolve. Otherwise the pitched delta (or the
  // pitch read) carries the vote.
  const sentences: string[] = [];
  if (scopeGap) {
    sentences.push(
      lowSlopeGap > 0
        ? `Google counts about ${whole(lowSlopeGap)} sq ft more low-slope roof than the drawing (${whole(googleScope.lowSlopeSqft)} against ${whole(drawingScope.lowSlopeSqft)} sq ft) — a patio cover or flat section the two measurements count differently.`
        : `The drawing counts about ${whole(-lowSlopeGap)} sq ft more low-slope roof than Google sees (${whole(drawingScope.lowSlopeSqft)} against ${whole(googleScope.lowSlopeSqft)} sq ft) — a patio cover or flat section the two measurements count differently.`,
    );
  } else if (basisDeltaPct !== null && Math.abs(basisDeltaPct) > REFEREE_BACKING_TOLERANCE_PCT) {
    sentences.push(
      `Google's ${hasPitched ? "pitched-roof" : "roof"} total is ${whole(basisGoogleSqft)} sq ft against the drawing's ${whole(basisDrawingSqft)} sq ft — ${round1(Math.abs(basisDeltaPct))}% apart, past the ${REFEREE_BACKING_TOLERANCE_PCT}% a cross-check should land within.`,
    );
  } else if (basisDeltaPct === null) {
    sentences.push(
      "Google and the drawing disagree about whether this roof has a pitched section at all, so there is no like-for-like total to compare.",
    );
  }
  if (
    !pitchAgrees &&
    drawingScope.dominantPitchX12 !== null &&
    googleScope.dominantPitchX12 !== null
  ) {
    sentences.push(
      `Google reads the main pitch at about ${round1(googleScope.dominantPitchX12)}/12; the drawing says ${round1(drawingScope.dominantPitchX12)}/12.`,
    );
  }
  sentences.push("Worth a human look before ordering from this measurement.");

  const voteDeltaPct = scopeGap ? totalDeltaPct : basisDeltaPct;
  return {
    verdict: "flag",
    explanation: sentences.join(" "),
    vote:
      voteDeltaPct !== null
        ? {
            source: "Google referee",
            deltaPct: voteDeltaPct,
            sourceAreaSqft: Math.round((scopeGap ? googleTotal : basisGoogleSqft) * 10) / 10,
            drawingAreaSqft: Math.round((scopeGap ? drawingTotal : basisDrawingSqft) * 10) / 10,
            note: sentences.join(" "),
          }
        : null,
    pitchedDeltaPct,
    totalDeltaPct,
  };
}

/** The stored verdict row (migration 0099). Only the verdict, the
 * comparison deltas and the imagery stamp are stored — never
 * Google's segment dataset. */
export type GoogleRefereeCheckRow = {
  id: string;
  company_id: string;
  property_id: string | null;
  order_id: string | null;
  drawing_id: string;
  verdict: GoogleRefereeVerdict;
  delta_pct: number | null;
  pitched_delta_pct: number | null;
  total_delta_pct: number | null;
  google_pitched_sqft: number | null;
  google_low_slope_sqft: number | null;
  google_total_sqft: number | null;
  drawing_pitched_sqft: number | null;
  drawing_low_slope_sqft: number | null;
  drawing_total_sqft: number | null;
  google_dominant_pitch_x12: number | null;
  drawing_dominant_pitch_x12: number | null;
  /** The two totals the badge vote compares (pitched scope, or the
   * whole-roof totals when the flag was raised on scope) — stored
   * so the rendered vote is exactly the vote that was assessed. */
  vote_source_area_sqft: number | null;
  vote_drawing_area_sqft: number | null;
  imagery_date: string | null;
  imagery_quality: string | null;
  explanation: string;
  fetched_at: string;
};

/** Whether a stored verdict is still inside Google's 30-day
 * re-download window and may be used at all. */
export function refereeCheckIsFresh(row: GoogleRefereeCheckRow, now: Date = new Date()): boolean {
  const fetched = Date.parse(row.fetched_at);
  if (!Number.isFinite(fetched)) return false;
  return now.getTime() - fetched <= REFEREE_VERDICT_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * The badge votes a stored verdict contributes: exactly one for a
 * backs/flag verdict inside its freshness window, none when the
 * referee abstained (stale/unavailable) or the verdict has aged
 * out — the badge then rests on the LiDAR-side votes alone.
 */
export function refereeExtraVotes(
  row: GoogleRefereeCheckRow | null | undefined,
  now: Date = new Date(),
): AreaAgreementVote[] {
  if (!row || !refereeCheckIsFresh(row, now)) return [];
  if (row.verdict !== "backs" && row.verdict !== "flag") return [];
  if (row.delta_pct === null) return [];
  return [
    {
      source: "Google referee",
      deltaPct: row.delta_pct,
      sourceAreaSqft: row.vote_source_area_sqft ?? undefined,
      drawingAreaSqft: row.vote_drawing_area_sqft ?? undefined,
      ...(row.verdict === "flag" ? { note: row.explanation } : {}),
    },
  ];
}

/**
 * The plain-language line a report card shows for a verdict that
 * does not speak through the badge: a flag whose vote is not the
 * badge's worst vote, or a stale read. Backing verdicts stay quiet
 * here (the badge already reflects them); aged-out verdicts say
 * nothing at all.
 */
export function refereeCardNote(
  row: GoogleRefereeCheckRow | null | undefined,
  now: Date = new Date(),
): string | null {
  if (!row || !refereeCheckIsFresh(row, now)) return null;
  if (row.verdict === "flag" || row.verdict === "stale") return row.explanation;
  return null;
}
