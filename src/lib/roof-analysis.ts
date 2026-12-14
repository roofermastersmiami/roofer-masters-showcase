import type { RoofAnalysisJob } from "@/lib/roof-detection";

/**
 * Hands-off roof analysis against the detection service's background
 * jobs API: submit a job, poll it to completion, and resubmit
 * automatically when the service loses the job (restart) or stalls
 * past the deadline. This is the single analysis path for the CRM —
 * the pre-jobs synchronous `/v1/roof/analyze` fallback was removed
 * with the rest of the old system, so a measurement either runs
 * through the jobs API or reports that the service is unavailable.
 */

// Keep the public free detection service reachable in published builds even when
// the frontend host has not been given a VITE_* build variable. The environment
// value remains an optional override for staging or a future service migration.
const DEFAULT_ROOF_DETECTION_API_URL = "https://roofer-masters-roof-detection-w909.onrender.com";

export function roofDetectionApiBase() {
  const configuredBase = import.meta.env["VITE_ROOF_DETECTION_API_URL"]?.trim();
  return (configuredBase || DEFAULT_ROOF_DETECTION_API_URL).replace(/\/+$/, "");
}

export type BuildingCandidate = {
  candidate_id: string;
  provider?: string;
  source_id?: string | number | null;
  area_sqft: number;
  address_point_inside_footprint: boolean;
  address_to_footprint_distance_m: number;
  centroid: { lat: number; lon: number };
  polygon_geojson: { type: "Polygon"; coordinates: number[][][] };
};

export type AnalysisProgress = {
  stage: string | null;
  detail: string | null;
  downloadFraction: number | null;
};

export type AnalysisOutcome =
  | { kind: "result"; body: unknown }
  | { kind: "candidates"; candidates: BuildingCandidate[]; message: string }
  | { kind: "error"; message: string };

export const POLL_INTERVAL_MS = 3000;
export const JOB_DEADLINE_MS = 45 * 60 * 1000;
// A job can vanish mid-flight when the free-tier service restarts (job
// state is in-memory) or when a polling deadline passes; resubmission is
// automatic and cheap because finished tile downloads stay cached on the
// service, so the user never has to retry by hand.
export const MAX_JOB_RESUBMITS = 3;
// A job whose reported stage/detail/download fraction has not changed for
// this long is stalled, not slow: the service is not advancing it (on
// 2026-11-30 a measurement sat at "Fitting roof planes to the LiDAR
// points" for 30+ minutes while the USGS service was down, and the CRM
// kept resubmitting it into the same wait). A stalled job ends
// terminally with a plain-language error and the Retry button —
// resubmitting the same stuck work would only restart the same wait.
// 10 minutes is deliberately generous: a genuine plane fit on a cold
// free-tier instance takes ~2 minutes (observed live 2026-11-30).
export const JOB_STALL_TIMEOUT_MS = 10 * 60 * 1000;
// Total wall-clock budget for one requestAnalysis call across all
// resubmits. A job that keeps being lost and resubmitted (or keeps
// advancing without finishing) must still end: 60 minutes bounds the
// loop while leaving room for a genuine cold-cache measurement
// (tile downloads + fitting observed at ~4 minutes live 2026-11-30).
export const JOB_TOTAL_BUDGET_MS = 60 * 60 * 1000;

/** Plain-language version of a measurement failure for the workspace.

 * The detection service's raw errors used to reach the screen verbatim
 * ("USGS TNM product search failed: Server error '500 …' for url
 * 'https://tnmaccess.nationalmap.gov/…'"), which tells the user nothing
 * actionable and looks like the CRM broke. The service now sends a
 * plain-language error itself, but older/raw errors can still arrive, so
 * the client maps them too. Only outage-shaped errors are rewritten:
 * coverage messages ("No USGS Lidar tiles are published…") and unknown
 * errors pass through unchanged. */
