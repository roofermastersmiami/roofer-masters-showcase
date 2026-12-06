import { supabase } from "@/integrations/supabase/client";
import { analysisProgressPercent } from "@/lib/analysis-progress";
import {
  attachPdfForDrawing,
  completeFinishWithDrawing,
  completeRefreshWithDrawing,
  convertAnalysisResult,
  isDrawingRevisionConflict,
  readDrawingRow,
  readOrderState,
  readRefreshOrderState,
  reportNeedsAutoFinish,
  throwIfAborted,
  writeReportRefreshBookkeeping as writeCoreReportRefreshBookkeeping,
  type AutoFinishOutcome,
  type AutoFinishProgress,
  type FinishCoreDeps,
  type OrderState,
  type RoofDrawingRow,
  type RoofReportOrderRow,
} from "@/lib/finish-core";
import {
  requestAnalysis,
  roofDetectionApiBase,
  verifyPinOnBuilding,
  type AnalysisProgress,
  type BuildingCandidate,
} from "@/lib/roof-analysis";
import { drawingSchema, type RoofDrawing } from "@/lib/roof-geometry";
import { parseIncludeOutbuilding, parseMeasurementPin } from "@/lib/roof-order-notes";
import {
  AWAITING_PIPELINE_NOTE,
  KEPT_OWNER_EDITED_NOTE,
  isOwnerAuthoritative,
  type ReportRefreshFields,
} from "@/lib/report-refresh";

/**
 * Hands-off completion for roof report orders: a report that was
 * created by address but never opened (or whose measurement job was
 * lost before the workspace could finish it) completes itself —
 * measure through the detection jobs API, save the drawing revision,
 * generate the report PDF and attach it — with no click anywhere.
 *
 * This engine is the ONLY component that generates and attaches
 * report PDFs (the one-finisher rule, 2026-11-27). A report's
 * workspace measures and saves its drawing revision, then hands the
 * PDF step over (see use-auto-finish's claim registry and PDF
 * refresh intents); it never attaches a PDF itself. Two chains used
 * to run the same finish — the workspace's and this one — and every
 * write bumps the order's updated_at, so their optimistic-
 * concurrency attaches kept staling each other into terminal errors
 * for reports that had actually finished. With one writer left, the
 * attach below still reconciles against fresh reads, because a
 * drawing save (the workspace's one remaining write) can land while
 * a PDF is being generated.
 *
 * The completion machinery itself — convert the payload, judge a
 * refresh candidate, save the drawing, build the PDF and attach it —
 * lives in src/lib/finish-core.ts, shared with the server-side
 * finisher tick (src/lib/server-finisher.ts), so the browser engine
 * and the server tick can never diverge on what a finished report
 * looks like. This module keeps the browser-only halves: the
 * progress clock, the pin verification, the claim bindings, and the
 * refresh sweep's planning.
 */

export type { RoofReportOrderRow, RoofDrawingRow, AutoFinishProgress, AutoFinishOutcome };

export type AutoFinishDeps = {
  /** Bound saveRoofDrawing server function (workspace uses the same). */
  saveDrawing: FinishCoreDeps["saveDrawing"];
  /** Bound attachRoofOrderPdf server function. */
  attachPdf: FinishCoreDeps["attachPdf"];
  /** Bound loadReportAerial server function (report cover photo). */
  loadAerial: FinishCoreDeps["loadAerial"];
  /** Bound recordReportRefresh server function (auto-refresh
   * bookkeeping on the order row). Optional: the finish chain never
   * uses it, and the refresh chain treats a missing binding as
   * "bookkeeping unavailable" — its writes are best-effort and the
   * sweep re-derives every plan from stored state. */
  recordRefresh?: FinishCoreDeps["recordRefresh"];
  /** Bound claimReportRefresh server function (the cross-session
   * refresh claim, migration 0087). Optional like recordRefresh:
   * the finish chain never uses it, and a missing binding means
   * "claims unavailable" — the refresh then proceeds on the
   * planner's stored-state gates alone, with the database's
   * (parent_id, revision) unique index still guarding the save. */
  claimRefresh?: FinishCoreDeps["claimRefresh"];
  /** Bound claimReportFinish server function (the cross-session
   * finish claim, migration 0091): the browser engine and the
   * server-side finisher tick share it, first claim wins, the
   * loser stands down as "superseded". Optional like claimRefresh:
   * a missing binding means "claims unavailable" and the finish
   * proceeds on the attach reconciliation and revision unique
   * index alone. */
  claimFinish?: FinishCoreDeps["claimFinish"];
  /** Photo assembly override for the report PDF (the server tick
   * supplies its own collector; the browser uses the default). */
  collectPhotos?: FinishCoreDeps["collectPhotos"];
  onProgress?: (update: AutoFinishProgress) => void;
};

