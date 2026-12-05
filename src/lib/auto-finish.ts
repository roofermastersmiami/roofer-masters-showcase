import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { analysisProgressPercent } from "@/lib/analysis-progress";
import { roofCoverFraming, type AerialPhoto } from "@/lib/aerial-photo";
import {
  requestAnalysis,
  roofDetectionApiBase,
  verifyPinOnBuilding,
  type AnalysisProgress,
  type BuildingCandidate,
} from "@/lib/roof-analysis";
import {
  detectedFacetsToDrawing,
  roofDetectionResponseSchema,
  structureToDrawing,
} from "@/lib/roof-detection";
import { restoreRoofDrawingMedia, type RoofDrawingMedia } from "@/lib/roof-drawing-media";
import {
  drawingSchema,
  measureDrawing,
  type DetachedStructure,
  type RoofDrawing,
} from "@/lib/roof-geometry";
import { parseIncludeOutbuilding, parseMeasurementPin } from "@/lib/roof-order-notes";
import {
  AWAITING_PIPELINE_NOTE,
  KEPT_OWNER_EDITED_NOTE,
  MEASUREMENT_PIPELINE_VERSION,
  REPORT_PIPELINE_GENERATION,
  drawingFacts,
  evaluateRemeasure,
  isOwnerAuthoritative,
  refreshFieldsOf,
  totalsOnlyUpdate,
  type RefreshState,
  type ReportRefreshFields,
} from "@/lib/report-refresh";
import { reportPdfFileName } from "@/lib/roof-report-pdf";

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
 */

export type RoofReportOrderRow = Database["public"]["Tables"]["roof_report_orders"]["Row"];
export type RoofDrawingRow = Database["public"]["Tables"]["roof_drawings"]["Row"];

export type AutoFinishProgress =
  | {
      phase: "measuring";
      stage: string | null;
      detail: string | null;
      percent: number;
      elapsedSeconds: number;
    }
  | { phase: "saving" }
  | { phase: "building-pdf" };

export type AutoFinishOutcome =
  | { kind: "done"; filePath?: string }
  | { kind: "candidates"; candidates: BuildingCandidate[]; message: string }
  | { kind: "unmeasurable"; message: string }
  | { kind: "superseded" }
  | { kind: "error"; message: string };

export type AutoFinishDeps = {
  /** Bound saveRoofDrawing server function (workspace uses the same). */
  saveDrawing: (args: {
    data: {
      property_id: string;
      title: string;
      geometry: RoofDrawing;
      parent_id: string | null;
      media: RoofDrawingMedia[];
      report_order_id: string;
    };
  }) => Promise<unknown>;
  /** Bound attachRoofOrderPdf server function. */
  attachPdf: (args: { data: { id: string; path: string; updated_at: string } }) => Promise<unknown>;
  /** Bound loadReportAerial server function (report cover photo). */
  loadAerial: (args: {
    data: { latitude: number; longitude: number; halfExtentMeters?: number };
  }) => Promise<unknown>;
  /** Bound recordReportRefresh server function (auto-refresh
   * bookkeeping on the order row). Optional: the finish chain never
   * uses it, and the refresh chain treats a missing binding as
   * "bookkeeping unavailable" — its writes are best-effort and the
   * sweep re-derives every plan from stored state. */
  recordRefresh?:
    | ((args: {
        data: {
          id: string;
          updated_at: string;
          refresh_generation: number;
          refresh_measurement_version: number;
          refresh_state: RefreshState;
          refresh_note: string | null;
          refresh_attempted_at: string | null;
        };
      }) => Promise<unknown>)
    | undefined;
  /** Bound claimReportRefresh server function (the cross-session
   * refresh claim, migration 0087). Optional like recordRefresh:
   * the finish chain never uses it, and a missing binding means
   * "claims unavailable" — the refresh then proceeds on the
   * planner's stored-state gates alone, with the database's
   * (parent_id, revision) unique index still guarding the save. */
  claimRefresh?: ((args: { data: { id: string } }) => Promise<{ claimed: boolean }>) | undefined;
  onProgress?: (update: AutoFinishProgress) => void;
};