export function friendlyMeasurementError(message: string, errorStatus?: number | null): string {
  const text = message.trim();
  const mentionsUsgs = /usgs|national map|\btnm\b|tnmaccess/i.test(text);
  const looksLikeOutage =
    /temporarily down|server error|\b500\b|\b502\b|\b503\b|\b504\b|could not be reached|unreachable|timed? ?out/i.test(
      text,
    );
  if (mentionsUsgs && looksLikeOutage) {
    return (
      "The government elevation service (USGS National Map) is temporarily down. " +
      "No measurement was made — please use Retry in a few minutes."
    );
  }
  if (/tnmaccess\.nationalmap\.gov/i.test(text)) {
    // A raw USGS service URL leaked into the message (pre-fix services):
    // never show the URL; the service is the elevation source.
    return (
      "The government elevation service (USGS National Map) is temporarily " +
      "unavailable. No measurement was made — please use Retry in a few minutes."
    );
  }
  if (errorStatus === 503 && mentionsUsgs) {
    return (
      "The government elevation service (USGS National Map) is temporarily down. " +
      "No measurement was made — please use Retry in a few minutes."
    );
  }
  return text;
}

export function candidatesFromDetail(detail: unknown): BuildingCandidate[] | null {
  if (
    detail &&
    typeof detail === "object" &&
    "candidates" in detail &&
    Array.isArray(detail.candidates) &&
    detail.candidates.length > 0
  ) {
    return detail.candidates as BuildingCandidate[];
  }
  return null;
}

