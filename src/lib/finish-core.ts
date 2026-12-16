import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { roofCoverFraming, type AerialPhoto } from "@/lib/aerial-photo";
import type { BuildingCandidate } from "@/lib/roof-analysis";
import {
  detectedFacetsToDrawing,
  roofDetectionResponseSchema,
  structureToDrawing,
  type RoofDetectionResponse,
} from "@/lib/roof-detection";
import { restoreRoofDrawingMedia, type RoofDrawingMedia } from "@/lib/roof-drawing-media";
import { drawingSchema, measureDrawing, type RoofDrawing } from "@/lib/roof-geometry";
import {
  AWAITING_PIPELINE_NOTE,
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
 * The shared finish core: the measurement-completion machinery
 * both the browser engine (src/lib/auto-finish.ts) and the
 * server-side finisher tick (src/lib/server-finisher.ts) run.
 *
 * The split exists because the two runners get their measurements
 * differently — the browser blocks on requestAnalysis (submit +
 * poll to completion in one call) while the tick submits on one
 * tick and polls on later ones — but everything after the payload
 * arrives is identical: convert it with the shared converter,
 * judge it with the shared refresh rules, save the drawing, build
 * the PDF and attach it. Those tails live here exactly once, so
 * the browser and server paths can never diverge on what a
 * finished report looks like. This module is Node-safe: no
 * window/document/canvas anywhere (the browser-only photo work is
 * the default collector below, which the server tick overrides).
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

export type ReportPhoto = {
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

export type FinishCoreDeps = {
  /** Supabase client the chains read and store through: the
   * browser client in the browser engine, the service-role client
   * in the server tick. Both expose the same query/storage API. */
  db: SupabaseClient<Database>;
  /** Bound saveRoofDrawing server function (browser) or the shared
   * save module wired to the service-role client (server tick). */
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
  /** Bound attachRoofOrderPdf server function (browser) or the
   * shared attach guard wired to the service-role client (tick). */
  attachPdf: (args: { data: { id: string; path: string; updated_at: string } }) => Promise<unknown>;
  /** Bound loadReportAerial server function (browser photo
   * collection). The server tick does not use it — its collector
   * fetches the aerial directly — so it is optional here. */
  loadAerial?:
    | ((args: {
        data: { latitude: number; longitude: number; halfExtentMeters?: number };
      }) => Promise<unknown>)
    | undefined;
  /** Bound recordReportRefresh server function (auto-refresh
   * bookkeeping). Optional: the finish chain never uses it, and
   * the refresh chain treats a missing binding as "bookkeeping
   * unavailable". */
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
   * refresh claim, migration 0087). Optional like recordRefresh. */
  claimRefresh?: ((args: { data: { id: string } }) => Promise<{ claimed: boolean }>) | undefined;
  /** Bound claimReportFinish server function (the cross-session
   * finish claim, migration 0091): the browser engine and the
   * server tick share it, first claim wins, the loser stands down
   * as "superseded". Optional like claimRefresh — a missing
   * binding means "claims unavailable" and the chain proceeds on
   * the attach reconciliation and revision unique index alone. */
  claimFinish?: ((args: { data: { id: string } }) => Promise<{ claimed: boolean }>) | undefined;
  /** Photo assembly for the report PDF. Defaults to the browser
   * collector (job photos via canvas, aerial via the server
   * function); the server tick supplies its own (storage bytes
   * only, aerial fetched directly). */
  collectPhotos?:
    | ((drawing: RoofDrawing, media: RoofDrawingMedia[]) => Promise<ReportPhoto[]>)
    | undefined;
  /** PNG bytes of the company logo for the report PDF. The browser
   * embeds the logo from the bundled webp through a canvas; the
   * server runtime has no canvas, so the tick passes PNG bytes
   * instead. Absent, the PDF falls back to its text header. */
  logoPng?: Uint8Array | undefined;
  /** The report's company identity + logo, resolved per order
   * (white-label sweep, Dec 14 2026): when supplied, its result
   * WINS over logoPng — the report carries the ORDER's company's
   * own name/phone and branding logo, never another company's.
   * The server finisher implements it from the company's records;
   * a runtime without it keeps the legacy logoPng behavior. */
  loadReportIdentity?:
    | ((companyId: string | null) => Promise<{
        name: string;
        phone: string | null;
        logoPng?: Uint8Array;
      }>)
    | undefined;
  onProgress?: ((update: AutoFinishProgress) => void) | undefined;
};

// A fresh report workspace starts from the gable preset, whose roof
// type is "Metal Roof"; a headless finish converts detected facets
// with the same type so the saved drawing matches what opening the
// report would have produced.
export const FRESH_WORKSPACE_ROOF_TYPE: RoofDrawing["roof_type"] = "Metal Roof";

/** How long a finish claim holds: 10 minutes — the same stall
 * window the browser engine uses (JOB_STALL_TIMEOUT_MS). A claim
 * left by a crashed session or a closed tab expires on this
 * interval, so a report can never be locked forever. */
export const FINISH_CLAIM_TTL_MS = 10 * 60 * 1000;

/** After this many terminal failures the server finisher stops
 * auto-retrying an order and leaves it loud-failed for the owner
 * to retry by hand from the report card. */
export const FINISH_MAX_FAILURES = 3;

/** How long after a terminal failure the tick waits before
 * retrying an order on its own. */
export const FINISH_RETRY_INTERVAL_MS = 10 * 60 * 1000;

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

/** The stale-version rejection attachRoofOrderPdf raises when the
 * order's updated_at has moved since the caller read it. The
 * finish chain treats it as a race to reconcile, not a failure. */
export const STALE_ATTACH_MESSAGE = "Reload the report request before attaching this PDF";

function isStaleAttachError(cause: unknown): boolean {
  return cause instanceof Error && cause.message.includes(STALE_ATTACH_MESSAGE);
}

/**
 * The drawing save's rejection when the database's unique index on
 * roof_drawings (parent_id, revision) (migration 0087) refuses the
 * insert: another session saved this exact revision first. It is a
 * race outcome, not a failure.
 */
export function isDrawingRevisionConflict(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  return (
    cause.message.includes("roof_drawings_parent_revision_unique") ||
    (cause.message.includes("23505") && cause.message.includes("duplicate key"))
  );
}

export type OrderState = {
  updated_at: string;
  file_path: string | null;
  status: string;
  drawing_id: string | null;
};

/** Re-read the order fields the finish decisions need. */
export async function readOrderState(
  db: SupabaseClient<Database>,
  orderId: string,
): Promise<OrderState> {
  const { data, error } = await db
    .from("roof_report_orders")
    .select("updated_at, file_path, status, drawing_id")
    .eq("id", orderId)
    .maybeSingle();
  if (error || !data) throw new Error("Could not refresh the roof report before attaching its PDF");
  return data as OrderState;
}

/** Load one saved drawing row by id. */
export async function readDrawingRow(
  db: SupabaseClient<Database>,
  drawingId: string,
): Promise<RoofDrawingRow | null> {
  const { data, error } = await db
    .from("roof_drawings")
    .select("*")
    .eq("id", drawingId)
    .maybeSingle();
  if (error || !data) return null;
  return data as RoofDrawingRow;
}

export function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw new Error("Automatic measurement was handed off before it finished.");
}