/** The browser engine's core deps: the same bindings, reading and
 * storing through the browser's Supabase client. */
function coreDeps(deps: AutoFinishDeps): FinishCoreDeps {
  return { db: supabase, ...deps };
}

export { isDrawingRevisionConflict, reportNeedsAutoFinish };

/**
 * Record refresh bookkeeping on the order row, merged over a fresh
 * read so the server function's version guard passes. Best-effort
 * by design: a failed write never fails the refresh itself — the
 * report is untouched either way, and the sweep re-derives its plan
 * from the stored state on a later pass. Also used by the engine
 * for the plans that never reach this chain (kept-owner notes and
 * PDF-redraw generation marks).
 */
export async function writeReportRefreshBookkeeping(
  recordRefresh: AutoFinishDeps["recordRefresh"],
  orderId: string,
  patch: Partial<ReportRefreshFields>,
): Promise<void> {
  await writeCoreReportRefreshBookkeeping(recordRefresh, supabase, orderId, patch);
}

/**
 * Finish one report end to end. Aborting the signal (the reports list
 * unmounted) rejects with the abort error so the caller can quietly
 * reset and let a later visit resume; every other failure is reported
 * as an outcome, never thrown.
 */
export async function finishRoofReport(
  deps: AutoFinishDeps,
  input: {
    order: RoofReportOrderRow;
    drawingRow: RoofDrawingRow | null;
    customerName: string;
    /** PDF-refresh mode: the workspace re-saved this drawing over a
     * report that already carries a PDF, and handed the regenerate +
     * re-attach step to the engine. The chain runs the drawing-saved
     * path for exactly this drawing even though a PDF is on file. */
    refreshDrawingId?: string;
  },
  signal: AbortSignal,
): Promise<AutoFinishOutcome> {
  try {
    return await runFinish(deps, input, signal);
  } catch (cause) {
    if (signal.aborted) throw cause;
    // Another finisher saved this drawing revision first (the
    // unique index refused ours): the report is being finished by
    // that chain, so this one stands down instead of erroring.
    if (isDrawingRevisionConflict(cause)) return { kind: "superseded" };
    return {
      kind: "error",
      message:
        cause instanceof Error ? cause.message : "Automatic measurement could not be completed.",
    };
  }
}

export type MeasureOrderOutcome =
  | { kind: "drawing"; drawing: RoofDrawing }
  | { kind: "candidates"; candidates: BuildingCandidate[]; message: string }
  | { kind: "unmeasurable"; message: string }
  | { kind: "error"; message: string };

/**
 * Measure one report's address through the detection jobs API and
 * convert the payload into a drawing: the shared front half of the
 * finish chain (a report that was never measured) and the refresh
 * chain (a finished report being re-measured by the automatic
 * refresh sweep). Conversion is exactly the workspace's apply step,
 * so a background measurement produces the drawing opening the
 * report would have produced.
 */
