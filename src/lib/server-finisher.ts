import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { fetchReportAerialImage } from "@/lib/report-aerial.server";
import { roofCoverFraming } from "@/lib/aerial-photo";
import {
  AWAITING_PIPELINE_NOTE,
  FINISH_CLAIM_TTL_MS,
  FINISH_MAX_FAILURES,
  FINISH_RETRY_INTERVAL_MS,
  attachPdfForDrawing,
  completeFinishWithDrawing,
  completeRefreshWithDrawing,
  convertAnalysisResult,
  type ConvertedAnalysis,
  isOwnerAuthoritative,
  readDrawingRow,
  readOrderState,
  writeReportRefreshBookkeeping,
  type FinishCoreDeps,
  type ReportPhoto,
  type RoofDrawingRow,
  type RoofReportOrderRow,
} from "@/lib/finish-core";
import {
  candidatesFromDetail,
  friendlyMeasurementError,
  JOB_STALL_TIMEOUT_MS,
  JOB_TOTAL_BUDGET_MS,
  MAX_JOB_RESUBMITS,
  messageFromDetail,
  pollAnalysisJob,
  roofDetectionApiBase,
  submitAnalysisJob,
  verifyPinOnBuilding,
} from "@/lib/roof-analysis";
import { loadCompanyIdentity, type CompanyIdentityDb } from "@/lib/company-identity";
import { runGoogleReferee } from "@/lib/google-referee.server";
import { parseIncludeOutbuilding, parseMeasurementPin } from "@/lib/roof-order-notes";
import { drawingSchema, type RoofDrawing } from "@/lib/roof-geometry";
import { restoreRoofDrawingMedia } from "@/lib/roof-drawing-media";
import { saveReportDrawingRecord } from "@/lib/roof-drawing-save.server";
import {
  KEPT_OWNER_EDITED_NOTE,
  MEASUREMENT_PIPELINE_VERSION,
  REFRESH_RETRY_INTERVAL_MS,
  REPORT_PIPELINE_GENERATION,
  planReportRefresh,
  type ReportRefreshFields,
} from "@/lib/report-refresh";
import { STALE_ATTACH_ERROR } from "@/lib/roof-order-write.server";

/**
 * The server-side measurement finisher tick (Fredy, 2026-12-05
 * 15:01 EST: measurements must ALWAYS complete automatically,
 * never depend on the user's app session, never leave a roofer
 * doing it by hand).
 *
 * Why this exists: the whole finish chain lived in the browser
 * (useAutoFinishReports mounted in CrmShell). When the app
 * session is closed, wedged, or its queries stall, a created order
 * sits at status=requested forever, silently — no submission, no
 * error, no retry. Order ca80cc8d (18100 SW 139th Ct, 2026-12-05)
 * was created at 13:30 EST with an empty provider_reference and a
 * frozen updated_at: the browser never submitted the job, while
 * the detection service was proven healthy (a direct job for that
 * address completed in 144s).
 *
 * How it runs: a pg_cron job (`roof-finisher-tick`, every minute)
 * POSTs the Lovable app's /api/roof-finisher route with the
 * finisher secret (migration 0091: roof_finisher_settings, readable
 * only by service_role/postgres). The route runs one tick: up to 3
 * unfinished orders serially, plus 1 finished report's refresh.
 * Each tick does only short work — one submit or poll per order,
 * plus the save/PDF steps when a job completes — and a measurement
 * spans many ticks through durable state on the order row
 * (provider_reference holds the service job id, finish_state the
 * progress/failure machine). No long requests, no floating
 * promises. A tick that has already spent its work budget stops
 * starting new orders; the rest wait for the next minute's tick.
 *
 * The tick never forks the geometry rules: conversion, the refresh
 * judge, the drawing save and the PDF all run through the shared
 * finish core (src/lib/finish-core.ts) — the same code the browser
 * engine runs. Owner protection is identical: an owner-edited or
 * reviewed drawing is never overwritten, and the refresh lanes
 * (totals/accept/kept-owner) behave the same. The browser engine
 * and the tick share the finish claim (migration 0091), first
 * claim wins, the loser stands down quietly.
 */

// One tick stops starting new orders after this long, so the
// pg_cron HTTP call (timeout 120s) and the server route always
// return promptly; unfinished orders wait for the next tick.
export const TICK_WORK_BUDGET_MS = 45 * 1000;
// How many unfinished orders one tick works on, serially.
export const TICK_FINISH_LIMIT = 3;
// How many finished reports one tick plans/refreshes.
export const TICK_REFRESH_LIMIT = 1;

/** Durable finish-machine state on the order row (finish_state,
 * migration 0091). provider_reference holds the service job id. */
export type FinishState = {
  resubmits?: number;
  progress_key?: string | null;
  progress_at?: string | null;
  job_started_at?: string | null;
  failures?: number;
  failure_at?: string | null;
  submit_failed_at?: string | null;
  lane?: "finish" | "refresh";
  waiting_pick?: boolean;
  pick_job_id?: string | null;
  /** When the building pick was requested (ISO time): the wait
   * expires after PICK_WAIT_MS, so a pick abandoned in a closed
   * tab does not park the report forever — the tick resubmits and
   * the candidates note comes back. */
  pick_at?: string | null;
};

/** How long the tick waits for a human building pick before it
 * resubmits and asks again. */
export const PICK_WAIT_MS = 60 * 60 * 1000;

export function parseFinishState(value: unknown): FinishState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const v = value as Record<string, unknown>;
  return {
    ...(typeof v["resubmits"] === "number" ? { resubmits: v["resubmits"] } : {}),
    ...(typeof v["progress_key"] === "string" ? { progress_key: v["progress_key"] } : {}),
    ...(typeof v["progress_at"] === "string" ? { progress_at: v["progress_at"] } : {}),
    ...(typeof v["job_started_at"] === "string" ? { job_started_at: v["job_started_at"] } : {}),
    ...(typeof v["failures"] === "number" ? { failures: v["failures"] } : {}),
    ...(typeof v["failure_at"] === "string" ? { failure_at: v["failure_at"] } : {}),
    ...(typeof v["submit_failed_at"] === "string"
      ? { submit_failed_at: v["submit_failed_at"] }
      : {}),
    ...(v["lane"] === "finish" || v["lane"] === "refresh" ? { lane: v["lane"] } : {}),
    ...(v["waiting_pick"] === true ? { waiting_pick: true } : {}),
    ...(typeof v["pick_job_id"] === "string" ? { pick_job_id: v["pick_job_id"] } : {}),
    ...(typeof v["pick_at"] === "string" ? { pick_at: v["pick_at"] } : {}),
  };
}