/** Assemble the report PDF photos exactly like the workspace export:
 * the drawing's stored job photos first, then a free aerial cover
 * photo fetched for the drawing's geographic origin when the job has
 * none. Imagery is best-effort and never blocks the report. */
export async function collectReportPhotos(
  deps: FinishCoreDeps,
  drawing: RoofDrawing,
  media: RoofDrawingMedia[],
): Promise<ReportPhoto[]> {
  const photos: ReportPhoto[] = [];
  for (const item of media) {
    const { data: blob, error: photoError } = await deps.db.storage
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
    if (deps.loadAerial) {
      try {
        const result = (await deps.loadAerial({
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

type AttachResult =
  | { kind: "attached"; path: string; previousPath: string | null }
  | { kind: "already"; path: string }
  | { kind: "superseded" };

const MAX_ATTACH_ROUNDS = 4;

/**
 * Attach the generated PDF, reconciling against fresh order reads
 * until the report's state settles — the convergence loop that
 * replaced #247's single retry. Every round re-reads the order and
 * decides from its CURRENT state, never from the caller's snapshot.
 * Only a report that is still unfinished, still on the same
 * drawing, and still moving after every round is a genuine failure.
 */
async function attachReportPdf(
  deps: FinishCoreDeps,
  order: RoofReportOrderRow,
  path: string,
  drawingId: string | null,
  startFilePath: string | null,
  signal: AbortSignal,
): Promise<AttachResult> {
  for (let round = 0; round < MAX_ATTACH_ROUNDS; round++) {
    throwIfAborted(signal);
    const state = await readOrderState(deps.db, order.id);
    if (state.file_path === path) {
      return { kind: "attached", path, previousPath: startFilePath };
    }
    const drawingMoved =
      state.drawing_id != null && drawingId != null && state.drawing_id !== drawingId;
    if (drawingMoved) {
      if (state.file_path && state.file_path !== startFilePath) {
        return { kind: "already", path: state.file_path };
      }
      return { kind: "superseded" };
    }
    if (state.file_path && state.file_path !== startFilePath) {
      return { kind: "already", path: state.file_path };
    }
    try {
      await deps.attachPdf({ data: { id: order.id, path, updated_at: state.updated_at } });
      return { kind: "attached", path, previousPath: state.file_path ?? startFilePath };
    } catch (cause) {
      if (!isStaleAttachError(cause)) throw cause;
      // The version moved under the attach; loop and reconcile
      // against the fresh state instead of giving up.
    }
  }
  const final = await readOrderState(deps.db, order.id);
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
 * was generated from. A superseded file from before this chain is
 * removed once the new PDF is attached, so storage never keeps
 * orphaned report PDFs; this chain's own upload is removed
 * whenever it does not land.
 */
export async function generateAndAttachReportPdf(
  deps: FinishCoreDeps,
  order: RoofReportOrderRow,
  drawing: RoofDrawing,
  media: RoofDrawingMedia[],
  title: string,
  customerName: string,
  drawingId: string | null,
  startFilePath: string | null,
  signal: AbortSignal,
): Promise<{ filePath: string } | { superseded: true }> {
  const collect =
    deps.collectPhotos ??
    ((d: RoofDrawing, m: RoofDrawingMedia[]) => collectReportPhotos(deps, d, m));
  const photos = await collect(drawing, media);
  const { roofDrawingPdf } = await import("@/lib/roof-drawing-pdf");
  // White-label (Dec 14 2026): the report identity comes from the
  // ORDER's company when the runtime can resolve it; its logo wins
  // over the static logoPng dep.
  const reportIdentity = deps.loadReportIdentity
    ? await deps.loadReportIdentity(order.company_id ?? null).catch(() => null)
    : null;
  const bytes = await roofDrawingPdf(
    title,
    drawing,
    order.title || customerName,
    order.address,
    photos,
    { phone: order.customer_phone ?? "", email: order.customer_email ?? "" },
    // Same generator defaults the workspace export used (RoofSnap
    // Classic theme, medium logo).
    {
      theme: "roofsnap",
      logoScale: 1,
      ...(reportIdentity
        ? {
            company: { name: reportIdentity.name, phone: reportIdentity.phone },
            ...(reportIdentity.logoPng ? { logoPng: reportIdentity.logoPng } : {}),
          }
        : deps.logoPng
          ? { logoPng: deps.logoPng }
          : {}),
    },
  );
  throwIfAborted(signal);
  // The file name versions the PDF to the drawing it was built
  // from (<drawingId>-<uuid>.pdf), so the reports list and the
  // engine can tell a current PDF from a stale one from the row
  // alone — see src/lib/roof-report-pdf.ts. The random suffix keeps
  // every upload on a unique object path.
  const path = `roof-report/${order.id}/${reportPdfFileName(drawingId)}`;
  const removeOwnUpload = () =>
    deps.db.storage
      .from("roofing-proposals")
      .remove([path])
      .then(undefined, () => undefined);
  try {
    const { error: uploadError } = await deps.db.storage
      .from("roofing-proposals")
      .upload(path, new Blob([Uint8Array.from(bytes)], { type: "application/pdf" }), {
        contentType: "application/pdf",
      });
    if (uploadError) throw uploadError;
    const result = await attachReportPdf(deps, order, path, drawingId, startFilePath, signal);
    if (result.kind === "attached") {
      if (result.previousPath && result.previousPath !== path) {
        await deps.db.storage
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

/** The converter's outcome for one detection payload: a drawing
 * the CRM can save, or an honest "unmeasurable" (no usable facets
 * in the payload). The candidates/error outcomes of a failed job
 * are decided by the caller from the job status, not here. */
export type ConvertedAnalysis =
  | { kind: "drawing"; drawing: RoofDrawing }
  | { kind: "unmeasurable"; message: string };

/** Drop the advisory scope-review blocks (the main roof's and
 * every structure's) from a raw payload. Returns the original
 * reference when there was nothing to strip. */
function stripScopeReviewBlocks(body: unknown): unknown {
  if (!body || typeof body !== "object") return body;
  const stripRoof = (roof: unknown): unknown => {
    if (!roof || typeof roof !== "object" || !("scope_review" in roof)) return roof;
    return { ...(roof as Record<string, unknown>), scope_review: null };
  };
  const root = body as Record<string, unknown>;
  let changed = false;
  const next: Record<string, unknown> = { ...root };
  if ("roof" in root) {
    const stripped = stripRoof(root["roof"]);
    if (stripped !== root["roof"]) {
      next["roof"] = stripped;
      changed = true;
    }
  }
  if (Array.isArray(root["structures"])) {
    next["structures"] = (root["structures"] as unknown[]).map((structure) => {
      if (!structure || typeof structure !== "object" || !("roof" in structure)) return structure;
      const record = structure as Record<string, unknown>;
      const stripped = stripRoof(record["roof"]);
      if (stripped === record["roof"]) return structure;
      changed = true;
      return { ...record, roof: stripped };
    });
  }
  return changed ? next : body;
}

/**
 * Parse a detection payload for conversion. The first pass is the
 * strict schema. If it fails, one retry runs with the advisory
 * scope-review blocks stripped: scope review is a human-judgement
 * footnote, not geometry, so a payload whose only defect sits
 * there still converts — the finished measurement degrades (the
 * drawing simply carries no scope-review flag) instead of
 * vanishing. Only when the stripped payload still fails is the
 * payload genuinely unreadable, and the original schema error
 * throws: a core-geometry failure, which the callers route to
 * their loud-failure paths.
 */
function parseDetectionResponse(body: unknown): RoofDetectionResponse {
  const first = roofDetectionResponseSchema.safeParse(body);
  if (first.success) return first.data;
  const stripped = stripScopeReviewBlocks(body);
  if (stripped !== body) {
    const second = roofDetectionResponseSchema.safeParse(stripped);
    if (second.success) return second.data;
  }
  return roofDetectionResponseSchema.parse(body);
}

/**
 * Convert one detection-service payload into the CRM drawing —
 * byte-for-byte the workspace's apply step (see measureOrderDrawing
 * in src/lib/auto-finish.ts, which calls this): detached
 * structures ride inside the main drawing, each converted through
 * the shared converter with failures skipped individually, and the
 * result is validated before it is saved. No geometry rule lives
 * anywhere else — this is the one converter.
 */
export function convertAnalysisResult(body: unknown): ConvertedAnalysis {
  const result = parseDetectionResponse(body);
  if (result.status !== "lidar_facets" || result.roof.facets.length === 0) {
    return {
      kind: "unmeasurable",
      message:
        result.fallback.message ??
        "Public LiDAR data could not measure this roof, so there is nothing to save automatically.",
    };
  }
  const detachedStructures: {
    label: string;
    candidate_id: string | null;
    drawing: RoofDrawing;
  }[] = [];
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

/** Re-read the order fields the refresh decisions and the
 * bookkeeping writes need, refresh columns included. The columns
 * postdate the generated Supabase types (migration 0072), so the
 * row is read as a record and narrowed through refreshFieldsOf. */
export async function readRefreshOrderState(
  db: SupabaseClient<Database>,
  orderId: string,
): Promise<OrderState & ReportRefreshFields> {
  const { data, error } = await db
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

/** The shared refresh bookkeeping: how an order's row is written
 * from the chain (via the recordReportRefresh server function) so
 * the card can show the state. Best-effort by design: a failed
 * write never fails the refresh itself — the report is untouched
 * either way, and the sweep re-derives its plan from the stored
 * state on a later pass. Merges the patch over a fresh read so
 * the server function's version guard passes. */
export async function writeReportRefreshBookkeeping(
  recordRefresh: FinishCoreDeps["recordRefresh"],
  db: SupabaseClient<Database>,
  orderId: string,
  patch: Partial<ReportRefreshFields>,
): Promise<void> {
  if (!recordRefresh) return;
  try {
    const state = await readRefreshOrderState(db, orderId);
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

/**
 * Finish an order from a converted drawing: save the drawing as
 * the next revision of the order's current one (a revision
 * conflict means another session already saved it), resolve the
 * saved drawing's id (the save's return carries it; a fresh read
 * is the fallback), then generate and attach the report PDF. No
 * job photos exist for a fresh measurement, so the save and the
 * PDF both carry empty media — the PDF's aerial cover comes from
 * the collector. Returns the PDF path the report carries, or
 * "superseded" when another session finished first.
 */
export async function completeFinishWithDrawing(
  deps: FinishCoreDeps,
  input: { order: RoofReportOrderRow; drawing: RoofDrawing; customerName: string },
  signal: AbortSignal,
): Promise<{ filePath: string } | { superseded: true }> {
  const { order, drawing, customerName } = input;
  const title = order.title?.trim() ? order.title : "Roof measurement report";
  // A hand-off (the workspace opened, a claim landed) aborts the
  // signal; honor it between phases, not just during the service
  // measurement, so a handed-off chain stops writing promptly.
  throwIfAborted(signal);
  deps.onProgress?.({ phase: "saving" });
  let savedDrawingId: string | null = null;
  try {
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
    savedDrawingId = saved?.id ?? null;
  } catch (cause) {
    if (!isDrawingRevisionConflict(cause)) throw cause;
    // Another session saved this exact revision first. The
    // re-read below picks up its drawing and this chain attaches
    // the PDF for it — the same report the other session is
    // finishing, so this chain's later attach can only converge.
  }
  throwIfAborted(signal);
  if (!savedDrawingId) {
    try {
      savedDrawingId = (await readOrderState(deps.db, order.id)).drawing_id;
    } catch {
      savedDrawingId = null;
    }
  }
  if (!savedDrawingId) {
    throw new Error("The drawing was saved but the report did not pick it up yet.");
  }
  deps.onProgress?.({ phase: "building-pdf" });
  const pdf = await generateAndAttachReportPdf(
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
  if ("superseded" in pdf) return { superseded: true };
  return { filePath: pdf.filePath };
}

/**
 * The "drawing already saved" finish path: regenerate the report
 * PDF for an order whose drawing exists (a refresh chain left the
 * drawing saved but the PDF unattached, or the workspace asked to
 * redraw). The report's job photos travel with the drawing row's
 * stored media. Returns the PDF the report carries, or
 * "superseded" when a newer drawing replaced the one this PDF was
 * built from.
 */
export async function attachPdfForDrawing(
  deps: FinishCoreDeps,
  input: { order: RoofReportOrderRow; drawingRow: RoofDrawingRow; customerName: string },
  signal: AbortSignal,
): Promise<{ filePath: string } | { superseded: true }> {
  const { order, drawingRow, customerName } = input;
  const title = order.title?.trim() ? order.title : "Roof measurement report";
  const drawing = drawingSchema.parse(drawingRow.geometry);
  deps.onProgress?.({ phase: "building-pdf" });
  const pdf = await generateAndAttachReportPdf(
    deps,
    order,
    drawing,
    restoreRoofDrawingMedia(drawingRow.media),
    title,
    customerName,
    drawingRow.id,
    order.file_path,
    signal,
  );
  if ("superseded" in pdf) return { superseded: true };
  return { filePath: pdf.filePath };
}

export type ReportRefreshOutcome =
  | { kind: "done"; filePath?: string }
  | { kind: "verified" }
  | { kind: "kept"; message: string }
  | { kind: "superseded" }
  | { kind: "error"; message: string };

/**
 * Complete a refresh lane from a converted candidate drawing, the
 * same way the browser engine does: re-stamp the candidate's
 * origin so the revision chain records that it came from an
 * automatic refresh, judge it against the stored drawing with the
 * shared refresh rules (evaluateRemeasure), then either mark the
 * report verified (same drawing), mark it kept (the fresh fit was
 * not better), write a totals-only update (only the edge totals
 * changed — the stored planes stay verbatim), or accept the new
 * drawing and save it — and in every lane the report PDF and the
 * card-visible refresh bookkeeping end up written. Owner-edited /
 * reviewed drawings are never touched: the caller runs
 * isOwnerAuthoritative before measuring, and the totals lane only
 * ever rewrites numbers on the stored planes.
 */
export async function completeRefreshWithDrawing(
  deps: FinishCoreDeps,
  input: {
    order: RoofReportOrderRow;
    drawingRow: RoofDrawingRow | null;
    storedDrawing: RoofDrawing;
    candidateDrawing: RoofDrawing;
    customerName: string;
  },
  signal: AbortSignal,
): Promise<ReportRefreshOutcome> {
  const { order, drawingRow, storedDrawing, customerName } = input;
  const title = order.title?.trim() ? order.title : "Roof measurement report";
  const attemptedAt = new Date().toISOString();
  const bookkeep = (patch: Partial<ReportRefreshFields>) =>
    writeReportRefreshBookkeeping(deps.recordRefresh, deps.db, order.id, patch);

  const candidateDrawing: RoofDrawing = {
    ...input.candidateDrawing,
    pipeline: input.candidateDrawing.pipeline
      ? { ...input.candidateDrawing.pipeline, origin: "pipeline_refresh" as const }
      : { version: MEASUREMENT_PIPELINE_VERSION, origin: "pipeline_refresh" as const },
  };
  const storedFacts = drawingFacts(storedDrawing);
  const candidateFacts = drawingFacts(candidateDrawing);
  const verdict = evaluateRemeasure(storedFacts, candidateFacts);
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

  // "totals": the fresh fit is the same roof, but its 5j totals
  // moved — the stored drawing's geometry is kept verbatim and
  // only the totals/classes move (totalsOnlyUpdate). "accept": the
  // candidate is a genuine improvement. The revision, PDF
  // regeneration and bookkeeping are exactly the accept path's, so
  // the two verdicts share the tail below — a totals update
  // happens exactly once per report, like any other refresh.
  const drawingToSave =
    verdict === "totals" ? totalsOnlyUpdate(storedDrawing, candidateDrawing) : candidateDrawing;
  if (!drawingRow) {
    await bookkeep({
      refresh_state: "current",
      refresh_note: null,
      refresh_generation: REPORT_PIPELINE_GENERATION,
      refresh_measurement_version: MEASUREMENT_PIPELINE_VERSION,
      refresh_attempted_at: attemptedAt,
    });
    return { kind: "done" };
  }
  throwIfAborted(signal);
  deps.onProgress?.({ phase: "saving" });
  const media = restoreRoofDrawingMedia(drawingRow.media);
  let savedDrawingId: string | null = null;
  try {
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
    savedDrawingId = saved?.id ?? null;
  } catch (cause) {
    if (isDrawingRevisionConflict(cause)) return { kind: "superseded" };
    throw cause;
  }
  throwIfAborted(signal);
  if (!savedDrawingId) {
    try {
      savedDrawingId = (await readOrderState(deps.db, order.id)).drawing_id;
    } catch {
      savedDrawingId = null;
    }
  }
  if (!savedDrawingId) {
    throw new Error("The replacement drawing was saved but the report did not pick it up yet.");
  }
  deps.onProgress?.({ phase: "building-pdf" });
  const pdf = await generateAndAttachReportPdf(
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
  if ("superseded" in pdf) return { kind: "superseded" };
  await bookkeep({
    refresh_state: "current",
    refresh_note: null,
    refresh_generation: REPORT_PIPELINE_GENERATION,
    refresh_measurement_version: MEASUREMENT_PIPELINE_VERSION,
    refresh_attempted_at: attemptedAt,
  });
  return { kind: "done", filePath: pdf.filePath };
}

/** Re-exported for the browser engine's refresh lane: whether the
 * stored drawing is the one the refresh rules protect from
 * overwriting (owner-edited or reviewed). */
export { AWAITING_PIPELINE_NOTE, isOwnerAuthoritative };
export type { RefreshState };