export async function measureOrderDrawing(
  order: RoofReportOrderRow,
  signal: AbortSignal,
  onProgress?: (update: AutoFinishProgress) => void,
): Promise<MeasureOrderOutcome> {
  // Measure: run the detection jobs API with the same overall-progress
  // clock the workspace shows (stage bands + elapsed creep), so the
  // reports list can display the same honest percent.
  const clock = {
    stage: "queued" as string | null,
    stageSince: Date.now(),
    percent: analysisProgressPercent({ status: "queued", stage: "queued" }),
    downloadFraction: null as number | null,
  };
  const runStartedAt = Date.now();
  let lastDetail: string | null = null;
  const emitProgress = () => {
    const next = analysisProgressPercent(
      {
        status: "running",
        stage: clock.stage,
        downloadFraction: clock.downloadFraction,
        stageElapsedSeconds: (Date.now() - clock.stageSince) / 1000,
      },
      clock.percent,
    );
    clock.percent = next;
    onProgress?.({
      phase: "measuring",
      stage: clock.stage,
      detail: lastDetail,
      percent: next,
      elapsedSeconds: Math.max(0, (Date.now() - runStartedAt) / 1000),
    });
  };
  const handleProgress = (next: AnalysisProgress) => {
    if (next.stage === "resubmitting") {
      clock.stage = "queued";
      clock.stageSince = Date.now();
      clock.percent = 0;
      clock.downloadFraction = null;
    } else if (next.stage !== clock.stage) {
      clock.stage = next.stage;
      clock.stageSince = Date.now();
      clock.downloadFraction = next.downloadFraction;
    } else if (next.downloadFraction != null) {
      clock.downloadFraction = next.downloadFraction;
    }
    lastDetail = next.detail;
    emitProgress();
  };
  emitProgress();
  const ticker = window.setInterval(emitProgress, 1000);
  let outcome;
  try {
    const pin = parseMeasurementPin(order.notes);
    // The pin steers footprint selection: a pin that is not on any
    // building outline would silently measure the neighbour (2875
    // NW 4th St's pin sat on 2831). Refuse before submitting when
    // the service proves the pin is off-outline; an unverifiable
    // pin still proceeds and the job itself fails loudly if nothing
    // can be measured.
    if (pin) {
      const pinError = await verifyPinOnBuilding(roofDetectionApiBase(), pin, order.address.trim());
      if (pinError) return { kind: "error", message: pinError };
    }
    outcome = await requestAnalysis(
      roofDetectionApiBase(),
      {
        street_address: order.address.trim(),
        ...(pin ? { pin_lat: pin.lat, pin_lon: pin.lon } : {}),
        ...(parseIncludeOutbuilding(order.notes) ? { include_outbuilding: true } : {}),
      },
      signal,
      handleProgress,
    );
  } finally {
    window.clearInterval(ticker);
  }
  if (outcome.kind === "candidates") {
    // Picking the right building is a genuine human decision; the
    // report stays put and the card says what is needed.
    return { kind: "candidates", candidates: outcome.candidates, message: outcome.message };
  }
  if (outcome.kind === "error") return { kind: "error", message: outcome.message };

  // Convert with the shared converter (src/lib/finish-core.ts) —
  // the same conversion the server-side finisher tick runs, so a
  // background measurement produces the drawing opening the report
  // would have produced, whichever runner measured it.
  const converted = convertAnalysisResult(outcome.body);
  if (converted.kind === "unmeasurable")
    return { kind: "unmeasurable", message: converted.message };
  return { kind: "drawing", drawing: converted.drawing };
}

