import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  CloudDownload,
  Loader2,
  MapPin,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { analysisProgressPercent, formatElapsedClock } from "@/lib/analysis-progress";
import {
  detectedFacetsToDrawing,
  structureToDrawing,
  type RoofDetectionResponse,
} from "@/lib/roof-detection";
import {
  friendlyMeasurementError,
  requestAnalysis,
  roofDetectionApiBase,
  verifyPinOnBuilding,
  type AnalysisProgress,
  type BuildingCandidate,
} from "@/lib/roof-analysis";
import { claimReportFinish } from "@/lib/roof-orders.functions";
import type { DetachedStructure, RoofDrawing } from "@/lib/roof-geometry";

type Props = {
  address: string;
  /** The linked report order id, when the workspace is measuring
   * a saved report. The workspace holds the report's DB finish
   * claim while it measures, so the server-side finisher tick
   * does not submit a second job for the same order. */
  reportId?: string | null;
  /** The measurement-order pin recorded on the report, when the
   * order form placed one. Sent to the detection service as
   * pin_lat/pin_lon so footprint selection measures the building
   * the pin sits on rather than the geocoded address point. */
  pointHint?: { lat: number; lon: number } | null;
  /** The measurement-order form's "Include outbuilding" choice
   * recorded on the report. When set, the analysis runs in
   * multi-structure mode: detached structures on the same property
   * are identified and measured separately, and their drawings are
   * handed to onApply alongside the main drawing. */
  includeOutbuilding?: boolean;
  roofType: RoofDrawing["roof_type"];
  /** Bumped by the workspace's failure banner to re-run the
   * measurement after a failed attempt (same address, fresh job). */
  retrySignal?: number;
  onApply: (
    drawing: ReturnType<typeof detectedFacetsToDrawing>,
    detachedStructures?: DetachedStructure[],
  ) => boolean;
};

function CandidateOutline({ candidate }: { candidate: BuildingCandidate }) {
  const ring = candidate.polygon_geojson.coordinates[0] ?? [];
  const xs = ring
    .map(([x]) => x)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const ys = ring
    .map(([, y]) => y)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (xs.length < 3 || ys.length < 3) return <div className="h-20 rounded bg-muted" />;
  const minX = Math.min(...xs),
    maxX = Math.max(...xs);
  const minY = Math.min(...ys),
    maxY = Math.max(...ys);
  const width = Math.max(maxX - minX, 1e-8),
    height = Math.max(maxY - minY, 1e-8);
  const points = ring
    .map(
      ([x = minX, y = minY]) =>
        `${10 + ((x - minX) / width) * 80},${60 - ((y - minY) / height) * 50}`,
    )
    .join(" ");
  return (
    <svg
      viewBox="0 0 100 70"
      role="img"
      aria-label="Building outline preview"
      className="h-20 w-full rounded bg-muted/50"
    >
      <polygon
        points={points}
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  );
}

const STAGE_LABELS: Record<string, string> = {
  queued: "Waiting for a measurement worker…",
  starting: "Starting the measurement…",
  geocoding: "Locating the address…",
  footprint: "Matching the building footprint…",
  lidar: "Reading public LiDAR coverage…",
  downloading_tiles: "Downloading USGS LiDAR tiles…",
  fitting_planes: "Fitting roof planes to the LiDAR points…",
  resubmitting: "Resubmitting the measurement…",
};