/** An order row with the finisher columns migration 0091 / 0072 /
 * 0087 added (the generated client types predate them, so rows are
 * read as records and narrowed here). */
export type FinisherOrderRow = RoofReportOrderRow & {
  finish_claimed_at: string | null;
  finish_state: unknown;
  refresh_state: string | null;
  refresh_note: string | null;
  refresh_attempted_at: string | null;
  refresh_measurement_version: number | null;
  refresh_claimed_at: string | null;
  refresh_generation: number | null;
};

const FINISHER_ORDER_COLUMNS =
  "id,company_id,property_id,customer_id,title,address,notes,status,provider,provider_reference,drawing_id,file_path,customer_phone,customer_email,created_at,updated_at,finish_claimed_at,finish_state,refresh_state,refresh_note,refresh_attempted_at,refresh_measurement_version,refresh_claimed_at,refresh_generation";

function narrowFinisherOrder(row: Record<string, unknown>): FinisherOrderRow {
  return {
    ...(row as unknown as RoofReportOrderRow),
    finish_claimed_at: (row["finish_claimed_at"] as string | null) ?? null,
    finish_state: row["finish_state"] ?? {},
    refresh_state: (row["refresh_state"] as string | null) ?? null,
    refresh_note: (row["refresh_note"] as string | null) ?? null,
    refresh_attempted_at: (row["refresh_attempted_at"] as string | null) ?? null,
    refresh_measurement_version:
      typeof row["refresh_measurement_version"] === "number"
        ? row["refresh_measurement_version"]
        : null,
    refresh_claimed_at: (row["refresh_claimed_at"] as string | null) ?? null,
    refresh_generation:
      typeof row["refresh_generation"] === "number" ? row["refresh_generation"] : null,
  };
}

export type FinisherTickSummary = {
  finished: string[];
  refreshed: string[];
  redrawn: string[];
  failed: { id: string; message: string }[];
  pending: string[];
  skipped: { id: string; reason: string }[];
  /** Google referee verdicts stored this tick (migration 0099) —
   * the monthly call count itself lives in roof_referee_usage,
   * and the cron's request log shows these per order. */
  referee: { id: string; verdict: string }[];
  durationMs: number;
};

export type FinisherTickOptions = {
  /** Service-role client; defaults to the server's supabaseAdmin. */
  db?: SupabaseClient<Database>;
  /** Detection service base; defaults to roofDetectionApiBase(). */
  base?: string;
  /** Clock, for tests. */
  now?: () => number;
  /** Abort signal for the tick (never aborted by the route). */
  signal?: AbortSignal;
  maxFinish?: number;
};

type TickContext = {
  db: SupabaseClient<Database>;
  base: string;
  nowMs: number;
  startedAt: number;
  signal: AbortSignal;
  summary: FinisherTickSummary;
};

function tickExpired(ctx: TickContext): boolean {
  return Date.now() - ctx.startedAt > TICK_WORK_BUDGET_MS;
}

/** Service-role update of the finisher columns on one order row.
 * The generated client types predate finish_state /
 * finish_claimed_at, so the patch is cast to the generated shape
 * (the same pattern as the 0072 bookkeeping columns). */
async function updateFinisherOrder(
  db: SupabaseClient<Database>,
  orderId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const { error } = await db
    .from("roof_report_orders")
    .update(patch as unknown as Database["public"]["Tables"]["roof_report_orders"]["Update"])
    .eq("id", orderId);
  if (error) throw new Error(`Could not update the report order: ${error.message}`);
}

async function readFinisherOrder(
  db: SupabaseClient<Database>,
  orderId: string,
): Promise<FinisherOrderRow | null> {
  const { data, error } = await db
    .from("roof_report_orders")
    .select(FINISHER_ORDER_COLUMNS)
    .eq("id", orderId)
    .maybeSingle();
  if (error || !data) return null;
  return narrowFinisherOrder(data as unknown as Record<string, unknown>);
}

/** The finish claim as a direct service-role conditional update —
 * the same predicate claimReportFinish runs (migration 0091):
 * the claim lands only when no fresh claim exists, so exactly one
 * runner (browser engine or tick) wins it. */
async function claimFinishOrder(db: SupabaseClient<Database>, orderId: string): Promise<boolean> {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - FINISH_CLAIM_TTL_MS).toISOString();
  const patch = {
    finish_claimed_at: now.toISOString(),
  } as unknown as Database["public"]["Tables"]["roof_report_orders"]["Update"];
  const { data, error } = await db
    .from("roof_report_orders")
    .update(patch)
    .eq("id", orderId)
    .or(`finish_claimed_at.is.null,finish_claimed_at.lte.${staleBefore}`)
    .select("id")
    .maybeSingle();
  if (error) return false;
  return !!data;
}

/** The refresh claim as a direct service-role conditional update —
 * the same predicate claimReportRefresh runs (migration 0087). */
async function claimRefreshOrder(db: SupabaseClient<Database>, orderId: string): Promise<boolean> {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - REFRESH_RETRY_INTERVAL_MS).toISOString();
  const patch = {
    refresh_claimed_at: now.toISOString(),
  } as unknown as Database["public"]["Tables"]["roof_report_orders"]["Update"];
  const { data, error } = await db
    .from("roof_report_orders")
    .update(patch)
    .eq("id", orderId)
    .or(`refresh_claimed_at.is.null,refresh_claimed_at.lte.${staleBefore}`)
    .select("id")
    .maybeSingle();
  if (error) return false;
  return !!data;
}

/**
 * Claim the finish lock, or resume the tick's own in-flight work:
 * a claim that fails is only a stand-down when another runner
 * holds it. The browser engine never writes finish_state progress,
 * so a fresh claim plus the tick's own recent progress (or, for a
 * refresh just reset, the tick's lane marker with no job yet)
 * proves the claim is the tick's own from a previous minute —
 * a measurement spans many ticks, and the tick must be able to
 * continue its own run past its claim's TTL.
 */
async function claimFinishOrderOrResume(
  db: SupabaseClient<Database>,
  order: FinisherOrderRow,
  nowMs: number,
): Promise<boolean> {
  if (await claimFinishOrder(db, order.id)) return true;
  const state = parseFinishState(order.finish_state);
  if (!state.progress_key) return false;
  const at = state.progress_at ? Date.parse(state.progress_at) : NaN;
  return Number.isFinite(at) && nowMs - at < FINISH_CLAIM_TTL_MS;
}