async function runFinish(
  deps: AutoFinishDeps,
  input: {
    order: RoofReportOrderRow;
    drawingRow: RoofDrawingRow | null;
    customerName: string;
    refreshDrawingId?: string;
  },
  signal: AbortSignal,
): Promise<AutoFinishOutcome> {
  const { customerName } = input;
  const refreshDrawingId = input.refreshDrawingId ?? null;
  let order = input.order;
  let drawingRow = input.drawingRow;

  // Claim the report before any work (migration 0091): the
  // browser engine and the server-side finisher tick share this
  // claim, first claim wins, the loser stands down as
  // "superseded" — quietly, with no bookkeeping, because the
  // winner's finish is the one the report gets. A claim error
  // stands down too: the tick re-plans from stored state on a
  // later pass, and a duplicate measurement is the worse outcome.
  // The claim expires on the retry interval (see
  // claimReportFinish), so a session crashing mid-finish never
  // locks the report.
  if (deps.claimFinish) {
    let claimed = false;
    try {
      const result = await deps.claimFinish({ data: { id: order.id } });
      claimed = result?.claimed === true;
    } catch {
      claimed = false;
    }
    if (!claimed) return { kind: "superseded" };
  }
  throwIfAborted(signal);

  // Fresh read before any work: the caller's snapshot can predate a
  // write that already finished — or already measured — this report
  // (the workspace saved its drawing while this attempt sat in the
  // queue). Acting on the snapshot anyway is what submitted
  // duplicate measurements and re-saved drawings over fresher ones.
  // A failed read falls back to the snapshot; the attach loop
  // re-reads before writing regardless.
  let fresh: OrderState | null = null;
  try {
    fresh = await readOrderState(supabase, order.id);
  } catch {
    fresh = null;
  }
  if (fresh) {
    if (!refreshDrawingId && fresh.file_path) {
      // Finished while this attempt waited — nothing to do, and
      // certainly nothing to record as an error.
      return { kind: "done", filePath: fresh.file_path };
    }
    if (refreshDrawingId && fresh.drawing_id && fresh.drawing_id !== refreshDrawingId) {
      // A newer drawing landed before the refresh even started;
      // the caller re-queues for the current one. (A read without a
      // drawing id proves nothing — fall through and let the
      // caller's drawing drive.)
      return { kind: "superseded" };
    }
    const currentDrawingId = refreshDrawingId ?? fresh.drawing_id;
    if (currentDrawingId) {
      // Finish the order's CURRENT drawing, not the snapshot's:
      // reload the row whenever the snapshot's is missing or stale.
      if (!drawingRow || drawingRow.id !== currentDrawingId) {
        drawingRow = await readDrawingRow(supabase, currentDrawingId);
      }
      if (!drawingRow) {
        return {
          kind: "error",
          message: "The saved roof drawing could not be read. Open the report to review it.",
        };
      }
      if (order.drawing_id !== currentDrawingId) {
        order = { ...order, drawing_id: currentDrawingId };
      }
    }
  }

  // Drawing already saved (the workspace measured it and handed the
  // PDF step over): skip straight to generating and attaching the
  // PDF. This is also the refresh path — the drawing is the same,
  // only the on-file PDF predates it.
  if (order.drawing_id && drawingRow && drawingRow.id === order.drawing_id) {
    const parsed = drawingSchema.safeParse(drawingRow.geometry);
    if (!parsed.success) {
      return {
        kind: "error",
        message: "The saved roof drawing could not be read. Open the report to review it.",
      };
    }
    const attached = await attachPdfForDrawing(
      coreDeps(deps),
      { order, drawingRow, customerName },
      signal,
    );
    if ("superseded" in attached) return { kind: "superseded" };
    return { kind: "done", filePath: attached.filePath };
  }

  if (!order.property_id) {
    return {
      kind: "error",
      message: "This report has no linked property, so it cannot be measured automatically.",
    };
  }

  const measured = await measureOrderDrawing(order, signal, (update) => deps.onProgress?.(update));
  if (measured.kind === "candidates") {
    // Picking the right building is a genuine human decision; the
    // report stays put and the card says what is needed.
    return { kind: "candidates", candidates: measured.candidates, message: measured.message };
  }
  if (measured.kind === "error") return { kind: "error", message: measured.message };
  if (measured.kind === "unmeasurable") {
    return { kind: "unmeasurable", message: measured.message };
  }

  const finished = await completeFinishWithDrawing(
    coreDeps(deps),
    { order, drawing: measured.drawing, customerName },
    signal,
  );
  if ("superseded" in finished) return { kind: "superseded" };
  return { kind: "done", filePath: finished.filePath };
}