export function AutomatedRoofReport({
  address,
  reportId,
  pointHint,
  includeOutbuilding,
  roofType,
  retrySignal = 0,
  onApply,
}: Props) {
  const claimFinishFn = useServerFn(claimReportFinish);
  const [result, setResult] = useState<RoofDetectionResponse | null>(null);
  const [candidates, setCandidates] = useState<BuildingCandidate[]>([]);
  const [progress, setProgress] = useState<AnalysisProgress | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [resultAddress, setResultAddress] = useState("");
  const [errorAddress, setErrorAddress] = useState("");
  const [loadingAddress, setLoadingAddress] = useState("");
  const requestId = useRef(0);
  const activeController = useRef<AbortController | null>(null);
  const autoAnalyzedAddress = useRef("");
  const autoAppliedAddress = useRef("");
  // The measurement result last offered to onApply. The apply
  // effect re-runs whenever its onApply dep changes identity — it
  // is an inline prop, so every parent render recreates it — and a
  // declined or failed apply must not re-prompt on the next render:
  // the user would be stuck answering the same replacement dialog
  // forever (Miramar: every OK failed validation on the overlap,
  // every Cancel declined, and the dialog came straight back). A
  // fresh measurement produces a new result object and is offered
  // again; a re-render with the same result is not.
  const offeredResult = useRef<RoofDetectionResponse | null>(null);
  // Overall-progress clock: the percent is derived from the job's stage
  // (see analysis-progress.ts) and must never rewind within one attempt,
  // so the last shown value and the current stage's start are kept here.
  const progressClock = useRef({
    stage: null as string | null,
    stageSince: 0,
    percent: 0,
    downloadFraction: null as number | null,
  });
  const runStartedAt = useRef(0);
  const [percent, setPercent] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const refreshPercent = useCallback(() => {
    const clock = progressClock.current;
    if (!clock.stageSince) return;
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
    setPercent(next);
    setElapsedSeconds(Math.max(0, (Date.now() - runStartedAt.current) / 1000));
  }, []);

  const handleProgress = useCallback(
    (next: AnalysisProgress) => {
      const clock = progressClock.current;
      if (next.stage === "resubmitting") {
        // A fresh attempt starts: the number restarts honestly with it.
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
      setProgress(next);
      refreshPercent();
    },
    [refreshPercent],
  );

  // Keep the number creeping (and the elapsed clock ticking) between the
  // ~3s job polls, so a long stage never looks frozen.
  useEffect(() => {
    if (!loading) return;
    const timer = window.setInterval(refreshPercent, 1000);
    return () => window.clearInterval(timer);
  }, [loading, refreshPercent]);

  // Cancel work for the previous property and prevent stale responses or loading state.
  useEffect(() => {
    requestId.current += 1;
    activeController.current?.abort();
    activeController.current = null;
    setLoading(false);
    return () => {
      requestId.current += 1;
      activeController.current?.abort();
      activeController.current = null;
      autoAnalyzedAddress.current = "";
    };
  }, [address]);

  const currentAddress = address.trim();
  const visibleResult = resultAddress === currentAddress ? result : null;
  const visibleError = errorAddress === currentAddress ? error : "";
  const visibleCandidates = errorAddress === currentAddress ? candidates : [];
  const isLoading = loading && loadingAddress === currentAddress;
  const isMiramarBenchmark =
    currentAddress.toLowerCase().includes("3062") &&
    currentAddress.toLowerCase().includes("189") &&
    currentAddress.toLowerCase().includes("miramar");

  const analyze = useCallback(
    async (candidateId?: string) => {
      if (!address.trim()) {
        setError("Select a property with a complete street address first.");
        setErrorAddress(currentAddress);
        return;
      }
      activeController.current?.abort();
      const controller = new AbortController();
      activeController.current = controller;
      const activeRequest = ++requestId.current;
      const requestedAddress = address.trim();
      setLoading(true);
      setLoadingAddress(requestedAddress);
      progressClock.current = {
        stage: "queued",
        stageSince: Date.now(),
        percent: 0,
        downloadFraction: null,
      };
      runStartedAt.current = Date.now();
      setPercent(analysisProgressPercent({ status: "queued", stage: "queued" }));
      setElapsedSeconds(0);
      setProgress(null);
      setError("");
      setErrorAddress("");
      setCandidates([]);
      setResult(null);
      setResultAddress("");
      // Hold the report's DB finish claim while this workspace
      // measures, so the server-side finisher tick does not submit
      // a second job for the same order (migration 0091). The
      // claim is best-effort — a claim failure never blocks the
      // measurement — and it is renewed every 5 minutes, because a
      // cold measurement can run longer than the claim's
      // 10-minute TTL. If this tab closes mid-measurement the
      // renewals stop with it and the claim expires on its own,
      // so the tick picks the order up on the next pass.
      const claimOnce = () => {
        if (!reportId) return;
        void claimFinishFn({ data: { id: reportId } }).then(undefined, () => undefined);
      };
      claimOnce();
      const claimTimer = reportId ? window.setInterval(claimOnce, 5 * 60 * 1000) : null;
      const stopClaim = () => {
        if (claimTimer !== null) window.clearInterval(claimTimer);
      };
      // The pin steers footprint selection: a pin that is not on any
      // building outline would silently measure the neighbour (2875
      // NW 4th St's pin sat on 2831). Refuse before submitting when
      // the service proves the pin is off-outline; an unverifiable
      // pin (no outline nearby, service unreachable) still proceeds
      // and the job itself fails loudly if nothing can be measured.
      if (pointHint) {
        const pinError = await verifyPinOnBuilding(
          roofDetectionApiBase(),
          pointHint,
          requestedAddress,
        );
        if (activeRequest !== requestId.current) {
          stopClaim();
          return;
        }
        if (pinError) {
          setError(pinError);
          setErrorAddress(requestedAddress);
          setLoading(false);
          setProgress(null);
          stopClaim();
          return;
        }
      }
      try {
        const outcome = await requestAnalysis(
          roofDetectionApiBase(),
          {
            street_address: requestedAddress,
            ...(candidateId ? { footprint_candidate_id: candidateId } : {}),
            ...(pointHint ? { pin_lat: pointHint.lat, pin_lon: pointHint.lon } : {}),
            ...(includeOutbuilding ? { include_outbuilding: true } : {}),
          },
          controller.signal,
          (next) => {
            if (activeRequest === requestId.current) handleProgress(next);
          },
        );
        if (activeRequest !== requestId.current) return;
        if (outcome.kind === "candidates") {
          if (!candidateId) {
            setCandidates(outcome.candidates);
            setError(outcome.message);
            setErrorAddress(requestedAddress);
          } else {
            throw new Error(outcome.message);
          }
          return;
        }
        if (outcome.kind === "error") throw new Error(outcome.message);
        // Parse at the boundary; never allow unchecked API data into editable roof geometry.
        const { roofDetectionResponseSchema } = await import("@/lib/roof-detection");
        if (activeRequest !== requestId.current) return;
        setCandidates([]);
        setResult(roofDetectionResponseSchema.parse(outcome.body));
        setResultAddress(requestedAddress);
      } catch (cause) {
        if (activeRequest !== requestId.current) return;
        // The service's raw errors (and any error thrown while handling
        // the outcome) are rewritten to plain language before display:
        // a USGS outage must read as one, never as a raw service URL.
        setError(
          friendlyMeasurementError(
            cause instanceof Error ? cause.message : "Roof detection could not be completed.",
          ),
        );
        setErrorAddress(requestedAddress);
      } finally {
        stopClaim();
        if (activeRequest === requestId.current) {
          setLoading(false);
          setProgress(null);
          if (activeController.current === controller) activeController.current = null;
        }
      }
    },
    [
      address,
      currentAddress,
      handleProgress,
      pointHint,
      includeOutbuilding,
      reportId,
      claimFinishFn,
    ],
  );

  // Start public-data analysis once when a new property address is loaded.
  // The manual button remains available for retries; valid LiDAR facets are applied once per address.
  useEffect(() => {
    if (!currentAddress || autoAnalyzedAddress.current === currentAddress) return;
    autoAnalyzedAddress.current = currentAddress;
    void analyze();
  }, [analyze, currentAddress]);

  // A retry requested from the workspace (after a failed attempt):
  // run the same address again as a fresh job, not a no-op — the
  // once-per-address guard above would otherwise swallow it.
  const firstRetrySignal = useRef(retrySignal);
  useEffect(() => {
    if (retrySignal === firstRetrySignal.current) return;
    firstRetrySignal.current = retrySignal;
    if (!currentAddress) return;
    autoAnalyzedAddress.current = currentAddress;
    autoAppliedAddress.current = "";
    void analyze();
  }, [retrySignal, analyze, currentAddress]);

  // Load valid LiDAR facets into a fresh measurement automatically.
  // Existing drawings are protected by the parent workflow's replacement confirmation.
  useEffect(() => {
    if (
      !visibleResult ||
      visibleResult.status !== "lidar_facets" ||
      visibleResult.roof.facets.length === 0 ||
      autoAppliedAddress.current === currentAddress ||
      offeredResult.current === visibleResult
    )
      return;
    // Mark the offer before calling onApply: a declined or failed
    // apply is still an offer, and the effect must not re-prompt
    // for the same result on the next render.
    offeredResult.current = visibleResult;
    try {
      // Multi-structure mode: convert every measured detached
      // structure through the same converter. One structure that
      // fails conversion must not block the main measurement, so
      // failures are skipped individually.
      const detachedStructures: DetachedStructure[] = [];
      for (const structure of visibleResult.structures ?? []) {
        if (structure.role !== "detached" || structure.status !== "lidar_facets") continue;
        try {
          detachedStructures.push({
            label: structure.label,
            candidate_id: structure.candidate_id,
            drawing: structureToDrawing(visibleResult, structure, roofType),
          });
        } catch {
          // Skip the unconvertible structure; the main drawing applies.
        }
      }
      const accepted = onApply(
        detectedFacetsToDrawing(visibleResult, roofType),
        detachedStructures,
      );
      if (accepted) autoAppliedAddress.current = currentAddress;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Detected facets could not be added.");
      setErrorAddress(currentAddress);
    }
  }, [visibleResult, currentAddress, roofType, onApply]);

  return (
    <section className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold">Automatic roof measurement</h3>
          <p className="text-sm text-muted-foreground">
            Checking free public elevation data for this address.
          </p>
        </div>
        <Button onClick={() => void analyze()} disabled={isLoading || !address.trim()}>
          {isLoading ? <Loader2 className="animate-spin" /> : <CloudDownload />}
          {isLoading ? "Measuring…" : "Retry"}
        </Button>
      </div>
      {isLoading && (
        <div className="space-y-2" role="status">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Activity className="size-4 shrink-0" />
              <span>
                {progress?.detail ??
                  (progress?.stage ? STAGE_LABELS[progress.stage] : undefined) ??
                  "Finding available roof data…"}
              </span>
            </div>
            <span className="text-lg font-semibold tabular-nums">{percent}%</span>
          </div>
          <Progress value={percent} aria-label="Measurement progress percent" />
          <p className="text-xs text-muted-foreground">
            Elapsed {formatElapsedClock(elapsedSeconds)} · Large LiDAR downloads can take several
            minutes on a first measurement — the analysis keeps running on the service, no need to
            retry.
          </p>
        </div>
      )}
      {visibleError && (
        <p role="alert" className="text-sm text-destructive">
          {visibleError}
        </p>
      )}
      {visibleCandidates.length > 0 && (
        <div className="space-y-3 rounded-md border border-amber-500/40 p-3">
          <div className="flex items-center gap-2 text-sm font-medium">
            <MapPin className="size-4" /> Choose the correct building
          </div>
          <p className="text-xs text-muted-foreground">
            Review each outline and distance. Selecting confirms only the building footprint; LiDAR
            must still detect the roof planes.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {visibleCandidates.map((candidate, index) => (
              <div
                key={candidate.candidate_id}
                className="space-y-2 rounded-md border border-border p-3"
              >
                <CandidateOutline candidate={candidate} />
                <div className="text-sm font-medium">Building option {index + 1}</div>
                <div className="text-xs text-muted-foreground">
                  {candidate.area_sqft.toLocaleString()} sq ft ground footprint ·{" "}
                  {candidate.address_to_footprint_distance_m.toFixed(1)} m from address pin
                </div>
                {candidate.address_point_inside_footprint && (
                  <div className="text-xs text-emerald-700">Address pin is inside this outline</div>
                )}
                <Button
                  className="w-full"
                  size="sm"
                  onClick={() => void analyze(candidate.candidate_id)}
                  disabled={isLoading}
                >
                  {isLoading ? <Loader2 className="animate-spin" /> : null} Select this building
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}
      {visibleResult && (
        <div className="space-y-3">
          {visibleResult.footprint.address_point_inside_footprint === false &&
            !pointHint &&
            !visibleResult.footprint.point_hint && (
              <div
                role="alert"
                className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm text-amber-800"
              >
                <strong>Verify the selected building before using these measurements.</strong>
                <p className="mt-1">
                  The geocoded address point is outside the selected building outline
                  {visibleResult.footprint.address_to_footprint_distance_m !== undefined
                    ? ` by ${visibleResult.footprint.address_to_footprint_distance_m.toFixed(1)} m`
                    : ""}
                  . The match is approximate; confirm this is the correct property.
                </p>
              </div>
            )}
          {visibleResult.status === "lidar_facets" ? (
            <div className="flex items-start gap-2 text-sm">
              <CheckCircle2 className="mt-0.5 size-4 text-emerald-600" />
              <div>
                <strong>{visibleResult.roof.facet_count} candidate roof facets detected</strong>
                <p className="text-muted-foreground">
                  {visibleResult.roof.total_squares?.toFixed(2)} squares · Dominant pitch{" "}
                  {visibleResult.roof.dominant_pitch_rise_per_12?.toFixed(1)}:12 · Preliminary LiDAR
                  result
                </p>
              </div>
            </div>
          ) : (
            <div className="flex items-start gap-2 text-sm">
              <AlertTriangle className="mt-0.5 size-4 text-amber-600" />
              <div>
                <strong>Footprint found; roof facets were not measurable</strong>
                <p className="text-muted-foreground">{visibleResult.fallback.message}</p>
                <p className="mt-1">
                  Ground footprint: {visibleResult.fallback.footprint_area_sqft.toLocaleString()} sq
                  ft. This is not roof surface area.
                </p>
              </div>
            </div>
          )}
          <details className="rounded-md border border-border px-3 py-2">
            <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
              View technical detection details
            </summary>
            {visibleResult.lidar && (
              <div className="rounded-md border border-border/70 bg-muted/20 p-3 text-sm">
                <strong>Source-data coverage</strong>
                <p className="mt-1 text-muted-foreground">
                  {visibleResult.lidar.building_class_points !== undefined
                    ? `${visibleResult.lidar.building_class_points.toLocaleString()} unique ASPRS class-6 building points${visibleResult.lidar.raw_building_class_points !== undefined ? ` from ${visibleResult.lidar.raw_building_class_points.toLocaleString()} raw tile returns` : ""}`
                    : "Classified building-point total unavailable"}
                  {visibleResult.lidar.tiles_used !== undefined
                    ? ` · ${visibleResult.lidar.tiles_used} LiDAR tiles used`
                    : ""}
                  {visibleResult.lidar.stac_items !== undefined
                    ? ` · ${visibleResult.lidar.stac_items} coverage records searched`
                    : ""}
                </p>
                {visibleResult.lidar.tile_ids_used &&
                  visibleResult.lidar.tile_ids_used.length > 0 && (
                    <div className="mt-2 text-xs">
                      <strong>USGS 3DEP COPC tiles actually read</strong>
                      <ul className="mt-1 list-inside list-disc break-all text-muted-foreground">
                        {visibleResult.lidar.tile_ids_used.map((tileId) => (
                          <li key={tileId}>{tileId}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                {visibleResult.lidar.duplicate_points_removed !== undefined &&
                  visibleResult.lidar.duplicate_points_removed > 0 && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {visibleResult.lidar.duplicate_points_removed.toLocaleString()} overlapping
                      tile duplicates removed before plane fitting
                    </p>
                  )}
                <p className="mt-1 text-xs text-muted-foreground">
                  Point counts describe available source data, not a measurement-confidence score.
                </p>
              </div>
            )}
            {visibleResult.roof.facets.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b text-muted-foreground">
                      <th className="py-2 pr-3">Facet</th>
                      <th className="py-2 pr-3">LiDAR points</th>
                      <th className="py-2 pr-3">Fit RMSE</th>
                      <th className="py-2 pr-3">Area SF</th>
                      <th className="py-2 pr-3">Squares</th>
                      <th className="py-2 pr-3">Pitch</th>
                      <th className="py-2">Azimuth</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleResult.roof.facets.map((facet) => (
                      <Fragment key={facet.id}>
                        <tr className="border-b border-border/60">
                          <td className="py-2 pr-3">{facet.id}</td>
                          <td className="py-2 pr-3 tabular-nums">
                            {facet.point_count.toLocaleString()}
                          </td>
                          <td className="py-2 pr-3 tabular-nums">
                            {facet.fit_rmse_m !== undefined
                              ? `${(facet.fit_rmse_m * 100).toFixed(1)} cm`
                              : "—"}
                          </td>
                          <td className="py-2 pr-3 tabular-nums">{facet.area_sqft.toFixed(1)}</td>
                          <td className="py-2 pr-3 tabular-nums">{facet.squares.toFixed(2)}</td>
                          <td className="py-2 pr-3 tabular-nums">
                            {facet.pitch_rise_per_12.toFixed(1)}:12 (
                            {facet.pitch_degrees.toFixed(1)}°)
                          </td>
                          <td className="py-2 tabular-nums">{facet.azimuth_degrees.toFixed(0)}°</td>
                        </tr>
                        <tr className="border-b border-border/60">
                          <td colSpan={7} className="pb-3 pt-1">
                            <details className="text-xs">
                              <summary className="cursor-pointer text-muted-foreground">
                                View measured facet boundary geometry (latitude, longitude,
                                elevation m)
                              </summary>
                              <pre className="mt-2 max-h-48 overflow-auto rounded bg-muted p-2 text-[11px]">
                                {JSON.stringify(facet.boundary_latlon, null, 2)}
                              </pre>
                            </details>
                          </td>
                        </tr>
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </details>
          {isMiramarBenchmark && (
            <div className="rounded-md border border-border p-3 text-sm">
              <strong>RoofSnap benchmark comparison</strong>
              <p className="mt-1 text-muted-foreground">
                RoofSnap reference: 4,748 sq ft (47.48 squares), main pitch 6/12.
              </p>
              {visibleResult.status === "lidar_facets" &&
              visibleResult.roof.area_sqft !== null &&
              visibleResult.roof.dominant_pitch_rise_per_12 !== null ? (
                <div className="mt-2 grid gap-1 sm:grid-cols-2">
                  <p>
                    LiDAR: <strong>{visibleResult.roof.area_sqft.toLocaleString()} sq ft</strong>
                  </p>
                  <p>
                    Area difference:{" "}
                    <strong>
                      {(visibleResult.roof.area_sqft - 4748).toLocaleString(undefined, {
                        maximumFractionDigits: 1,
                      })}{" "}
                      sq ft ({(((visibleResult.roof.area_sqft - 4748) / 4748) * 100).toFixed(2)}%)
                    </strong>
                  </p>
                  <p>
                    LiDAR dominant pitch:{" "}
                    <strong>{visibleResult.roof.dominant_pitch_rise_per_12.toFixed(1)}:12</strong>
                  </p>
                  <p>
                    Pitch difference:{" "}
                    <strong>
                      {(visibleResult.roof.dominant_pitch_rise_per_12 - 6).toFixed(1)} rise/12
                    </strong>
                  </p>
                </div>
              ) : (
                <p className="mt-2 text-amber-700">
                  Comparison pending: actual LiDAR facets and roof surface area are not available
                  for this run.
                </p>
              )}
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {visibleResult.disclaimer} Edge classifications are estimated from the LiDAR facet
            geometry; review them in the measurement editor before relying on the report.
          </p>
          {visibleResult.roof.facets.length > 0 && (
            <p className="text-sm text-muted-foreground" role="status">
              Preliminary roof planes added. Review the drawing before saving.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
