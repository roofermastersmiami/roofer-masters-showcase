import type { SupabaseClient } from "@supabase/supabase-js";
import type { RoofDrawing } from "./roof-geometry";
import {
  assessGoogleReferee,
  drawingScopeSplits,
  googleScopeSplit,
  refereeCheckIsFresh,
  type GoogleRefereeCheckRow,
  type GoogleRefereeVerdict,
  type RoofScopeSplit,
} from "./google-referee";

/**
 * The Google referee's server half: when a measurement completes
 * in the server-side finisher, fetch Google Building Insights for
 * the property ONCE, judge it with the pure rules in
 * google-referee.ts, and store the verdict in roof_referee_checks
 * (migration 0099). The badge reads the stored verdict back through
 * `extraVotes`; report views never call Google.
 *
 * FREE-TIER DISCIPLINE (Fredy's hard rule — the Solar API sits on
 * a free trial / free monthly allowance and must never be able to
 * charge him):
 * - One referee fetch per completed measurement, cached per
 *   drawing revision: a drawing with a fresh stored verdict is
 *   never re-fetched (a re-measurement saves a NEW revision, which
 *   is what refreshes the verdict).
 * - Every HTTP call (geocode + each Building Insights attempt) is
 *   counted in roof_referee_usage before the month's work relies
 *   on it, and a monthly cap — far below the 10,000-call free
 *   allowance — hard-stops the referee for the rest of the month
 *   rather than risking a charge. There is NO paid upgrade path:
 *   when the cap or the key runs out, the referee is simply off
 *   and the badge falls back to the LiDAR-side votes.
 * - GOOGLE_SOLAR_REFEREE=off disables the referee outright.
 *
 * KEY HANDLING: the key is read from the server-side environment
 * (GOOGLE_SOLAR_API_KEY) at call time. It is never committed, never
 * sent to the browser, and never logged — request URLs carry it,
 * so this module logs nothing about its requests. Absent the key
 * the referee degrades gracefully to off.
 *
 * ToS: only the verdict, the comparison deltas and the imagery
 * stamp are stored (with fetched_at) — never Google's segment
 * dataset — and stored verdicts stop being used after 30 days
 * (refereeCheckIsFresh), per Google's re-download terms.
 *
 * tenant-audit: reviewed — this module runs only inside the
 * service-role finisher tick, on orders the tick selected itself;
 * the caller supplies no company, order or user id. Every write is
 * keyed to the order's own company/property/drawing ids, read back
 * from the order row the tick already holds, so no cross-tenant
 * read or write is possible from here. Browser sessions can only
 * SELECT their own company's verdict rows (RLS in migration 0099);
 * the usage counter table has no browser access at all.
 */

const M2_TO_SQFT = 10.7639;
const BUILDING_INSIGHTS_URL = "https://solar.googleapis.com/v1/buildingInsights:findClosest";
const GEOCODE_URL = "https://maps.googleapis.com/maps/api/geocode/json";
const REQUEST_TIMEOUT_MS = 15_000;

/** The free Building Insights allowance the cap defends. The
 * default cap sits at a fifth of it: realistic use is dozens of
 * measurements a month, so the cap only ever bites on a runaway —
 * exactly what it exists for. */
export const REFEREE_FREE_MONTHLY_ALLOWANCE = 10_000;
export const REFEREE_DEFAULT_MONTHLY_CALL_CAP = 2_000;

export type RefereeRunOutcome =
  | { kind: "off" }
  | { kind: "cached"; verdict: GoogleRefereeVerdict }
  | { kind: "capped" }
  | { kind: "stored"; verdict: GoogleRefereeVerdict };

type Env = Record<string, string | undefined>;

export function googleRefereeApiKey(env: Env = process.env): string | null {
  if (env["GOOGLE_SOLAR_REFEREE"] === "off") return null;
  const key = env["GOOGLE_SOLAR_API_KEY"]?.trim();
  return key ? key : null;
}

export function refereeMonthlyCallCap(env: Env = process.env): number {
  const parsed = Number(env["GOOGLE_SOLAR_REFEREE_MONTHLY_CAP"]);
  if (!Number.isFinite(parsed) || parsed <= 0) return REFEREE_DEFAULT_MONTHLY_CALL_CAP;
  return Math.min(Math.floor(parsed), REFEREE_FREE_MONTHLY_ALLOWANCE);
}

/** The usage counter's month key, in UTC so every runner agrees. */
export function refereeMonthKey(now: Date): string {
  return now.toISOString().slice(0, 7);
}

type UntypedClient = SupabaseClient;

async function readUsageCalls(db: UntypedClient, month: string): Promise<number> {
  const { data } = await db
    .from("roof_referee_usage")
    .select("calls")
    .eq("month", month)
    .maybeSingle();
  const calls = (data as { calls?: unknown } | null)?.calls;
  return typeof calls === "number" && Number.isFinite(calls) ? calls : 0;
}