// ---------------------------------------------------------------------------
// Automatic refresh of finished reports (see src/lib/report-refresh.ts
// for the standing rule and the planning logic).
//
// The sweep in use-auto-finish plans every finished report; this
// chain executes the re-measure plan: measure the address again
// through the same jobs API the finish chain uses, judge the fresh
// drawing against the stored one, and — only when the fresh drawing
// is demonstrably at least as complete — save it as a new revision
// and regenerate the PDF through the same attach machinery. Every
// other verdict leaves the report byte-for-byte as it was and only
// records the attempt in the order's refresh bookkeeping, so the
// sweep retries later instead of failing silently.
// ---------------------------------------------------------------------------

export type ReportRefreshOutcome =
  | { kind: "done"; filePath?: string }
  | { kind: "verified" }
  | { kind: "kept"; message: string }
  | { kind: "kept-owner" }
  | { kind: "superseded" }
  | { kind: "error"; message: string };

/**
 * Refresh one finished report end to end. Like finishRoofReport,
 * an abort rejects so the caller can quietly reset; every other
 * failure is an outcome, never a throw, and no failure ever touches
 * the stored report.
 */
export async function refreshRoofReport(
  deps: AutoFinishDeps,
  input: {
    order: RoofReportOrderRow;
    drawingRow: RoofDrawingRow | null;
    customerName: string;
  },
  signal: AbortSignal,
): Promise<ReportRefreshOutcome> {
  try {
    return await runRefresh(deps, input, signal);
  } catch (cause) {
    if (signal.aborted) throw cause;
    // The save raced another session's refresh and the database
    // kept theirs (unique index on (parent_id, revision),
    // migration 0087): stand down WITHOUT the failed bookkeeping
    // below — the refresh happened, the report is updated, and
    // recording a failure here would park a healthy report behind
    // the retry backoff and greet the owner with a false note.
    if (isDrawingRevisionConflict(cause)) return { kind: "superseded" };
    const message =
      cause instanceof Error ? cause.message : "Automatic report update could not be completed.";
    // A failure that escapes the chain (a conversion the geometry
    // validator rejects, a save that throws) must still land in the
    // order's refresh bookkeeping before it is surfaced: without the
    // failed state and attempt time, the sweep's plan re-forms
    // identically on every later pass, the backoff never engages,
    // and the same red "measurement failed" toast greets the owner
    // at every login forever (2875 NW 4th St, 2026-12-04: the
    // converter's triple-shared-edge throw bypassed the bookkeeping
    // the returned-error path writes). With it recorded, the plan
    // backs off for the retry interval and the report card carries
    // the note; a genuinely new attempt after the backoff still
    // surfaces its own failure.
    await writeReportRefreshBookkeeping(deps.recordRefresh, input.order.id, {
      refresh_state: "failed",
      refresh_note: `Automatic update stopped: ${message}`,
      refresh_attempted_at: new Date().toISOString(),
    });
    return { kind: "error", message };
  }
}