/**
 * Whether the tick's own refresh is in flight on this order:
 * the tick's lane marker plus its own recent progress, or the
 * lane reset one tick ago (no job yet — the browser never clears
 * provider_reference, so an empty job id with the tick's lane
 * marker can only be the tick's own). The browser engine never
 * writes finish_state, so neither condition can be the browser's.
 */
function isOwnRefreshInFlight(order: FinisherOrderRow, nowMs: number): boolean {
  const state = parseFinishState(order.finish_state);
  if (state.lane !== "refresh") return false;
  const at = state.progress_at ? Date.parse(state.progress_at) : NaN;
  if (Number.isFinite(at) && nowMs - at < FINISH_CLAIM_TTL_MS) return true;
  return !state.progress_key && !order.provider_reference;
}

async function claimRefreshOrderOrResume(
  db: SupabaseClient<Database>,
  order: FinisherOrderRow,
  nowMs: number,
): Promise<boolean> {
  if (await claimRefreshOrder(db, order.id)) return true;
  return isOwnRefreshInFlight(order, nowMs);
}

/** The recordReportRefresh write as a direct service-role update —
 * the same version-guarded update on only the refresh bookkeeping
 * columns. The tick is the system, so there is no user membership
 * to gate on; the row was selected by the tick itself. */
async function tickRecordRefresh(
  db: SupabaseClient<Database>,
  args: {
    data: {
      id: string;
      updated_at: string;
      refresh_generation: number;
      refresh_measurement_version: number;
      refresh_state: ReportRefreshFields["refresh_state"];
      refresh_note: string | null;
      refresh_attempted_at: string | null;
    };
  },
): Promise<unknown> {
  const patch = {
    refresh_generation: args.data.refresh_generation,
    refresh_measurement_version: args.data.refresh_measurement_version,
    refresh_state: args.data.refresh_state,
    refresh_note: args.data.refresh_note,
    refresh_attempted_at: args.data.refresh_attempted_at,
  } as unknown as Database["public"]["Tables"]["roof_report_orders"]["Update"];
  const { data: saved, error } = await db
    .from("roof_report_orders")
    .update(patch)
    .eq("id", args.data.id)
    .eq("updated_at", args.data.updated_at)
    .select("id")
    .maybeSingle();
  if (error || !saved) throw new Error("This report changed. Reload it before saving again");
  return saved;
}

/** The attach step as a direct service-role update — the same
 * checks attachRoofOrderPdfGuarded runs (path shape, PDF exists in
 * storage, version guard, never a cancelled report), with the
 * tick's service-role reads in place of the authenticated proof
 * read: the tick selected this order itself, so there is no user
 * to gate on and no other tenant's row can reach here. The update
 * sets status "received" exactly like the guard's write. */
async function tickAttachPdf(
  db: SupabaseClient<Database>,
  args: {
    data: { id: string; path: string; updated_at: string };
  },
): Promise<unknown> {
  const { data } = args;
  if (
    !data.path.startsWith(`roof-report/${data.id}/`) ||
    !/^roof-report\/[a-f0-9-]+\/[a-f0-9-]+\.pdf$/.test(data.path)
  )
    throw new Error("Invalid report file");
  const name = data.path.split("/").at(-1);
  if (!name) throw new Error("Invalid report file");
  const { data: files, error: listError } = await db.storage
    .from("roofing-proposals")
    .list(`roof-report/${data.id}`, { search: name });
  if (listError || !files?.some((f) => f.name === name))
    throw new Error("Upload the report PDF first");
  const { data: report, error: readError } = await db
    .from("roof_report_orders")
    .select("updated_at,status,file_path")
    .eq("id", data.id)
    .maybeSingle();
  if (readError || !report) throw new Error(STALE_ATTACH_ERROR);
  if (report.status === "cancelled") throw new Error(STALE_ATTACH_ERROR);
  if (report.updated_at !== data.updated_at) throw new Error(STALE_ATTACH_ERROR);
  const { data: saved, error } = await db
    .from("roof_report_orders")
    .update({ file_path: data.path, status: "received", reviewed_at: null })
    .eq("id", data.id)
    .eq("updated_at", report.updated_at)
    .neq("status", "cancelled")
    .select("id")
    .maybeSingle();
  if (error) throw new Error("Could not attach the report PDF");
  if (!saved) throw new Error(STALE_ATTACH_ERROR);
  return { id: data.id };
}

/** Assemble the report PDF photos server-side: the drawing's
 * stored job photos from storage, then a free aerial cover photo
 * fetched for the drawing's geographic origin when the job has
 * none. There is no canvas server-side, so only JPEG/PNG bytes
 * are kept (sniffed by magic bytes — webp/HEIC are skipped);
 * imagery is best-effort and never blocks the report. */