/** A report still owes an automatic measurement: one of our own
 * address-created orders (external-provider orders are fulfilled by
 * the provider, never by the detection service), not cancelled or
 * already reviewed, with no report PDF attached yet. */
export function reportNeedsAutoFinish(order: {
  provider: string;
  status: string;
  file_path: string | null;
}): boolean {
  return order.provider === "manual" && order.status === "requested" && !order.file_path;
}

// A fresh report workspace starts from the gable preset, whose roof
// type is "Metal Roof"; a headless finish converts detected facets
// with the same type so the saved drawing matches what opening the
// report would have produced.
const FRESH_WORKSPACE_ROOF_TYPE: RoofDrawing["roof_type"] = "Metal Roof";

type ReportPhoto = {
  bytes: Uint8Array;
  mime: string;
  category: string;
  name: string;
  source?: string;
  matchedAddress?: string;
  latitude?: number;
  longitude?: number;
  /** Half the side of the square aerial window, in ground metres —
   * the PDF needs it to place the sketch on the photo. */
  halfExtentMeters?: number;
};

/** Assemble the report PDF photos exactly like the workspace export:
 * the drawing's stored job photos first, then a free aerial cover
 * photo fetched for the drawing's geographic origin when the job has
 * none. Imagery is best-effort and never blocks the report. */