async function addUsageCalls(db: UntypedClient, month: string, calls: number): Promise<void> {
  if (calls <= 0) return;
  const existing = await readUsageCalls(db, month);
  await db
    .from("roof_referee_usage")
    .upsert(
      { month, calls: existing + calls, updated_at: new Date().toISOString() },
      { onConflict: "month" },
    );
}

async function readStoredVerdict(
  db: UntypedClient,
  drawingId: string,
): Promise<GoogleRefereeCheckRow | null> {
  const { data, error } = await db
    .from("roof_referee_checks")
    .select("*")
    .eq("drawing_id", drawingId)
    .maybeSingle();
  if (error || !data) return null;
  return data as unknown as GoogleRefereeCheckRow;
}

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

/** One counted HTTP call. The counter guard runs BEFORE the call:
 * a call that would cross the monthly cap is never made. */
async function countedGet(
  fetchImpl: FetchImpl,
  url: string,
  budget: { used: number; cap: number; spentBefore: number },
): Promise<{ status: number; body: unknown } | { capped: true }> {
  if (budget.spentBefore + budget.used >= budget.cap) return { capped: true };
  budget.used += 1;
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

function pitchX12(degrees: number): number {
  return Math.tan((degrees * Math.PI) / 180) * 12;
}

type BuildingInsights = {
  segments: { pitchX12: number; areaSqft: number }[];
  imageryDate: string | null;
  imageryQuality: string | null;
};

function parseBuildingInsights(body: unknown): BuildingInsights | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const potential = record["solarPotential"] as Record<string, unknown> | undefined;
  const stats = potential?.["roofSegmentStats"];
  if (!Array.isArray(stats)) return null;
  const segments: BuildingInsights["segments"] = [];
  for (const entry of stats) {
    const seg = entry as Record<string, unknown>;
    const segStats = seg["stats"] as Record<string, unknown> | undefined;
    const areaM2 = segStats?.["areaMeters2"];
    const pitchDeg = seg["pitchDegrees"];
    if (typeof areaM2 !== "number" || typeof pitchDeg !== "number") continue;
    segments.push({ pitchX12: pitchX12(pitchDeg), areaSqft: areaM2 * M2_TO_SQFT });
  }
  if (!segments.length) return null;
  const date = record["imageryDate"] as
    | { year?: unknown; month?: unknown; day?: unknown }
    | undefined;
  const imageryDate =
    typeof date?.year === "number" &&
    typeof date?.month === "number" &&
    typeof date?.day === "number"
      ? `${date.year}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`
      : null;
  const quality = record["imageryQuality"];
  return {
    segments,
    imageryDate,
    imageryQuality: typeof quality === "string" ? quality : null,
  };
}

/**
 * Run the referee for one completed measurement. Best-effort by
 * contract: the caller (the finisher tick) treats every outcome —
 * including a thrown error it catches — as non-fatal; a referee
 * problem never fails or delays the report itself beyond this one
 * bounded fetch.
 */