export async function collectServerReportPhotos(
  db: SupabaseClient<Database>,
  drawing: RoofDrawing,
  media: ReturnType<typeof restoreRoofDrawingMedia>,
): Promise<ReportPhoto[]> {
  const photos: ReportPhoto[] = [];
  for (const item of media) {
    const { data: blob, error } = await db.storage.from("roof-job-photos").download(item.path);
    if (error || !blob) continue;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const mime = sniffImageMime(bytes, blob.type);
    if (!mime) continue;
    photos.push({
      bytes,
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
    const aerial = await fetchReportAerialImage(
      coverLatitude,
      coverLongitude,
      fetch,
      framing?.halfExtentMeters,
    );
    if ("imageBase64" in aerial && aerial.imageBase64) {
      const binary = atob(aerial.imageBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      photos.unshift({
        bytes,
        mime: "image/jpeg",
        category: "aerial",
        name: `Aerial photo (${aerial.source})`,
        source: aerial.source,
        latitude: aerial.latitude,
        longitude: aerial.longitude,
        ...(framing?.halfExtentMeters ? { halfExtentMeters: framing.halfExtentMeters } : {}),
      });
    }
  }
  return photos;
}

/** JPEG (FF D8 FF) or PNG (89 50 4E 47) by magic bytes; null for
 * anything else (webp, HEIC) — no canvas exists server-side to
 * convert them, so those photos are skipped, not failed on. */
function sniffImageMime(bytes: Uint8Array, fallback: string): "image/jpeg" | "image/png" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  )
    return "image/png";
  if (fallback === "image/jpeg" || fallback === "image/png") return fallback;
  return null;
}

/** The shared finish-core deps for one order, wired to the
 * service-role client. The save runs through the shared save
 * module (the same code the browser's saveRoofDrawing handler
 * runs); the attach and refresh writes are the tick's direct
 * service-role equivalents above. */
function coreDepsForOrder(ctx: TickContext, order: FinisherOrderRow): FinishCoreDeps {
  const db = ctx.db;
  return {
    db,
    saveDrawing: async ({ data }) => {
      const { id } = await saveReportDrawingRecord(
        {
          getParent: async (parentId) => {
            const { data: parent, error } = await db
              .from("roof_drawings")
              .select("revision,property_id")
              .eq("id", parentId)
              .single();
            if (error)
              throw new Error(`Could not load the previous drawing revision: ${error.message}`);
            return parent;
          },
          getReport: async (reportId) => {
            const { data: report, error } = await db
              .from("roof_report_orders")
              .select("property_id")
              .eq("id", reportId)
              .single();
            if (error) throw new Error(`Could not load the linked roof report: ${error.message}`);
            return report;
          },
          insertDrawing: async (row) => {
            const { data: inserted, error } = await db
              .from("roof_drawings")
              .insert(row)
              .select("id")
              .single();
            if (error) {
              const code = error.code ? ` (code ${error.code})` : "";
              throw new Error(
                `Database rejected the roof drawing/report save: ${error.message}${code}`,
              );
            }
            return inserted;
          },
          updateOrder: async (input) => {
            const { data: saved, error } = await db
              .from("roof_report_orders")
              .update({
                drawing_id: input.drawing_id,
                title: input.title,
                measurements: input.measurements,
                notes: input.notes,
                status: input.status,
                reviewed_at: input.reviewed_at,
              })
              .eq("id", input.id)
              .eq("company_id", input.company_id)
              .select("id")
              .maybeSingle();
            if (error) return false;
            return !!saved;
          },
          deleteDrawing: async (drawingId) => {
            await db.from("roof_drawings").delete().eq("id", drawingId);
          },
        },
        {
          companyId: order.company_id,
          propertyId: data.property_id,
          title: data.title,
          geometry: data.geometry,
          parentId: data.parent_id,
          media: data.media,
          reportId: data.report_order_id,
        },
      );
      return { id };
    },
    attachPdf: (args) => tickAttachPdf(db, args),
    recordRefresh: (args) => tickRecordRefresh(db, args),
    claimRefresh: async (args) => ({ claimed: await claimRefreshOrder(db, args.data.id) }),
    claimFinish: async (args) => ({ claimed: await claimFinishOrder(db, args.data.id) }),
    collectPhotos: (drawing, media) => collectServerReportPhotos(db, drawing, media),
    // White-label (Dec 14 2026): the report identity is the ORDER's
    // company's own — its name and profile phone, plus its branding
    // logo downloaded from the private branding bucket when it has
    // uploaded one. The previous build stamped the platform
    // operator's canonical logo bytes on every company's report.
    // Every failure degrades to identity-without-logo, never to
    // another company's branding.
    loadReportIdentity: async (companyId) => {
      const identity = await loadCompanyIdentity(db as unknown as CompanyIdentityDb, companyId);
      let logoPng: Uint8Array | undefined;
      if (companyId) {
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const { data: branding } = await (db as any)
            .from("crm_company_branding")
            .select("logo_path")
            .eq("company_id", companyId)
            .maybeSingle();
          const logoPath = (branding as { logo_path?: string | null } | null)?.logo_path;
          if (logoPath) {
            const { data: blob, error: downloadError } = await db.storage
              .from("crm-company-branding")
              .download(logoPath);
            if (!downloadError && blob)
              logoPng = new Uint8Array(await blob.arrayBuffer());
          }
        } catch {
          logoPng = undefined;
        }
      }
      return {
        name: identity.name,
        phone: identity.phone,
        ...(logoPng ? { logoPng } : {}),
      };
    },
  };
}

type MeasureStep =
  | { kind: "result"; body: unknown }
  | { kind: "candidates"; message: string }
  | { kind: "error"; message: string }
  | { kind: "pending" };

function buildJobPayload(order: FinisherOrderRow): Record<string, unknown> {
  const pin = parseMeasurementPin(order.notes);
  return {
    street_address: order.address.trim(),
    ...(pin ? { pin_lat: pin.lat, pin_lon: pin.lon } : {}),
    ...(parseIncludeOutbuilding(order.notes) ? { include_outbuilding: true } : {}),
  };
}

/** Record a failed submission and decide whether it is terminal:
 * a service that cannot accept jobs gets a grace window of one
 * retry interval before the failure counts — a free-tier restart
 * takes about a minute, and three loud failures in three minutes
 * would park a healthy report. After the grace window the same
 * failure is terminal and flows into failOrder. */
async function submitFailure(
  ctx: TickContext,
  order: FinisherOrderRow,
  state: FinishState,
  errorMessage: string,
): Promise<MeasureStep> {
  const firstFailedAt = state.submit_failed_at ? Date.parse(state.submit_failed_at) : NaN;
  if (Number.isFinite(firstFailedAt) && ctx.nowMs - firstFailedAt >= FINISH_RETRY_INTERVAL_MS) {
    return {
      kind: "error",
      message: friendlyMeasurementError(
        errorMessage ||
          "The measurement service could not accept the measurement job. Wait a minute and try again.",
      ),
    };
  }
  await updateFinisherOrder(ctx.db, order.id, {
    finish_state: {
      ...state,
      submit_failed_at: state.submit_failed_at ?? new Date(ctx.nowMs).toISOString(),
    },
  });
  return { kind: "pending" };
}

/** Submit a fresh job (or resubmit a lost/stalled one) and record
 * it on the order row. Resubmits count against the same budget the
 * browser engine uses (MAX_JOB_RESUBMITS); past it the step is a
 * terminal error. */
async function submitFreshJob(
  ctx: TickContext,
  order: FinisherOrderRow,
  state: FinishState,
  isResubmit: boolean,
): Promise<MeasureStep> {
  const resubmits = (state.resubmits ?? 0) + (isResubmit ? 1 : 0);
  if (isResubmit && resubmits > MAX_JOB_RESUBMITS) {
    return {
      kind: "error",
      message:
        "The measurement service kept restarting during this analysis. Wait a minute and use Retry.",
    };
  }
  const submitted = await submitAnalysisJob(ctx.base, buildJobPayload(order), ctx.signal);
  if (!("jobId" in submitted)) {
    return submitFailure(ctx, order, state, submitted.error);
  }
  // Clear the submit-failure and pick-wait markers by omitting
  // them: JSON drops undefined-valued keys, so an explicit
  // undefined would leave the stale value in the column.
  const {
    submit_failed_at: _submitFailedAt,
    waiting_pick: _waitingPick,
    pick_job_id: _pickJobId,
    pick_at: _pickAt,
    ...rest
  } = state;
  await updateFinisherOrder(ctx.db, order.id, {
    provider_reference: submitted.jobId,
    finish_state: {
      ...rest,
      resubmits,
      progress_key: "queued",
      progress_at: new Date(ctx.nowMs).toISOString(),
      job_started_at: new Date(ctx.nowMs).toISOString(),
    },
  });
  return { kind: "pending" };
}