export function messageFromDetail(detail: unknown, fallback: string): string {
  if (typeof detail === "string") return detail;
  if (
    detail &&
    typeof detail === "object" &&
    "message" in detail &&
    typeof detail.message === "string"
  ) {
    return detail.message;
  }
  return fallback;
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    // Global timers, not window.setTimeout: identical in browsers, and
    // vitest's fake timers control them, which is what the stall /
    // total-budget tests advance against.
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export type LocatedBuilding = {
  lat: number;
  lon: number;
  candidateId: string | null;
  /** True when the point /locate was asked about lies inside the
   * selected footprint. This is the verification that decides
   * whether a snap is safe to trust on its own: a point that is
   * merely NEAR a footprint can belong to the neighbour — 2875 NW
   * 4th St geocoded by the US Census lands 73 m east of its own
   * house, 8.7 m from 2831 NW 4th St's outline, and /locate happily
   * selected 2831 (score -3.67) because the service auto-selects
   * the best-scoring candidate even with a negative score. Note
   * that false here does NOT prove the pick is wrong: the service's
   * own Nominatim point sits 8.0 m outside the (correct, long
   * validated) Miramar footprint and 8.4 m outside West Park's, so
   * callers must treat inside=false as "unverified — say so and
   * let a person confirm", never as "wrong building". */
  inside: boolean;
  /** Distance from the asked-about point to the selected footprint
   * in metres (0 when inside), or null when the service did not
   * report one. */
  distanceM: number | null;
  sourceId: string | number | null;
  areaSqft: number | null;
};

export type LocatedAddress = {
  matchedAddress: string;
  lat: number;
  lon: number;
  /** The footprint the service selected for its own geocoded point,
   * or null when no outline was found near it. */
  footprint: LocatedBuilding | null;
};

/** Resolve a street address through the detection service itself
 * (POST /v1/roof/locate with only `street_address`): the service
 * geocodes — Broward county address points, then OpenStreetMap
 * Nominatim, then the US Census geocoder — and selects the building
 * footprint for ITS OWN point, so the pin and the measurement share
 * one geocoder and one selection. The CRM's old path geocoded with
 * the Census API directly, whose TIGER range interpolation can land
 * tens of metres off (2875 NW 4th St → 73 m east, in front of
 * 2831), and then snapped that wrong point onto the neighbour.
 * Returns null when the service cannot be reached or answers
 * without a usable location; the caller then falls back to the
 * Census lookup and must apply the stricter unverified-pin rules. */
export async function locateAddressByService(
  base: string,
  streetAddress: string,
): Promise<LocatedAddress | null> {
  let response: Response;
  try {
    response = await fetch(`${base}/v1/roof/locate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ street_address: streetAddress }),
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  const body: unknown = await response.json().catch(() => null);
  if (!body || typeof body !== "object") return null;
  const location = (body as { location?: unknown }).location;
  if (!location || typeof location !== "object") return null;
  const { lat, lon } = location as { lat?: unknown; lon?: unknown };
  if (typeof lat !== "number" || typeof lon !== "number") return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const matchedAddress = (body as { matched_address?: unknown }).matched_address;
  return {
    matchedAddress:
      typeof matchedAddress === "string" && matchedAddress.trim()
        ? matchedAddress.trim()
        : streetAddress,
    lat,
    lon,
    footprint:
      (body as { status?: unknown }).status === "found"
        ? parseLocatedFootprint((body as { footprint?: unknown }).footprint)
        : null,
  };
}

function parseLocatedFootprint(footprint: unknown): LocatedBuilding | null {
  if (!footprint || typeof footprint !== "object") return null;
  const centroid = (footprint as { centroid?: unknown }).centroid;
  if (!centroid || typeof centroid !== "object") return null;
  const { lat, lon } = centroid as { lat?: unknown; lon?: unknown };
  if (typeof lat !== "number" || typeof lon !== "number") return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const candidateId = (footprint as { candidate_id?: unknown }).candidate_id;
  const inside = (footprint as { address_point_inside_footprint?: unknown })
    .address_point_inside_footprint;
  const distance = (footprint as { address_to_footprint_distance_m?: unknown })
    .address_to_footprint_distance_m;
  const sourceId = (footprint as { source_id?: unknown }).source_id;
  const area = (footprint as { area_sqft?: unknown }).area_sqft;
  return {
    lat,
    lon,
    candidateId: typeof candidateId === "string" ? candidateId : null,
    inside: inside === true,
    distanceM: typeof distance === "number" && Number.isFinite(distance) ? distance : null,
    sourceId: typeof sourceId === "string" || typeof sourceId === "number" ? sourceId : null,
    areaSqft: typeof area === "number" && Number.isFinite(area) ? area : null,
  };
}

/** Verify a stored measurement pin against the detection service
 * before a measurement is submitted: ask /locate which footprint
 * the pin point itself selects and require the pin to lie INSIDE
 * that footprint. Returns an error message when the pin is
 * provably NOT on any building outline — the job must not be
 * submitted, because pin steering would measure whichever building
 * the service picks nearest the pin (for 2875 that was 2831 NW
 * 4th St). Returns null when the pin is verified OR when nothing
 * could be proven (no footprint nearby, service unreachable):
 * those cases proceed, and the job itself still fails loudly when
 * no building can be measured. */
export async function verifyPinOnBuilding(
  base: string,
  pin: { lat: number; lon: number },
  streetAddress?: string,
): Promise<string | null> {
  const located = await locateBuildingPin(base, pin, streetAddress);
  if (!located) return null;
  if (located.inside) return null;
  const distance = located.distanceM == null ? "some metres" : `${located.distanceM.toFixed(1)} m`;
  return (
    `The saved pin for this address is not on a building outline — the nearest outline is ` +
    `${distance} away, so measuring now would measure the wrong building. ` +
    `Delete this report and create it again with the pin dragged onto the correct roof, then retry.`
  );
}

/** Ask the detection service which building footprint it would
 * select for a geocoded point (POST /v1/roof/locate — the same
 * candidate lookup + auto-selection the measurement runs, without
 * the LiDAR) and return that footprint's centroid plus the match
 * evidence. The measurement-order form drops pin 1 there so the
 * pin sits on the house instead of the geocoded street point in
 * front of the lot, and the stored pin — the one that steers the
 * measurement — is the point the user actually sees. Callers must
 * check `inside` before trusting the snap: the service
 * auto-selects the best-scoring candidate even when the point is
 * outside every footprint, so a centroid with inside=false can be
 * the NEIGHBOUR's roof (2875 NW 4th St's Census point snaps to
 * 2831). Returns null when the service finds no footprint near
 * the point or cannot be reached; the caller then keeps the
 * geocoded point exactly as before. */
export async function locateBuildingPin(
  base: string,
  point: { lat: number; lon: number },
  streetAddress?: string,
): Promise<LocatedBuilding | null> {
  let response: Response;
  try {
    response = await fetch(`${base}/v1/roof/locate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        lat: point.lat,
        lon: point.lon,
        ...(streetAddress ? { street_address: streetAddress } : {}),
      }),
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  const body: unknown = await response.json().catch(() => null);
  if (!body || typeof body !== "object" || !("status" in body) || body.status !== "found") {
    return null;
  }
  return parseLocatedFootprint((body as { footprint?: unknown }).footprint);
}

/**
 * Submit one analysis job to the detection service and return its
 * job id. Null when the submission itself failed (service
 * restarting, network drop) — the caller resubmits inside its
 * budget. Extracted from requestAnalysis so the server-side
 * finisher tick can submit a job on one tick and poll it on later
 * ticks instead of blocking on the whole measurement.
 */
export async function submitAnalysisJob(
  base: string,
  payload: Record<string, unknown>,
  signal: AbortSignal,
): Promise<{ jobId: string } | { error: string }> {
  let submit: Response;
  try {
    submit = await fetch(`${base}/v1/roof/analyze/jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (cause) {
    if (signal.aborted) throw cause;
    return { error: "" };
  }
  if (submit.status === 202) {
    const body: unknown = await submit.json().catch(() => null);
    if (body && typeof body === "object" && "job_id" in body) {
      return { jobId: String(body.job_id) };
    }
    return { error: "Roof detection request failed (202)." };
  }
  const body: unknown = await submit.json().catch(() => null);
  const detail = body && typeof body === "object" && "detail" in body ? body.detail : null;
  return {
    error: messageFromDetail(detail, `Roof detection request failed (${submit.status}).`),
  };
}

/**
 * One poll of a submitted analysis job. Returns the parsed job, or
 * null when the service lost it (404) or could not be reached —
 * the caller treats a lost job as a resubmit and an unreachable
 * service as a stall, never as a final error.
 *
 * A completed job whose result fails the response schema is
 * neither lost nor stalled: it comes back as `resultError`, one
 * explicit final error. Validation is two-phase — the envelope
 * (with the result opaque) first, the result on its own second —
 * because the old single safeParse of the whole envelope made
 * that case indistinguishable from an unreachable service
 * (job: null either way), so a finished measurement polled as
 * "pending" forever, was silently resubmitted, and never saved
 * (2026-12-14: a completed 18100 SW 139th Ct job whose payload
 * carried an analysis-level scope-review item).
 */
export async function pollAnalysisJob(
  base: string,
  jobId: string,
  signal: AbortSignal,
): Promise<{ status: number; job: RoofAnalysisJob | null; resultError?: string }> {
  let response: Response;
  try {
    response = await fetch(`${base}/v1/roof/analyze/jobs/${jobId}`, { signal });
  } catch (cause) {
    if (signal.aborted) throw cause;
    // A network failure mid-poll usually means the service is
    // restarting; treat it like a stall, not a final error.
    return { status: 0, job: null };
  }
  if (!response.ok) return { status: response.status, job: null };
  const body: unknown = await response.json().catch(() => null);
  const { roofAnalysisJobEnvelopeSchema, roofDetectionResponseSchema } = await import(
    "@/lib/roof-detection"
  );
  const envelope = roofAnalysisJobEnvelopeSchema.safeParse(body);
  if (!envelope.success) return { status: response.status, job: null };
  const { result: rawResult, ...jobFields } = envelope.data;
  if (envelope.data.status !== "complete" || rawResult == null) {
    return { status: response.status, job: { ...jobFields, result: undefined } };
  }
  const result = roofDetectionResponseSchema.safeParse(rawResult);
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue?.path.length ? issue.path.join(".") : "result";
    return {
      status: response.status,
      job: null,
      resultError:
        "The measurement service finished the job, but the result it returned could not be read " +
        `(${where}: ${issue?.message ?? "invalid payload"}), so nothing was saved. Please use Retry.`,
    };
  }
  return { status: response.status, job: { ...jobFields, result: result.data } };
}

/** Run one address analysis hands-off through the jobs API. A failed
 * submission (service restarting, network drop) is retried inside the
 * same resubmit budget as a lost job instead of falling back to the
 * removed synchronous endpoint. */
export async function requestAnalysis(
  base: string,
  payload: Record<string, unknown>,
  signal: AbortSignal,
  onProgress: (progress: AnalysisProgress) => void,
): Promise<AnalysisOutcome> {
  let resubmits = 0;
  let deadline = Date.now() + JOB_DEADLINE_MS;
  const overallDeadline = Date.now() + JOB_TOTAL_BUDGET_MS;
  let lastSubmitMessage: string | null = null;
  for (;;) {
    let jobId: string | null = null;
    const submitted = await submitAnalysisJob(base, payload, signal);
    if ("jobId" in submitted) {
      jobId = submitted.jobId;
    } else if (submitted.error) {
      lastSubmitMessage = submitted.error;
    }
    if (!jobId) {
      resubmits += 1;
      if (resubmits > MAX_JOB_RESUBMITS) {
        return {
          kind: "error",
          message: friendlyMeasurementError(
            lastSubmitMessage ??
              "The measurement service could not accept the measurement job. Wait a minute and try again.",
          ),
        };
      }
      onProgress({
        stage: "resubmitting",
        detail: "The measurement service is restarting — resubmitting automatically…",
        downloadFraction: null,
      });
      deadline = Date.now() + JOB_DEADLINE_MS;
      continue;
    }

    let lost = false;
    // "stalled" = the job stopped advancing (no stage/detail/fraction
    // change for JOB_STALL_TIMEOUT_MS); "too-long" = the total budget
    // ran out while the job was still going. Either ends terminally
    // with a plain-language error and the Retry button — never another
    // automatic resubmit into the same wait.
    let terminal: "stalled" | "too-long" | null = null;
    let lastProgressKey: string | null = null;
    let lastProgressAt = Date.now();
    while (!lost && !terminal) {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (Date.now() > overallDeadline) {
        terminal = "too-long";
        break;
      }
      const polled = await pollAnalysisJob(base, jobId, signal);
      const job = polled.job;
      const pollStatus = polled.status;
      if (pollStatus === 404) {
        lost = true;
      } else if (polled.resultError) {
        // A completed job with an unreadable result is a final
        // error, not a stall: resubmitting would measure the same
        // roof again and land on the same unreadable result.
        return { kind: "error", message: polled.resultError };
      } else if (job?.status === "complete" && job.result) {
        return { kind: "result", body: job.result };
      } else if (job?.status === "failed") {
        const candidates = candidatesFromDetail(job.error_detail);
        if (candidates) {
          return {
            kind: "candidates",
            candidates,
            message: messageFromDetail(
              job.error_detail,
              "Select the correct building outline before running roof analysis.",
            ),
          };
        }
        return {
          kind: "error",
          message: friendlyMeasurementError(
            job.error ??
              messageFromDetail(job.error_detail, "Roof detection could not be completed."),
            job.error_status,
          ),
        };
      } else {
        if (job) {
          // Stall clock: any change in what the service reports counts
          // as progress (a download fraction ticking up, a stage
          // advancing); a frozen report for JOB_STALL_TIMEOUT_MS is a
          // stuck job, not a slow one.
          const progressKey = `${job.stage ?? ""}|${job.detail ?? ""}|${job.download_fraction ?? ""}`;
          if (progressKey !== lastProgressKey) {
            lastProgressKey = progressKey;
            lastProgressAt = Date.now();
          } else if (Date.now() - lastProgressAt > JOB_STALL_TIMEOUT_MS) {
            terminal = "stalled";
            break;
          }
          onProgress({
            stage: job.stage ?? null,
            detail: job.detail ?? null,
            downloadFraction: job.download_fraction ?? null,
          });
        }
        if (Date.now() > deadline) lost = true;
        else await abortableSleep(POLL_INTERVAL_MS, signal);
      }
    }

    if (terminal) {
      return {
        kind: "error",
        message:
          terminal === "too-long"
            ? "The measurement took too long — the service kept working on it for over an hour without finishing. Nothing was measured. Please use Retry."
            : "The measurement stalled — the elevation service stopped responding and the job made no progress for over 10 minutes. Nothing was measured. Please use Retry.",
      };
    }
    if (Date.now() > overallDeadline) {
      return {
        kind: "error",
        message:
          "The measurement took too long — the service kept working on it for over an hour without finishing. Nothing was measured. Please use Retry.",
      };
    }

    resubmits += 1;
    if (resubmits > MAX_JOB_RESUBMITS) {
      return {
        kind: "error",
        message:
          "The measurement service kept restarting during this analysis. Wait a minute and use Retry.",
      };
    }
    onProgress({
      stage: "resubmitting",
      detail: "The measurement service restarted — resubmitting automatically…",
      downloadFraction: null,
    });
    deadline = Date.now() + JOB_DEADLINE_MS;
  }
}
