/**
 * Measurement ruler math for the sketch editor canvas (Fredy,
 * 2026-12-08: "put a measurement ruler on it" so he has accuracy
 * "when I'm pointing the measurements").
 *
 * The ruler is a pure function of ONE number — screen pixels per
 * ground foot at the current camera — which the editor derives from
 * its own project/unproject machinery (the same projection that
 * places every edge and computes every segment length in
 * src/lib/sketch-editor.ts). There is deliberately no second scale
 * source here: feed this the projection's px-per-foot and the ticks
 * read true ground distance at any zoom or pan.
 *
 * Tick labels are ground feet measured from the canvas corner the
 * ruler starts at (0 at the corner, increasing along the edge) —
 * a tape measure laid across the current view.
 */

/** Nice round step sizes, in feet, the ruler chooses between. */
export const RULER_STEP_FEET_LADDER = [1, 2, 5, 10, 20, 50, 100, 200, 500] as const;

/** Smallest major-tick spacing, in screen px, the ruler accepts —
 * below this the labels would crowd into each other. */
export const RULER_MIN_MAJOR_TICK_PX = 56;

/** Smallest minor-tick spacing, in screen px. Minor ticks divide a
 * major step into fifths and carry no labels. */
export const RULER_MIN_MINOR_TICK_PX = 10;

export interface RulerTicks {
  /** The chosen major step, in feet. */
  stepFt: number;
  /** Labelled ticks: screen px along the edge + ground feet. */
  major: { px: number; feet: number }[];
  /** Unlabelled fifth-step ticks, as screen px along the edge. */
  minor: { px: number }[];
}

/** The smallest ladder step whose on-screen spacing clears the
 * minimum; the largest step when the view is zoomed out past every
 * rung. */
export function rulerStepFt(
  pxPerFoot: number,
  minMajorPx: number = RULER_MIN_MAJOR_TICK_PX,
): number {
  if (!(pxPerFoot > 0)) return RULER_STEP_FEET_LADDER[RULER_STEP_FEET_LADDER.length - 1]!;
  for (const step of RULER_STEP_FEET_LADDER) {
    if (step * pxPerFoot >= minMajorPx) return step;
  }
  return RULER_STEP_FEET_LADDER[RULER_STEP_FEET_LADDER.length - 1]!;
}

/**
 * Ticks for one ruler edge: major ticks at every step multiple from
 * the corner (0 ft) to the far end of `spanPx`, minor ticks at every
 * fifth of a step when they stay readable. A known pixel span reads
 * its known feet by construction: feet = px / pxPerFoot, snapped to
 * the step ladder.
 */
export function rulerTicks(
  pxPerFoot: number,
  spanPx: number,
  minMajorPx: number = RULER_MIN_MAJOR_TICK_PX,
): RulerTicks {
  const stepFt = rulerStepFt(pxPerFoot, minMajorPx);
  if (!(pxPerFoot > 0) || !(spanPx > 0)) return { stepFt, major: [], minor: [] };
  const major: { px: number; feet: number }[] = [];
  for (let feet = 0; feet * pxPerFoot <= spanPx + 0.5; feet += stepFt) {
    major.push({ px: feet * pxPerFoot, feet });
  }
  const minor: { px: number }[] = [];
  const minorStepFt = stepFt / 5;
  if (minorStepFt * pxPerFoot >= RULER_MIN_MINOR_TICK_PX) {
    for (let feet = minorStepFt; feet * pxPerFoot <= spanPx + 0.5; feet += minorStepFt) {
      // Skip positions a major tick already owns.
      if (Math.abs(feet / stepFt - Math.round(feet / stepFt)) < 1e-9) continue;
      minor.push({ px: feet * pxPerFoot });
    }
  }
  return { stepFt, major, minor };
}