/**
 * Advance one order's measurement by a single step: submit when
 * there is no job yet, poll the stored job otherwise. A job that
 * completed returns its payload; a failed job returns its
 * candidates (a human must pick the building) or its error; a
 * lost or stalled job is resubmitted inside the resubmit budget.
 * Anything else is "pending" — the state on the row records the
 * progress, and the next tick picks it up.
 */
async function advanceMeasurement(
  ctx: TickContext,
  order: FinisherOrderRow,
  state: FinishState,
): Promise<MeasureStep> {
  const jobId = order.provider_reference?.trim() ? order.provider_reference.trim() : null;
  if (!jobId) return submitFreshJob(ctx, order, state, false);

  const polled = await pollAnalysisJob(ctx.base, jobId, ctx.signal);
  if (polled.status === 404) {
    // The service lost the job (free-tier restart clears its
    // in-memory jobs): resubmit inside the budget.
    return submitFreshJob(ctx, order, state, true);
  }
  const job = polled.job;
  if (!job) {
    if (polled.resultError) {
      // The job completed but its result cannot be read: a final
      // error, not an unparsable tick. The caller's failure path
      // counts it and writes the loud note; the card's Retry
      // re-polls this same job (provider_reference is untouched
      // by the retry reset) and re-converts its finished result.
      return { kind: "error", message: polled.resultError };
    }
    // Unreachable or unparsable this tick: leave the progress
    // clock untouched — a genuinely stalled job still trips the
    // stall rule on a later tick.
    return { kind: "pending" };
  }
  if (job.status === "complete" && job.result) {
    return { kind: "result", body: job.result };
  }
  if (job.status === "failed") {
    const candidates = candidatesFromDetail(job.error_detail);
    if (candidates) {
      return {
        kind: "candidates",
        message: messageFromDetail(
          job.error_detail,
          "Select the correct building outline before running roof analysis.",
        ),
      };
    }
    return {
      kind: "error",
      message: friendlyMeasurementError(
        job.error ?? messageFromDetail(job.error_detail, "Roof detection could not be completed."),
        job.error_status,
      ),
    };
  }

  // Still running: any change in what the service reports counts
  // as progress; a frozen report for JOB_STALL_TIMEOUT_MS is a
  // stuck job, not a slow one.
  const progressKey = `${job.stage ?? ""}|${job.detail ?? ""}|${job.download_fraction ?? ""}`;
  const lastProgressAt = state.progress_at ? Date.parse(state.progress_at) : NaN;
  if (progressKey !== (state.progress_key ?? null)) {
    await updateFinisherOrder(ctx.db, order.id, {
      finish_state: {
        ...state,
        progress_key: progressKey,
        progress_at: new Date(ctx.nowMs).toISOString(),
      },
    });
    return { kind: "pending" };
  }
  if (Number.isFinite(lastProgressAt) && ctx.nowMs - lastProgressAt > JOB_STALL_TIMEOUT_MS) {
    return submitFreshJob(ctx, order, state, true);
  }
  const jobStartedAt = state.job_started_at ? Date.parse(state.job_started_at) : NaN;
  if (Number.isFinite(jobStartedAt) && ctx.nowMs - jobStartedAt > JOB_TOTAL_BUDGET_MS) {
    return {
      kind: "error",
      message:
        "The measurement took too long — the service kept working on it for over an hour without finishing. Nothing was measured. Please use Retry.",
    };
  }
  return { kind: "pending" };
}

/**
 * Fail an order loudly: count the terminal failure, stamp when it
 * happened, and write the card-visible failure note. After
 * FINISH_MAX_FAILURES the tick stops auto-retrying (the due filter
 * skips it) and the note + Retry button are the owner's path back.
 * The verb differs by lane: a finish "measurement", a refresh
 * "update".
 */
async function failOrder(
  ctx: TickContext,
  order: FinisherOrderRow,
  state: FinishState,
  message: string,
  verb: "Automatic measurement" | "Automatic update",
): Promise<void> {
  const failures = (state.failures ?? 0) + 1;
  await updateFinisherOrder(ctx.db, order.id, {
    finish_state: { ...state, failures, failure_at: new Date(ctx.nowMs).toISOString() },
  });
  await writeReportRefreshBookkeeping(ctxDeps(ctx).recordRefresh, ctx.db, order.id, {
    refresh_state: "failed",
    refresh_note: `${verb} stopped: ${message}`,
    refresh_attempted_at: new Date(ctx.nowMs).toISOString(),
  });
  ctx.summary.failed.push({ id: order.id, message });
}

// The finish core's bookkeeping helper needs the tick's
// recordRefresh binding; build the minimal deps once per call.
function ctxDeps(ctx: TickContext): Pick<FinishCoreDeps, "recordRefresh"> {
  return { recordRefresh: (args) => tickRecordRefresh(ctx.db, args) };
}

/** Whether the tick should work on this unfinished order at all:
 * loud-failed orders wait for the owner's Retry, orders waiting
 * on a human building pick wait for the pick (a new job id means
 * the workspace submitted the pick; a pick abandoned for over
 * PICK_WAIT_MS expires and the tick asks again), and orders inside
 * the retry backoff wait out the interval. */
function finishDue(order: FinisherOrderRow, nowMs: number): boolean {
  const state = parseFinishState(order.finish_state);
  if ((state.failures ?? 0) >= FINISH_MAX_FAILURES) return false;
  if (state.waiting_pick && order.provider_reference === state.pick_job_id) {
    const pickAt = state.pick_at ? Date.parse(state.pick_at) : NaN;
    if (!Number.isFinite(pickAt) || nowMs - pickAt < PICK_WAIT_MS) return false;
  }
  const failureAt = state.failure_at ? Date.parse(state.failure_at) : NaN;
  if (Number.isFinite(failureAt) && nowMs - failureAt < FINISH_RETRY_INTERVAL_MS) return false;
  return true;
}

/** The customer name for the report PDF's customer line
 * (best-effort: "" falls back to the order title, exactly as the
 * browser engine does when it has no customer row). */