async function runRefresh(
  deps: AutoFinishDeps,
  input: {
    order: RoofReportOrderRow;
    drawingRow: RoofDrawingRow | null;
    customerName: string;
  },
  signal: AbortSignal,
): Promise<ReportRefreshOutcome> {
  const { customerName } = input;
  let order = input.order;
  let drawingRow = input.drawingRow;
  const attemptedAt = new Date().toISOString();
  const bookkeep = (patch: Partial<ReportRefreshFields>) =>
    writeReportRefreshBookkeeping(deps.recordRefresh, order.id, patch);

  // Claim the report before any work (migration 0087): the sweep
  // is serial within a session, but two signed-in sessions used to
  // refresh the same report concurrently and each save its own
  // copy of the same revision (2875 NW 4th St, 2026-12-04). The
  // claim is one conditional update in the database, so exactly
  // one session wins it; the loser stands down as "superseded" —
  // quietly, with no bookkeeping, because the winner's refresh is
  // the one the report gets. A claim error stands down too: the
  // sweep re-plans from stored state on a later pass, and a
  // duplicate measurement is the worse outcome. The claim expires
  // on the retry interval (see claimReportRefresh), so this
  // session crashing mid-refresh never locks the report.
  if (deps.claimRefresh) {
    let claimed = false;
    try {
      const result = await deps.claimRefresh({ data: { id: order.id } });
      claimed = result?.claimed === true;
    } catch {
      claimed = false;
    }
    if (!claimed) return { kind: "superseded" };
  }

  // Fresh reads before any work, the finish chain's discipline: the
  // caller's snapshot can predate a save that changed what this
  // refresh is allowed to touch.
  let fresh: (OrderState & ReportRefreshFields) | null = null;
  try {
    fresh = await readRefreshOrderState(supabase, order.id);
  } catch {
    fresh = null;
  }
  if (fresh) {
    if (fresh.status === "cancelled") {
      return { kind: "kept", message: "The report was cancelled, so it was left unchanged." };
    }
    if (!fresh.drawing_id) {
      return { kind: "kept", message: "The report has no saved drawing to update yet." };
    }
    if (!drawingRow || drawingRow.id !== fresh.drawing_id) {
      drawingRow = await readDrawingRow(supabase, fresh.drawing_id);
    }
    if (!drawingRow) {
      return {
        kind: "error",
        message: "The saved roof drawing could not be read. Open the report to review it.",
      };
    }
    order = {
      ...order,
      drawing_id: fresh.drawing_id,
      file_path: fresh.file_path,
      status: fresh.status,
    };
  }
  if (!drawingRow || !order.drawing_id) {
    return { kind: "kept", message: "The report has no saved drawing to update yet." };
  }

  const parsed = drawingSchema.safeParse(drawingRow.geometry);
  if (!parsed.success) {
    return {
      kind: "error",
      message: "The saved roof drawing could not be read. Open the report to review it.",
    };
  }
  const storedDrawing = parsed.data;

  // The guardrail, checked against the fresh state immediately
  // before any measurement is submitted: an owner-edited or
  // reviewed drawing is never superseded by a refresh. The report
  // keeps its drawing; the note on the row says why, once.
  if (isOwnerAuthoritative(order, storedDrawing)) {
    await bookkeep({
      refresh_state: "kept_owner_edited",
      refresh_note: KEPT_OWNER_EDITED_NOTE,
    });
    return { kind: "kept-owner" };
  }

  const measured = await measureOrderDrawing(order, signal, (update) => deps.onProgress?.(update));
  if (measured.kind === "candidates") {
    // Picking the right building is a genuine human decision; the
    // report stays put and the note says what is needed. The sweep
    // retries on its backoff in case the pick happens elsewhere.
    await bookkeep({
      refresh_state: "awaiting_pipeline",
      refresh_note:
        "Automatic update is waiting: the measurement found more than one building at this address — open the report to pick the right one.",
      refresh_attempted_at: attemptedAt,
    });
    return { kind: "kept", message: measured.message };
  }
  if (measured.kind === "unmeasurable") {
    await bookkeep({
      refresh_state: "awaiting_pipeline",
      refresh_note: AWAITING_PIPELINE_NOTE,
      refresh_attempted_at: attemptedAt,
    });
    return { kind: "kept", message: measured.message };
  }
  if (measured.kind === "error") {
    await bookkeep({
      refresh_state: "failed",
      refresh_note: `Automatic update stopped: ${measured.message}`,
      refresh_attempted_at: attemptedAt,
    });
    return { kind: "error", message: measured.message };
  }

  // The candidate is the converter's fresh output; the shared
  // refresh completion (src/lib/finish-core.ts) re-stamps its
  // origin, judges it against the stored drawing, and saves it
  // only when the fresh drawing is demonstrably at least as
  // complete — the same judge and the same save the server-side
  // finisher tick runs.
  const completed = await completeRefreshWithDrawing(
    coreDeps(deps),
    {
      order,
      drawingRow,
      storedDrawing,
      candidateDrawing: measured.drawing,
      customerName,
    },
    signal,
  );
  return completed as ReportRefreshOutcome;
}