async function collectReportPhotos(
  drawing: RoofDrawing,
  media: RoofDrawingMedia[],
  loadAerial: AutoFinishDeps["loadAerial"],
): Promise<ReportPhoto[]> {
  const photos: ReportPhoto[] = [];
  for (const item of media) {
    const { data: blob, error: photoError } = await supabase.storage
      .from("roof-job-photos")
      .download(item.path);
    if (photoError || !blob) throw new Error("Photo could not load");
    let photoBytes = new Uint8Array(await blob.arrayBuffer());
    let mime = blob.type;
    if (mime === "image/webp") {
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Photo conversion failed");
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      const converted = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      if (!converted) throw new Error("Photo conversion failed");
      photoBytes = new Uint8Array(await converted.arrayBuffer());
      mime = "image/png";
    }
    photos.push({
      bytes: photoBytes,
      mime,
      category: item.category,
      name: item.name,
      ...(item.source ? { source: item.source } : {}),
      ...(item.matched_address ? { matchedAddress: item.matched_address } : {}),
      ...(typeof item.latitude === "number" ? { latitude: item.latitude } : {}),
      ...(typeof item.longitude === "number" ? { longitude: item.longitude } : {}),
    });
  }
  if (!photos.some((photo) => /aerial/i.test(photo.category)) && drawing.geo_reference) {
    const { originLatitude, originLongitude } = drawing.geo_reference;
    const framing = roofCoverFraming({
      planes: drawing.planes,
      geo_reference: drawing.geo_reference,
    });
    const coverLatitude = framing?.latitude ?? originLatitude;
    const coverLongitude = framing?.longitude ?? originLongitude;
    let aerial: AerialPhoto | null = null;
    try {
      const result = (await loadAerial({
        data: {
          latitude: coverLatitude,
          longitude: coverLongitude,
          ...(framing ? { halfExtentMeters: framing.halfExtentMeters } : {}),
        },
      })) as {
        imageBase64?: string;
        mime: string;
        source: string;
        latitude: number;
        longitude: number;
      } | null;
      if (result && "imageBase64" in result && result.imageBase64) {
        const binary = atob(result.imageBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        aerial = {
          bytes,
          mime: result.mime,
          category: "aerial",
          name: `Aerial photo (${result.source})`,
          source: result.source,
          latitude: result.latitude,
          longitude: result.longitude,
          // The server fetched exactly the framed window, so the
          // PDF can place the sketch on the photo at the same
          // scale/position (Fredy, 2026-11-30).
          ...(framing?.halfExtentMeters ? { halfExtentMeters: framing.halfExtentMeters } : {}),
        };
      }
    } catch {
      // Fall through to the client-side stitch.
    }
    if (!aerial) {
      try {
        const { fetchAerialPhoto } = await import("@/lib/aerial-photo");
        aerial = await fetchAerialPhoto(coverLatitude, coverLongitude, framing?.halfExtentMeters);
      } catch {
        // Imagery is best-effort; never block the report on it.
      }
    }
    if (aerial) photos.unshift(aerial);
  }
  return photos;
}

/** The stale-version rejection attachRoofOrderPdf raises when the
 * order's updated_at has moved since the caller read it (see
 * src/lib/roof-orders.functions.ts). The finish chain treats it as a
 * race to reconcile, not a failure — see attachReportPdf below. */
const STALE_ATTACH_MESSAGE = "Reload the report request before attaching this PDF";

function isStaleAttachError(cause: unknown): boolean {
  return cause instanceof Error && cause.message.includes(STALE_ATTACH_MESSAGE);
}

/**
 * The drawing save's rejection when the database's unique index on
 * roof_drawings (parent_id, revision) (migration 0087) refuses the
 * insert: another session saved this exact revision first. The
 * save server function wraps the PostgREST/RPC error with its code,
 * so the conflict is recognisable by the constraint name or by the
 * 23505 code on a duplicate-key message. It is a race outcome, not
 * a failure — the other session's revision is the one the report
 * keeps, and the loser stands down quietly (no error surfaced, no
 * failed refresh bookkeeping: from the sweep's point of view the
 * refresh DID happen, just not in this session).
 */
export function isDrawingRevisionConflict(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  return (
    cause.message.includes("roof_drawings_parent_revision_unique") ||
    (cause.message.includes("23505") && cause.message.includes("duplicate key"))
  );
}

type OrderState = {
  updated_at: string;
  file_path: string | null;
  status: string;
  drawing_id: string | null;
};

/** Re-read the order fields the finish decisions need. */
async function readOrderState(orderId: string): Promise<OrderState> {
  const { data, error } = await supabase
    .from("roof_report_orders")
    .select("updated_at, file_path, status, drawing_id")
    .eq("id", orderId)
    .maybeSingle();
  if (error || !data) throw new Error("Could not refresh the roof report before attaching its PDF");
  return data as OrderState;
}

/** Load one saved drawing row by id (the fresh-read at chain start
 * can discover a drawing the caller's snapshot predates). */
async function readDrawingRow(drawingId: string): Promise<RoofDrawingRow | null> {
  const { data, error } = await supabase
    .from("roof_drawings")
    .select("*")
    .eq("id", drawingId)
    .maybeSingle();
  if (error || !data) return null;
  return data as RoofDrawingRow;
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw new Error("Automatic measurement was handed off before it finished.");
}

type AttachResult =
  | { kind: "attached"; path: string; previousPath: string | null }
  | { kind: "already"; path: string }
  | { kind: "superseded" };

const MAX_ATTACH_ROUNDS = 4;

/**
 * Attach the generated PDF, reconciling against fresh order reads
 * until the report's state settles — the convergence loop that
 * replaced #247's single retry (which Fredy's live test defeated:
 * the workspace's chain kept writing, the report's version moved
 * under the first attach AND the retry, and the card recorded a
 * terminal error for a report that finished a moment later).
 *
 * Every round re-reads the order and decides from its CURRENT
 * state, never from the caller's snapshot:
 *  - the order already carries THIS chain's path → the attach
 *    landed (an earlier round's response was lost); done.
 *  - the order carries a PDF this chain did not produce, for the
 *    drawing still current → another finisher completed the
 *    report; resolve "already" (the caller drops its duplicate
 *    upload and the finish reports success — the report IS done).
 *  - the order's drawing moved past the one this PDF was generated
 *    from, with no newer PDF attached → this PDF is stale before it
 *    lands; resolve "superseded" so a fresh attempt PDFs the
 *    current drawing instead of overwriting it with an old one.
 *  - otherwise attach against the freshly read version; a stale
 *    rejection just starts the next round.
 * Only a report that is still unfinished, still on the same
 * drawing, and still moving after every round is a genuine
 * failure, worded honestly.
 */
async function attachReportPdf(
  deps: AutoFinishDeps,
  order: RoofReportOrderRow,
  path: string,
  drawingId: string | null,
  startFilePath: string | null,
  signal: AbortSignal,
): Promise<AttachResult> {
  for (let round = 0; round < MAX_ATTACH_ROUNDS; round++) {
    throwIfAborted(signal);
    const state = await readOrderState(order.id);
    if (state.file_path === path) {
      return { kind: "attached", path, previousPath: startFilePath };
    }
    const drawingMoved =
      state.drawing_id != null && drawingId != null && state.drawing_id !== drawingId;
    if (drawingMoved) {
      // A newer drawing is current. If a PDF this chain did not
      // start with is already attached, the report is finished for
      // that drawing — done. Otherwise this chain's PDF belongs to
      // a superseded drawing and must not land.
      if (state.file_path && state.file_path !== startFilePath) {
        return { kind: "already", path: state.file_path };
      }
      return { kind: "superseded" };
    }
    if (state.file_path && state.file_path !== startFilePath) {
      // Same drawing, but a PDF this chain did not produce is
      // attached (another finisher — a second tab, a resumed
      // session — completed the report): done, with their PDF.
      return { kind: "already", path: state.file_path };
    }
    try {
      await deps.attachPdf({ data: { id: order.id, path, updated_at: state.updated_at } });
      // The file this attach replaces: the one this round's read
      // saw on the order, or — when that read predates it — the one
      // the chain started with.
      return { kind: "attached", path, previousPath: state.file_path ?? startFilePath };
    } catch (cause) {
      if (!isStaleAttachError(cause)) throw cause;
      // The version moved under the attach; loop and reconcile
      // against the fresh state instead of giving up.
    }
  }
  const final = await readOrderState(order.id);
  if (final.file_path === path) return { kind: "attached", path, previousPath: startFilePath };
  if (final.file_path && final.file_path !== startFilePath) {
    return { kind: "already", path: final.file_path };
  }
  if (final.drawing_id != null && drawingId != null && final.drawing_id !== drawingId) {
    return { kind: "superseded" };
  }
  throw new Error(
    "The report changed while it was finishing — reload the report request before attaching this PDF.",
  );
}

/**
 * Generate the report PDF from a saved drawing and attach it to the
 * order. Returns the path of the PDF the report ends up carrying,
 * or "superseded" when a newer drawing replaced the one this PDF
 * was generated from (the caller lets a fresh attempt finish that
 * drawing). A superseded file from before this chain (a PDF-refresh
 * regenerating an on-file report) is removed once the new PDF is
 * attached, so storage never keeps orphaned report PDFs; this
 * chain's own upload is removed whenever it does not land.
 */
async function generateAndAttachReportPdf(
  deps: AutoFinishDeps,
  order: RoofReportOrderRow,
  drawing: RoofDrawing,
  media: RoofDrawingMedia[],
  title: string,
  customerName: string,
  drawingId: string | null,
  startFilePath: string | null,
  signal: AbortSignal,
): Promise<{ filePath: string } | { superseded: true }> {
  const photos = await collectReportPhotos(drawing, media, deps.loadAerial);
  const { roofDrawingPdf } = await import("@/lib/roof-drawing-pdf");
  const bytes = await roofDrawingPdf(
    title,
    drawing,
    order.title || customerName,
    order.address,
    photos,
    { phone: order.customer_phone ?? "", email: order.customer_email ?? "" },
    // Same generator defaults the workspace export used (RoofSnap
    // Classic theme, medium logo).
    { theme: "roofsnap", logoScale: 1 },
  );
  throwIfAborted(signal);
  // The file name versions the PDF to the drawing it was built
  // from (<drawingId>-<uuid>.pdf), so the reports list and the
  // engine can tell a current PDF from a stale one from the row
  // alone — see src/lib/roof-report-pdf.ts. The random suffix keeps
  // every upload on a unique object path.
  const path = `roof-report/${order.id}/${reportPdfFileName(drawingId)}`;
  const removeOwnUpload = () =>
    supabase.storage
      .from("roofing-proposals")
      .remove([path])
      .then(undefined, () => undefined);
  try {
    const { error: uploadError } = await supabase.storage
      .from("roofing-proposals")
      .upload(path, new Blob([Uint8Array.from(bytes)], { type: "application/pdf" }), {
        contentType: "application/pdf",
      });
    if (uploadError) throw uploadError;
    const result = await attachReportPdf(deps, order, path, drawingId, startFilePath, signal);
    if (result.kind === "attached") {
      if (result.previousPath && result.previousPath !== path) {
        await supabase.storage
          .from("roofing-proposals")
          .remove([result.previousPath])
          .then(undefined, () => undefined);
      }
      return { filePath: path };
    }
    await removeOwnUpload();
    if (result.kind === "already") return { filePath: result.path };
    return { superseded: true };
  } catch (cause) {
    await removeOwnUpload();
    throw cause;
  }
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

  const result = roofDetectionResponseSchema.parse(outcome.body);
  if (result.status !== "lidar_facets" || result.roof.facets.length === 0) {
    return {
      kind: "unmeasurable",
      message:
        result.fallback.message ??
        "Public LiDAR data could not measure this roof, so there is nothing to save automatically.",
    };
  }

  // Convert exactly like the workspace's apply step: detached
  // structures ride inside the main drawing, each converted through
  // the shared converter, failures skipped individually.
  const detachedStructures: DetachedStructure[] = [];
  for (const structure of result.structures ?? []) {
    if (structure.role !== "detached" || structure.status !== "lidar_facets") continue;
    try {
      detachedStructures.push({
        label: structure.label,
        candidate_id: structure.candidate_id,
        drawing: structureToDrawing(result, structure, FRESH_WORKSPACE_ROOF_TYPE),
      });
    } catch {
      // Skip the unconvertible structure; the main drawing applies.
    }
  }
  const detected = detectedFacetsToDrawing(result, FRESH_WORKSPACE_ROOF_TYPE);
  const drawing: RoofDrawing = {
    ...detected,
    ...(detachedStructures.length
      ? {
          detached_structures: detachedStructures.map((structure) => ({
            ...structure,
            drawing: {
              ...structure.drawing,
              roof_type: detected.roof_type,
              waste: detected.waste,
              condition: detected.condition,
            },
          })),
        }
      : {}),
  };
  // Validate externally sourced geometry before it is saved, exactly
  // as the workspace does before arming its automatic save.
  measureDrawing(drawing);
  return { kind: "drawing", drawing };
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
  const title = order.title?.trim() ? order.title : "Roof measurement report";

  // Fresh read before any work: the caller's snapshot can predate a
  // write that already finished — or already measured — this report
  // (the workspace saved its drawing while this attempt sat in the
  // queue). Acting on the snapshot anyway is what submitted
  // duplicate measurements and re-saved drawings over fresher ones.
  // A failed read falls back to the snapshot; the attach loop
  // re-reads before writing regardless.
  let fresh: OrderState | null = null;
  try {
    fresh = await readOrderState(order.id);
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
        drawingRow = await readDrawingRow(currentDrawingId);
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
    deps.onProgress?.({ phase: "building-pdf" });
    const attached = await generateAndAttachReportPdf(
      deps,
      order,
      parsed.data,
      restoreRoofDrawingMedia(drawingRow.media),
      title,
      customerName,
      drawingRow.id,
      order.file_path,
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
  const drawing = measured.drawing;

  // A hand-off (the workspace opened, a claim landed) aborts the
  // signal; honor it between phases, not just during the service
  // measurement, so a handed-off chain stops writing promptly.
  throwIfAborted(signal);
  deps.onProgress?.({ phase: "saving" });
  const saved = (await deps.saveDrawing({
    data: {
      property_id: order.property_id,
      title,
      geometry: drawing,
      parent_id: order.drawing_id ?? null,
      media: [],
      report_order_id: order.id,
    },
  })) as { id?: string } | null;
  // The drawing this chain just saved is the one its PDF belongs
  // to; the attach loop reconciles against it. The save's return
  // carries the new revision's id; a fresh read is the fallback.
  let savedDrawingId = saved?.id ?? null;
  if (!savedDrawingId) {
    try {
      savedDrawingId = (await readOrderState(order.id)).drawing_id;
    } catch {
      savedDrawingId = null;
    }
  }

  throwIfAborted(signal);
  deps.onProgress?.({ phase: "building-pdf" });
  const attached = await generateAndAttachReportPdf(
    deps,
    order,
    drawing,
    [],
    title,
    customerName,
    savedDrawingId,
    order.file_path,
    signal,
  );
  if ("superseded" in attached) return { kind: "superseded" };
  return { kind: "done", filePath: attached.filePath };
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

type RefreshOrderState = OrderState & ReportRefreshFields;

/** Re-read the order fields the refresh decisions and the
 * bookkeeping writes need, refresh columns included. The columns
 * postdate the generated Supabase types (migration 0072), so the
 * row is read as a record and narrowed through refreshFieldsOf. */
async function readRefreshOrderState(orderId: string): Promise<RefreshOrderState> {
  const { data, error } = await supabase
    .from("roof_report_orders")
    .select(
      "updated_at, file_path, status, drawing_id, refresh_generation, refresh_measurement_version, refresh_state, refresh_note, refresh_attempted_at, refresh_claimed_at",
    )
    .eq("id", orderId)
    .maybeSingle();
  if (error || !data)
    throw new Error("Could not refresh the roof report before recording its refresh state");
  const row = data as unknown as Record<string, unknown>;
  return {
    updated_at: row["updated_at"] as string,
    file_path: (row["file_path"] as string | null) ?? null,
    status: row["status"] as string,
    drawing_id: (row["drawing_id"] as string | null) ?? null,
    ...refreshFieldsOf(row),
  };
}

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
  if (!recordRefresh) return;
  try {
    const state = await readRefreshOrderState(orderId);
    await recordRefresh({
      data: {
        id: orderId,
        updated_at: state.updated_at,
        refresh_generation: patch.refresh_generation ?? state.refresh_generation,
        refresh_measurement_version:
          patch.refresh_measurement_version ?? state.refresh_measurement_version,
        refresh_state: patch.refresh_state ?? state.refresh_state,
        refresh_note: patch.refresh_note !== undefined ? patch.refresh_note : state.refresh_note,
        refresh_attempted_at:
          patch.refresh_attempted_at !== undefined
            ? patch.refresh_attempted_at
            : state.refresh_attempted_at,
      },
    });
  } catch {
    // Bookkeeping is bookkeeping: the report itself is untouched
    // and the sweep re-derives the plan from stored state.
  }
}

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
  const title = order.title?.trim() ? order.title : "Roof measurement report";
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
  let fresh: RefreshOrderState | null = null;
  try {
    fresh = await readRefreshOrderState(order.id);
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
      drawingRow = await readDrawingRow(fresh.drawing_id);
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

  // The candidate is the converter's fresh output; the refresh
  // chain re-stamps its origin so the revision chain records that
  // this revision came from an automatic refresh, not a first
  // measurement. Version and drawing_ready stay the payload's own.
  const candidateDrawing: RoofDrawing = {
    ...measured.drawing,
    pipeline: measured.drawing.pipeline
      ? { ...measured.drawing.pipeline, origin: "pipeline_refresh" as const }
      : { version: MEASUREMENT_PIPELINE_VERSION, origin: "pipeline_refresh" as const },
  };
  const storedFacts = drawingFacts(storedDrawing);
  const candidateFacts = drawingFacts(candidateDrawing);
  const verdict = evaluateRemeasure(storedFacts, candidateFacts);

  // "totals": the fresh fit is the same roof, but its 5j totals
  // moved — the stored drawing's geometry is kept verbatim and
  // only the totals/classes move (totalsOnlyUpdate). The revision,
  // PDF regeneration and bookkeeping are exactly the accept
  // path's, so the two verdicts share the tail below.
  const drawingToSave =
    verdict === "totals" ? totalsOnlyUpdate(storedDrawing, candidateDrawing) : candidateDrawing;

  if (verdict === "verified") {
    // The current pipeline produces what the report already
    // carries: mark it current under this pipeline version without
    // churning a new revision into the report.
    await bookkeep({
      refresh_state: "current",
      refresh_note: null,
      refresh_generation: REPORT_PIPELINE_GENERATION,
      refresh_measurement_version: MEASUREMENT_PIPELINE_VERSION,
      refresh_attempted_at: attemptedAt,
    });
    return { kind: "verified" };
  }
  if (verdict === "keep") {
    if (storedFacts.drawingReady === false || candidateFacts.drawingReady === false) {
      // The roof is still not fully drawable — by the stored fit,
      // the fresh one, or both. Leave the report exactly as it
      // was; the sweep retries after its backoff, so the report
      // updates itself whenever the pipeline gets there.
      await bookkeep({
        refresh_state: "awaiting_pipeline",
        refresh_note: AWAITING_PIPELINE_NOTE,
        refresh_attempted_at: attemptedAt,
      });
    } else {
      // A complete drawing was re-measured under the current
      // pipeline and the fresh fit was not better: the stored
      // drawing stands as this version's output.
      await bookkeep({
        refresh_state: "current",
        refresh_note: null,
        refresh_measurement_version: MEASUREMENT_PIPELINE_VERSION,
        refresh_attempted_at: attemptedAt,
      });
    }
    return {
      kind: "kept",
      message:
        "The new measurement did not improve on the saved drawing, so the report was left unchanged.",
    };
  }

  // Accept: save the candidate as a new revision whose parent is
  // the stored drawing (the stored revision stays in the chain,
  // untouched), carrying the report's job photos forward, then
  // regenerate and attach the PDF through the finish machinery —
  // the attach reconciliation protects the swap exactly as it does
  // a first finish, and a failed attempt leaves the old PDF on
  // file because the new one only replaces it by attaching. The
  // "totals" verdict shares this tail with the totals-only
  // drawing computed above — same revision, same PDF, same
  // bookkeeping — so a totals update happens exactly once per
  // report, like any other refresh.
  throwIfAborted(signal);
  deps.onProgress?.({ phase: "saving" });
  const media = restoreRoofDrawingMedia(drawingRow.media);
  const saved = (await deps.saveDrawing({
    data: {
      property_id: order.property_id,
      title,
      geometry: drawingToSave,
      parent_id: drawingRow.id,
      media,
      report_order_id: order.id,
    },
  })) as { id?: string } | null;
  let savedDrawingId = saved?.id ?? null;
  if (!savedDrawingId) {
    try {
      savedDrawingId = (await readOrderState(order.id)).drawing_id;
    } catch {
      savedDrawingId = null;
    }
  }

  throwIfAborted(signal);
  deps.onProgress?.({ phase: "building-pdf" });
  const attached = await generateAndAttachReportPdf(
    deps,
    order,
    drawingToSave,
    media,
    title,
    customerName,
    savedDrawingId,
    order.file_path,
    signal,
  );
  if ("superseded" in attached) return { kind: "superseded" };
  await bookkeep({
    refresh_state: "current",
    refresh_note: null,
    refresh_generation: REPORT_PIPELINE_GENERATION,
    refresh_measurement_version: MEASUREMENT_PIPELINE_VERSION,
    refresh_attempted_at: attemptedAt,
  });
  return { kind: "done", filePath: attached.filePath };
}