async function customerNameForOrder(
  db: SupabaseClient<Database>,
  order: FinisherOrderRow,
): Promise<string> {
  if (!order.customer_id) return "";
  const { data, error } = await db
    .from("crm_customers")
    .select("name")
    .eq("id", order.customer_id)
    .maybeSingle();
  if (error || !data) return "";
  return typeof (data as { name?: unknown }).name === "string"
    ? ((data as { name: string }).name ?? "")
    : "";
}

/** The Google referee (migration 0099, src/lib/google-referee.ts):
 * after an order's measurement completes — a fresh finish or a
 * refresh re-measurement — run the one best-effort cross-check
 * fetch for the order's current drawing revision and store the
 * verdict. The referee is a witness, never a dependency: it runs
 * after the report is already finished, its own cache makes it a
 * single read when a fresh verdict already exists, and every
 * failure is swallowed here so it can never fail, retry or delay
 * the report it judges. When no API key is configured (or the
 * monthly cap is hit) it simply does not run, and the confidence
 * badge falls back to the LiDAR-side votes. */
async function maybeRunReferee(ctx: TickContext, order: FinisherOrderRow): Promise<void> {
  try {
    const fresh = (await readFinisherOrder(ctx.db, order.id)) ?? order;
    if (!fresh.drawing_id || !fresh.file_path) return;
    const drawingRow = await readDrawingRow(ctx.db, fresh.drawing_id);
    if (!drawingRow) return;
    const parsed = drawingSchema.safeParse(drawingRow.geometry);
    if (!parsed.success) return;
    const outcome = await runGoogleReferee(ctx.db, {
      order: {
        id: fresh.id,
        company_id: fresh.company_id,
        property_id: fresh.property_id,
        address: fresh.address,
      },
      drawingId: fresh.drawing_id,
      drawing: parsed.data,
      now: new Date(ctx.nowMs),
    });
    if (outcome.kind === "stored") {
      ctx.summary.referee.push({ id: order.id, verdict: outcome.verdict });
    } else if (outcome.kind === "capped") {
      ctx.summary.skipped.push({ id: order.id, reason: "referee-capped" });
    }
  } catch {
    // A cross-check that could not run leaves no trace on the
    // report; the next completion event tries again.
  }
}

async function processFinishOrder(ctx: TickContext, order: FinisherOrderRow): Promise<void> {
  const claimed = await claimFinishOrderOrResume(ctx.db, order, ctx.nowMs);
  if (!claimed) {
    ctx.summary.skipped.push({ id: order.id, reason: "claimed" });
    return;
  }
  const fresh = (await readFinisherOrder(ctx.db, order.id)) ?? order;
  if (fresh.file_path || fresh.status !== "requested") {
    ctx.summary.finished.push(order.id);
    return;
  }
  if (fresh.drawing_id) {
    // Drawing saved, PDF missing: regenerate and attach it.
    const drawingRow = await readDrawingRow(ctx.db, fresh.drawing_id);
    if (!drawingRow) {
      await failOrder(
        ctx,
        fresh,
        parseFinishState(fresh.finish_state),
        "The saved drawing could not be read, so the report PDF was not generated.",
        "Automatic measurement",
      );
      return;
    }
    try {
      const customerName = await customerNameForOrder(ctx.db, fresh);
      const attached = await attachPdfForDrawing(
        coreDepsForOrder(ctx, fresh),
        { order: fresh, drawingRow, customerName },
        ctx.signal,
      );
      if ("superseded" in attached)
        ctx.summary.skipped.push({ id: order.id, reason: "superseded" });
      else {
        ctx.summary.finished.push(order.id);
        await maybeRunReferee(ctx, fresh);
      }
    } catch (cause) {
      await failOrder(
        ctx,
        fresh,
        parseFinishState(fresh.finish_state),
        cause instanceof Error ? cause.message : "Automatic measurement could not be completed.",
        "Automatic measurement",
      );
    }
    return;
  }
  if (!fresh.property_id) {
    await failOrder(
      ctx,
      fresh,
      parseFinishState(fresh.finish_state),
      "This report has no linked property, so it cannot be measured automatically.",
      "Automatic measurement",
    );
    return;
  }
  // The pin steers footprint selection; refuse before submitting
  // when the service proves the pin is off-outline (the same
  // check the browser engine runs).
  if (!fresh.provider_reference) {
    const pin = parseMeasurementPin(fresh.notes);
    if (pin) {
      const pinError = await verifyPinOnBuilding(ctx.base, pin, fresh.address.trim());
      if (pinError) {
        await failOrder(
          ctx,
          fresh,
          parseFinishState(fresh.finish_state),
          pinError,
          "Automatic measurement",
        );
        return;
      }
    }
  }
  const step = await advanceMeasurement(ctx, fresh, parseFinishState(fresh.finish_state));
  if (step.kind === "pending") {
    ctx.summary.pending.push(order.id);
    return;
  }
  if (step.kind === "candidates") {
    // Picking the right building is a genuine human decision; the
    // report stays put and the card says what is needed. The tick
    // will not resubmit until the workspace submits the pick (a
    // new provider_reference clears the wait).
    await writeReportRefreshBookkeeping(ctxDeps(ctx).recordRefresh, ctx.db, fresh.id, {
      refresh_state: "awaiting_pipeline",
      refresh_note:
        "Automatic measurement is waiting: the measurement found more than one building at this address — open the report to pick the right one.",
      refresh_attempted_at: new Date(ctx.nowMs).toISOString(),
    });
    await updateFinisherOrder(ctx.db, fresh.id, {
      finish_state: {
        ...parseFinishState(fresh.finish_state),
        waiting_pick: true,
        pick_job_id: fresh.provider_reference,
        pick_at: new Date(ctx.nowMs).toISOString(),
      },
    });
    ctx.summary.pending.push(order.id);
    return;
  }
  if (step.kind === "error") {
    await failOrder(
      ctx,
      fresh,
      parseFinishState(fresh.finish_state),
      step.message,
      "Automatic measurement",
    );
    return;
  }
  // A completed job: convert with the shared converter, then
  // finish with the shared core — the same end state the browser
  // engine produces. A conversion that still throws after the
  // converter's own advisory degrade is a core-geometry failure:
  // it fails loudly here (counted, noted, Retry-able) instead of
  // throwing past the tick, which recorded nothing and left the
  // order due — and silently re-throwing — on every later tick.
  let converted: ConvertedAnalysis;
  try {
    converted = convertAnalysisResult(step.body);
  } catch (cause) {
    await failOrder(
      ctx,
      fresh,
      parseFinishState(fresh.finish_state),
      cause instanceof Error
        ? cause.message
        : "The finished measurement could not be converted into a drawing.",
      "Automatic measurement",
    );
    return;
  }
  if (converted.kind === "unmeasurable") {
    await failOrder(
      ctx,
      fresh,
      parseFinishState(fresh.finish_state),
      converted.message,
      "Automatic measurement",
    );
    return;
  }
  try {
    const customerName = await customerNameForOrder(ctx.db, fresh);
    const finished = await completeFinishWithDrawing(
      coreDepsForOrder(ctx, fresh),
      { order: fresh, drawing: converted.drawing, customerName },
      ctx.signal,
    );
    if ("superseded" in finished) ctx.summary.skipped.push({ id: order.id, reason: "superseded" });
    else {
      ctx.summary.finished.push(order.id);
      await maybeRunReferee(ctx, fresh);
    }
  } catch (cause) {
    await failOrder(
      ctx,
      fresh,
      parseFinishState(fresh.finish_state),
      cause instanceof Error ? cause.message : "Automatic measurement could not be completed.",
      "Automatic measurement",
    );
  }
}