export async function runGoogleReferee(
  db: SupabaseClient,
  input: {
    order: { id: string; company_id: string; property_id: string | null; address: string };
    drawingId: string;
    drawing: RoofDrawing;
    now?: Date;
    env?: Env;
    fetchImpl?: FetchImpl;
  },
): Promise<RefereeRunOutcome> {
  const env = input.env ?? process.env;
  const key = googleRefereeApiKey(env);
  if (!key) return { kind: "off" };
  const now = input.now ?? new Date();
  const client = db as unknown as UntypedClient;

  // Cached per drawing revision: a fresh verdict is never
  // re-fetched. (An "unavailable" row does not block a later
  // completion event for the same drawing from trying again.)
  const stored = await readStoredVerdict(client, input.drawingId);
  if (stored && stored.verdict !== "unavailable" && refereeCheckIsFresh(stored, now)) {
    return { kind: "cached", verdict: stored.verdict };
  }

  const cap = refereeMonthlyCallCap(env);
  const month = refereeMonthKey(now);
  const spentBefore = await readUsageCalls(client, month);
  if (spentBefore >= cap) return { kind: "capped" };

  const fetchImpl = input.fetchImpl ?? (globalThis.fetch as FetchImpl);
  const budget = { used: 0, cap, spentBefore };

  const finish = async (
    assessment: ReturnType<typeof assessGoogleReferee>,
    google: BuildingInsights | null,
    googleScope: ReturnType<typeof googleScopeSplit> | null,
    drawingScope: RoofScopeSplit,
  ): Promise<RefereeRunOutcome> => {
    await addUsageCalls(client, month, budget.used);
    const row = {
      company_id: input.order.company_id,
      property_id: input.order.property_id,
      order_id: input.order.id,
      drawing_id: input.drawingId,
      verdict: assessment.verdict,
      delta_pct: assessment.vote?.deltaPct ?? null,
      pitched_delta_pct: assessment.pitchedDeltaPct,
      total_delta_pct: assessment.totalDeltaPct,
      google_pitched_sqft: googleScope ? Math.round(googleScope.pitchedSqft * 10) / 10 : null,
      google_low_slope_sqft: googleScope ? Math.round(googleScope.lowSlopeSqft * 10) / 10 : null,
      google_total_sqft: googleScope ? Math.round(googleScope.totalSqft * 10) / 10 : null,
      drawing_pitched_sqft: Math.round(drawingScope.pitchedSqft * 10) / 10,
      drawing_low_slope_sqft: Math.round(drawingScope.lowSlopeSqft * 10) / 10,
      drawing_total_sqft: Math.round(drawingScope.totalSqft * 10) / 10,
      google_dominant_pitch_x12: googleScope?.dominantPitchX12 ?? null,
      drawing_dominant_pitch_x12: drawingScope.dominantPitchX12,
      vote_source_area_sqft: assessment.vote?.sourceAreaSqft ?? null,
      vote_drawing_area_sqft: assessment.vote?.drawingAreaSqft ?? null,
      imagery_date: google?.imageryDate ?? null,
      imagery_quality: google?.imageryQuality ?? null,
      explanation: assessment.explanation,
      fetched_at: now.toISOString(),
      updated_at: now.toISOString(),
    };
    await client.from("roof_referee_checks").upsert(row, { onConflict: "drawing_id" });
    return { kind: "stored", verdict: assessment.verdict };
  };

  // The referee's LiDAR side is the MAIN-HOUSE scope: the stored
  // drawing_* fields are the main-house split the verdict judged
  // (for a single-scope drawing that is the whole drawing, as
  // before the sections split existed). The combined scope and
  // the section subtotals ride into the assessment only — Google's
  // own numbers are never stored beyond the verdict row's
  // existing totals, per the ToS note above.
  const splits = drawingScopeSplits(input.drawing);
  const drawingScope = splits.main;
  const unavailable = (explanation: string) => ({
    verdict: "unavailable" as const,
    explanation,
    vote: null,
    pitchedDeltaPct: null,
    totalDeltaPct: null,
    combinedTotalDeltaPct: null,
  });

  // Coordinates: the drawing's geo-reference already carries the
  // geocoded address point (the detection pipeline put it there),
  // which saves the geocode call; only drawings without one pay it.
  let lat = input.drawing.geo_reference?.addressLatitude;
  let lng = input.drawing.geo_reference?.addressLongitude;
  if (lat === undefined || lng === undefined) {
    const url = `${GEOCODE_URL}?address=${encodeURIComponent(input.order.address)}&key=${encodeURIComponent(key)}`;
    const geocoded = await countedGet(fetchImpl, url, budget);
    if ("capped" in geocoded) {
      await addUsageCalls(client, month, budget.used);
      return { kind: "capped" };
    }
    const results = (geocoded.body as { results?: unknown[] } | null)?.results;
    const location = (
      (Array.isArray(results) ? results[0] : undefined) as
        | { geometry?: { location?: { lat?: unknown; lng?: unknown } } }
        | undefined
    )?.geometry?.location;
    if (typeof location?.lat !== "number" || typeof location?.lng !== "number") {
      return finish(
        unavailable("Google could not locate this address, so its cross-check sat this one out."),
        null,
        null,
        drawingScope,
      );
    }
    lat = location.lat;
    lng = location.lng;
  }

  // Building Insights, best quality first (the helper's order):
  // a 404 means "try coarser"; any other failure stops.
  let insights: BuildingInsights | null = null;
  let notCovered = false;
  let callFailed = false;
  for (const quality of ["HIGH", "MEDIUM", "LOW"]) {
    const params = new URLSearchParams({
      "location.latitude": lat.toFixed(7),
      "location.longitude": lng.toFixed(7),
      requiredQuality: quality,
      key,
    });
    const result = await countedGet(fetchImpl, `${BUILDING_INSIGHTS_URL}?${params}`, budget);
    if ("capped" in result) {
      await addUsageCalls(client, month, budget.used);
      return { kind: "capped" };
    }
    if (result.status === 200) {
      insights = parseBuildingInsights(result.body);
      if (!insights) callFailed = true;
      break;
    }
    if (result.status === 404) {
      notCovered = true;
      continue;
    }
    callFailed = true;
    break;
  }

  if (!insights) {
    return finish(
      unavailable(
        notCovered && !callFailed
          ? "Google has no building data for this address, so its cross-check sat this one out."
          : "Google's cross-check could not be reached this time, so this measurement stands on the service check alone.",
      ),
      null,
      null,
      drawingScope,
    );
  }

  const googleScope = googleScopeSplit(insights.segments);
  const assessment = assessGoogleReferee({
    drawingScope,
    googleScope,
    combinedScope: splits.combined,
    detachableSections: splits.sections,
    scopeReview: input.drawing.service_scope_review?.needed === true,
    serviceHeadlineSqft: input.drawing.service_area_check?.service_area_sqft ?? null,
    imageryDate: insights.imageryDate,
    now,
  });
  return finish(assessment, insights, googleScope, drawingScope);
}