async function processRefreshOrder(ctx: TickContext, order: FinisherOrderRow): Promise<boolean> {
  const drawingRow = order.drawing_id ? await readDrawingRow(ctx.db, order.drawing_id) : null;
  if (!drawingRow) {
    ctx.summary.skipped.push({ id: order.id, reason: "no-drawing" });
    return false;
  }
  const parsed = drawingSchema.safeParse(drawingRow.geometry);
  if (!parsed.success) {
    ctx.summary.skipped.push({ id: order.id, reason: "unreadable-drawing" });
    return false;
  }
  // A refresh spans many ticks; the tick's own claim from the
  // first tick would make the planner say "none" on the next one.
  // Resuming the tick's own in-flight refresh bypasses only the
  // claim gate — every other gate (backoff, owner guard,
  // deficient handling) still applies.
  const resumingOwnRefresh = isOwnRefreshInFlight(order, ctx.nowMs);
  const plan = planReportRefresh({
    order: {
      provider: order.provider,
      status: order.status,
      file_path: order.file_path,
      drawing_id: order.drawing_id,
      refresh_generation: order.refresh_generation ?? 0,
      refresh_measurement_version: order.refresh_measurement_version ?? 0,
      refresh_state: (order.refresh_state as ReportRefreshFields["refresh_state"]) ?? "current",
      refresh_note: order.refresh_note,
      refresh_attempted_at: order.refresh_attempted_at,
      refresh_claimed_at: order.refresh_claimed_at,
    },
    drawing: parsed.data,
    now: ctx.nowMs,
    ignoreClaim: resumingOwnRefresh,
  });
  if (plan.action === "none") {
    ctx.summary.skipped.push({ id: order.id, reason: "no-refresh-due" });
    return false;
  }
  if (plan.action === "note-kept") {
    await writeReportRefreshBookkeeping(ctxDeps(ctx).recordRefresh, ctx.db, order.id, {
      refresh_state: "kept_owner_edited",
      refresh_note: KEPT_OWNER_EDITED_NOTE,
    });
    ctx.summary.refreshed.push(order.id);
    return true;
  }
  const claimed = await claimRefreshOrderOrResume(ctx.db, order, ctx.nowMs);
  if (!claimed) {
    ctx.summary.skipped.push({ id: order.id, reason: "claimed" });
    return true;
  }
  if (plan.action === "redraw") {
    // Only the report generation moved: regenerate the PDF from
    // the stored drawing, no re-measurement.
    try {
      const customerName = await customerNameForOrder(ctx.db, order);
      const attached = await attachPdfForDrawing(
        coreDepsForOrder(ctx, order),
        { order, drawingRow, customerName },
        ctx.signal,
      );
      if ("superseded" in attached) {
        ctx.summary.skipped.push({ id: order.id, reason: "superseded" });
        return true;
      }
      await writeReportRefreshBookkeeping(ctxDeps(ctx).recordRefresh, ctx.db, order.id, {
        refresh_state: "current",
        refresh_note: null,
        refresh_generation: REPORT_PIPELINE_GENERATION,
        refresh_measurement_version: MEASUREMENT_PIPELINE_VERSION,
        refresh_attempted_at: new Date(ctx.nowMs).toISOString(),
      });
      ctx.summary.redrawn.push(order.id);
      await maybeRunReferee(ctx, order);
    } catch (cause) {
      await failOrder(
        ctx,
        order,
        parseFinishState(order.finish_state),
        cause instanceof Error ? cause.message : "Automatic report update could not be completed.",
        "Automatic update",
      );
    }
    return true;
  }
  // plan.action === "remeasure": the refresh lane measures through
  // the same submit/poll machine as the finish lane, with its own
  // lane marker so a stale finish job id is never polled.
  const fresh = (await readFinisherOrder(ctx.db, order.id)) ?? order;
  const freshState = parseFinishState(fresh.finish_state);
  if (freshState.lane !== "refresh") {
    // First refresh tick for this report: clear the finish lane's
    // job id and machine state so the poll below can only ever
    // see the refresh job. The clear writes the column's empty
    // default, never NULL: provider_reference is NOT NULL
    // (migration 0019), and the NULL write threw on every first
    // refresh tick in production (the 2026-12-06 tick summary for
    // Miramar's report) — the lane could never start, so an
    // awaiting-pipeline report re-failed silently every claim
    // cycle instead of re-measuring.
    await updateFinisherOrder(ctx.db, fresh.id, {
      provider_reference: "",
      finish_state: { lane: "refresh", resubmits: 0 },
    });
    ctx.summary.pending.push(order.id);
    return true;
  }
  // The owner guard, checked against the fresh state immediately
  // before any measurement is submitted — and re-checked after
  // the measurement completes, before anything is saved.
  const storedRow = fresh.drawing_id ? await readDrawingRow(ctx.db, fresh.drawing_id) : null;
  const storedParsed = storedRow ? drawingSchema.safeParse(storedRow.geometry) : null;
  if (!storedRow || !storedParsed?.success || isOwnerAuthoritative(fresh, storedParsed.data)) {
    await writeReportRefreshBookkeeping(ctxDeps(ctx).recordRefresh, ctx.db, fresh.id, {
      refresh_state: "kept_owner_edited",
      refresh_note: KEPT_OWNER_EDITED_NOTE,
    });
    ctx.summary.refreshed.push(order.id);
    return true;
  }
  const step = await advanceMeasurement(ctx, fresh, freshState);
  if (step.kind === "pending") {
    ctx.summary.pending.push(order.id);
    return true;
  }
  if (step.kind === "candidates") {
    await writeReportRefreshBookkeeping(ctxDeps(ctx).recordRefresh, ctx.db, fresh.id, {
      refresh_state: "awaiting_pipeline",
      refresh_note:
        "Automatic update is waiting: the measurement found more than one building at this address — open the report to pick the right one.",
      refresh_attempted_at: new Date(ctx.nowMs).toISOString(),
    });
    await updateFinisherOrder(ctx.db, fresh.id, {
      finish_state: {
        ...freshState,
        waiting_pick: true,
        pick_job_id: fresh.provider_reference,
        pick_at: new Date(ctx.nowMs).toISOString(),
      },
    });
    ctx.summary.pending.push(order.id);
    return true;
  }
  if (step.kind === "error") {
    await failOrder(ctx, fresh, freshState, step.message, "Automatic update");
    return true;
  }
  // Same loud-failure routing as the finish lane: a conversion
  // throw is a core-geometry failure, counted and noted — never a
  // bare throw past the tick that records nothing.
  let converted: ConvertedAnalysis;
  try {
    converted = convertAnalysisResult(step.body);
  } catch (cause) {
    await failOrder(
      ctx,
      fresh,
      freshState,
      cause instanceof Error
        ? cause.message
        : "The finished measurement could not be converted into a drawing.",
      "Automatic update",
    );
    return true;
  }
  if (converted.kind === "unmeasurable") {
    await writeReportRefreshBookkeeping(ctxDeps(ctx).recordRefresh, ctx.db, fresh.id, {
      refresh_state: "awaiting_pipeline",
      refresh_note: AWAITING_PIPELINE_NOTE,
      refresh_attempted_at: new Date(ctx.nowMs).toISOString(),
    });
    ctx.summary.pending.push(order.id);
    return true;
  }
  // Re-check the owner guard after the measurement: the owner
  // could have edited the drawing while it ran.
  const latestRow = fresh.drawing_id ? await readDrawingRow(ctx.db, fresh.drawing_id) : null;
  const latestParsed = latestRow ? drawingSchema.safeParse(latestRow.geometry) : null;
  if (!latestRow || !latestParsed?.success || isOwnerAuthoritative(fresh, latestParsed.data)) {
    await writeReportRefreshBookkeeping(ctxDeps(ctx).recordRefresh, ctx.db, fresh.id, {
      refresh_state: "kept_owner_edited",
      refresh_note: KEPT_OWNER_EDITED_NOTE,
    });
    ctx.summary.refreshed.push(order.id);
    return true;
  }
  try {
    const customerName = await customerNameForOrder(ctx.db, fresh);
    const completed = await completeRefreshWithDrawing(
      coreDepsForOrder(ctx, fresh),
      {
        order: fresh,
        drawingRow: latestRow,
        storedDrawing: latestParsed.data,
        candidateDrawing: converted.drawing,
        customerName,
      },
      ctx.signal,
    );
    if (completed.kind === "superseded") {
      ctx.summary.skipped.push({ id: order.id, reason: "superseded" });
    } else {
      ctx.summary.refreshed.push(order.id);
      await maybeRunReferee(ctx, fresh);
    }
  } catch (cause) {
    await failOrder(
      ctx,
      fresh,
      freshState,
      cause instanceof Error ? cause.message : "Automatic report update could not be completed.",
      "Automatic update",
    );
  }
  return true;
}

/**
 * Run one finisher tick: up to TICK_FINISH_LIMIT unfinished
 * orders serially, then one finished report's refresh. Every
 * order's errors are contained (a failed order lands in the
 * summary, never aborts the tick), and the tick stops starting
 * new orders once its work budget is spent.
 */
export async function runFinisherTick(
  options: FinisherTickOptions = {},
): Promise<FinisherTickSummary> {
  const startedAt = Date.now();
  const db = options.db ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;
  const ctx: TickContext = {
    db,
    base: options.base ?? roofDetectionApiBase(),
    nowMs: options.now?.() ?? Date.now(),
    startedAt,
    signal: options.signal ?? new AbortController().signal,
    summary: {
      finished: [],
      refreshed: [],
      redrawn: [],
      failed: [],
      pending: [],
      skipped: [],
      referee: [],
      durationMs: 0,
    },
  };

  // Finish lane: the oldest unfinished manual orders first.
  const { data: unfinished, error: unfinishedError } = await db
    .from("roof_report_orders")
    .select(FINISHER_ORDER_COLUMNS)
    .eq("provider", "manual")
    .eq("status", "requested")
    .is("file_path", null)
    .order("created_at", { ascending: true })
    .limit(10);
  if (!unfinishedError && unfinished) {
    const due = (unfinished as unknown as Record<string, unknown>[])
      .map(narrowFinisherOrder)
      .filter((order) => finishDue(order, ctx.nowMs))
      .slice(0, options.maxFinish ?? TICK_FINISH_LIMIT);
    for (const order of due) {
      if (tickExpired(ctx)) break;
      try {
        await processFinishOrder(ctx, order);
      } catch (cause) {
        ctx.summary.failed.push({
          id: order.id,
          message: cause instanceof Error ? cause.message : "Tick failed on this report.",
        });
      }
    }
  }

  // Refresh lane: one finished report whose stored plan says
  // something is due (the planner gates backoff, claims and
  // owner-edited drawings, so the tick only ever acts on a plan
  // that is actually due).
  if (!tickExpired(ctx)) {
    const { data: finished, error: finishedError } = await db
      .from("roof_report_orders")
      .select(FINISHER_ORDER_COLUMNS)
      .eq("provider", "manual")
      .neq("status", "cancelled")
      .not("file_path", "is", null)
      .not("drawing_id", "is", null)
      .order("refresh_attempted_at", { ascending: true, nullsFirst: true })
      .limit(5);
    if (!finishedError && finished) {
      const candidates = (finished as unknown as Record<string, unknown>[]).map(
        narrowFinisherOrder,
      );
      // Try candidates in order until one actually has refresh
      // work due; a candidate whose plan says "none" costs only
      // two reads and must not consume the tick's one refresh.
      for (const candidate of candidates) {
        if (tickExpired(ctx)) break;
        let acted = false;
        try {
          acted = await processRefreshOrder(ctx, candidate);
        } catch (cause) {
          ctx.summary.failed.push({
            id: candidate.id,
            message: cause instanceof Error ? cause.message : "Tick failed on this report.",
          });
          acted = true;
        }
        if (acted) break;
      }
    }
  }

  ctx.summary.durationMs = Date.now() - startedAt;
  return ctx.summary;
}
