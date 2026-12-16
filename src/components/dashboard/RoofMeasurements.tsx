import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Play,
  Pause,
  Pencil,
  PencilLine,
  RotateCcw,
  RotateCw,
  Compass,
  FileDown,
  Package,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import {
  drawingSchema,
  roofPreset,
  measureDrawing,
  addressMarkerPosition,
  addressPinPosition,
  measurementPinPosition,
  type RoofDrawing,
} from "@/lib/roof-geometry";
import { calculateRoofSummary, measuredEdgeTotalsToInputs } from "@/lib/roof-calculations";
import {
  aerialGroundPlaneSizeFt,
  housePhotoCenter,
  localPointToLatLon,
  roofCoverFraming,
} from "@/lib/aerial-photo";
import { saveRoofDrawing } from "@/lib/roof-drawing.functions";
import {
  deleteDrawingSample,
  listDrawingSamples,
  saveDrawingSample,
} from "@/lib/drawing-samples.functions";
import { restoreRoofDrawingMedia, type RoofDrawingMedia } from "@/lib/roof-drawing-media";
import { propertiesQuery, customersQuery } from "./foundation-data";
import { automaticMaterialList, type AutomaticMaterialList } from "@/lib/material-order";
import type { RoofOrder } from "./roof-orders-data";
import type { Database } from "@/integrations/supabase/types";
import { AutomatedRoofReport } from "./AutomatedRoofReport";
import { SketchEditor } from "./SketchEditor";
import { requestReportPdfRefresh, useAutoFinishClaim } from "./use-auto-finish";
import { parseIncludeOutbuilding, parseMeasurementPin } from "@/lib/roof-order-notes";
import {
  ALL_STRUCTURES_KEY,
  pickedStructureDrawing,
  structureEntries,
} from "@/lib/roof-structures";
import { REPORT_STATUS_LABELS } from "@/lib/roof-order-schema";
import {
  PLAN_ROTATION_STEP_DEG,
  dragPlanRotationDeg,
  normalizePlanAngleDeg,
  pointerAngleDeg,
} from "@/lib/plan-rotation";
import { loadReportAerial } from "@/lib/report-aerial.functions";
import { ROOF_FEATURE_LEGEND } from "@/lib/roof-feature-styles";
import { isSamePropertyAddress, pickDisplayAddress } from "@/lib/roof-address-display";
import { refreshFieldsOf } from "@/lib/report-refresh";
import { ReportConfidenceBadge } from "./ReportConfidenceBadge";
import {
  getMeasurementActivitySnapshot,
  subscribeMeasurementActivity,
} from "@/lib/measurement-activity";
import { DrawingErrorBoundary } from "./DrawingErrorBoundary";
import {
  HousePhotoView,
  NAIP_AERIAL_SOURCE_LABEL,
  WorkspaceViewTabs,
  type HousePhotoOverlay,
  type HousePhotoState,
  type WorkspaceView,
} from "./HousePhotoView";
const Scene = lazy(() => import("./RoofScene"));
// The gable preset is the editor's blank canvas only: a starting
// shape to draw on, never a measurement. Until a real measurement
// exists (a saved drawing, an applied automatic run, or the owner's
// own edit) every number on screen stays at 0 / "—" — see
// hasMeasurement below. Showing the preset's 1,341.6 sq ft and
// 6.00:12 pitch as if measured is exactly what put fake numbers in
// front of Fredy on 2026-11-30.
const initial = roofPreset("gable");
type Media = RoofDrawingMedia;
export function RoofMeasurements({
  report,
  initialDrawing = null,
  startInSketchEditor = false,
  onSketchEditorRequestHandled,
}: {
  report?: RoofOrder;
  initialDrawing?: Database["public"]["Tables"]["roof_drawings"]["Row"] | null;
  /**
   * Open the sketch editor as soon as the workspace mounts — the
   * measurements list's "Edit sketch" action lands here with this
   * set, so the action takes the owner into the workspace with the
   * editor open on this report's drawing instead of mounting the
   * editor as a bare overlay over the list (Fredy, 2026-12-04:
   * "it opens in the same tab and I can't do anything since it is
   * not a workspace"). The parent clears the request through
   * onSketchEditorRequestHandled so later plain workspace visits
   * do not reopen the editor.
   */
  startInSketchEditor?: boolean;
  onSketchEditorRequestHandled?: () => void;
}) {
  const stored = drawingSchema.safeParse(initialDrawing?.geometry);
  const starting = stored.success ? stored.data : { ...initial, notes: report?.notes ?? "" };
  const properties = useQuery(propertiesQuery),
    customers = useQuery(customersQuery),
    qc = useQueryClient();
  const saveFn = useServerFn(saveRoofDrawing);
  const reportAerialFn = useServerFn(loadReportAerial);
  const listSamplesFn = useServerFn(listDrawingSamples);
  const saveSampleFn = useServerFn(saveDrawingSample);
  const deleteSampleFn = useServerFn(deleteDrawingSample);
  // Draw-sample sketches for this report: the sketch editor's
  // "Draw sample" mode lists/saves/deletes through these. Samples
  // are separate artifacts (crm_drawing_samples) — saving one
  // never touches the drawing revision flow above.
  const samplesQuery = useQuery({
    queryKey: ["drawing-samples", report?.id ?? ""],
    queryFn: () => listSamplesFn({ data: { report_order_id: report!.id } }),
    enabled: Boolean(report?.id),
  });
  // One finisher: while this workspace is open it owns its report —
  // the claim keeps the background auto-finish engine from starting
  // the same report — and the workspace itself never generates or
  // attaches the report PDF. When a save lands, save() hands the
  // PDF step to the engine by releasing the claim (plus a refresh
  // intent when the save superseded a PDF already on file). Two
  // chains writing the same report used to stale each other's
  // attaches into terminal errors for finished reports.
  const releaseFinishClaim = useAutoFinishClaim(report?.id ?? null);
  const userEditedDrawing = useRef(false);
  // The sketch editor lives in the workspace: it opens over the
  // workspace (never over the measurements list), edits the
  // workspace's own drawing state, and its Done saves through the
  // workspace's save path below. It starts open when the list's
  // "Edit sketch" action requested it for this report.
  const [sketchEditorOpen, setSketchEditorOpen] = useState(() =>
    Boolean(startInSketchEditor && initialDrawing),
  );
  useEffect(() => {
    if (startInSketchEditor) onSketchEditorRequestHandled?.();
    // Consumed once on mount: the parent clears its pending request
    // so a later plain visit to this workspace does not reopen the
    // editor unasked.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The Draw sample studio is a screen of its own, next to the
  // sketch editor: Fredy (2026-12-08) tapped "Draw sample" inside
  // the editor and, because it only flipped a mode in the same
  // screen, read it as broken. The workspace now owns the studio's
  // open state — the editor's button and the workspace header both
  // navigate here, and the studio's Back returns here.
  const [sampleStudioOpen, setSampleStudioOpen] = useState(false);
  // Hands-off flow: when the automated measurement applies a drawing
  // inside a report workspace, the revision save runs by itself and
  // the material list is built from the saved drawing — no Save
  // click needed. The report PDF is the engine's step (see above).
  const autoSaveArmed = useRef(false);
  const [autoSaving, setAutoSaving] = useState(false);
  const [autoMaterials, setAutoMaterials] = useState<AutomaticMaterialList | null>(null);
  const [d, setD] = useState<RoofDrawing>(starting),
    [selected, setSelected] = useState(starting.planes[0]?.id ?? ""),
    [property] = useState(report?.property_id ?? ""),
    [title] = useState(report?.title ?? "Roof measurement report"),
    [parent, setParent] = useState<string | null>(initialDrawing?.id ?? null),
    [dirty, setDirty] = useState(!initialDrawing),
    [busy, setBusy] = useState(false),
    [view, setView] = useState<WorkspaceView>("photo"),
    [autoRotate, setAutoRotate] = useState(true),
    // 2D Plan rotation (view-only, session state): how far the plan
    // is turned from north-up, and whether drag-to-rotate mode owns
    // the pointer. Never saved — the drawing and PDF keep north-up.
    [planRotationDeg, setPlanRotationDeg] = useState(0),
    [planRotateActive, setPlanRotateActive] = useState(false),
    [fit, setFit] = useState(0),
    [zoomDirection, setZoomDirection] = useState<"in" | "out">("in"),
    [zoomKey, setZoomKey] = useState(0),
    [media] = useState<Media[]>(() => restoreRoofDrawingMedia(initialDrawing?.media));
  const [aerialImageUrl, setAerialImageUrl] = useState("");
  // Has a real measurement: a saved drawing that parsed, an
  // automatic run Fredy applied, or his own edit. False while the
  // workspace only holds the starter preset — the numbers below are
  // gated on this, never on the preset.
  const [hasMeasurement, setHasMeasurement] = useState(stored.success);
  // The last automatic-measurement failure surfaced in this
  // workspace (a validation failure in onApply, or the background
  // engine's terminal outcome for this report). Shown with a retry
  // instead of the preset numbers.
  const [applyError, setApplyError] = useState<string | null>(null);
  const [retrySignal, setRetrySignal] = useState(0);
  const [suppressedEngineMessage, setSuppressedEngineMessage] = useState<string | null>(null);
  // Multi-structure picker: "main" (the report's own drawing), a
  // detached structure's candidate key, or "all" (combined view).
  // Picking swaps the displayed drawing + measurements instantly
  // from the stored per-structure data — nothing is re-measured.
  const [pickedStructureKey, setPickedStructureKey] = useState("main");
  const aerialGroundImage = media.find(
    (item) =>
      item.category === "aerial" &&
      item.source === "USGS National Map NAIP imagery" &&
      Number.isFinite(item.latitude) &&
      Number.isFinite(item.longitude),
  );
  const aerialImageCenter =
    aerialGroundImage && d.geo_reference
      ? addressPinPosition({
          addressLatitude: aerialGroundImage.latitude!,
          addressLongitude: aerialGroundImage.longitude!,
          originLatitude: d.geo_reference.originLatitude,
          originLongitude: d.geo_reference.originLongitude,
        })
      : null;
  useEffect(() => {
    const aerial = media.find((item) => item.category === "aerial");
    if (!aerial) {
      setAerialImageUrl("");
      return;
    }
    let active = true;
    void supabase.storage
      .from("roof-job-photos")
      .createSignedUrl(aerial.path, 300)
      .then(({ data, error }) => {
        if (active) setAerialImageUrl(error ? "" : (data?.signedUrl ?? ""));
      });
    return () => {
      active = false;
    };
  }, [media]);
  // House photo view: the workspace opens on the property's actual
  // aerial photo — the same photo the automatic flow prints on the
  // report PDF cover. Resolution follows the cover's own chain:
  // the cover photo cached with the report first, then a fresh
  // fetch through the same server function + framing the PDF
  // export uses (client stitch as fallback). A stored aerial
  // saved with the drawing is the LAST resort, not the first: the
  // stored items are legacy USGS NAIP imports (~1 m/px, no
  // recorded window, so no pin or framing can be drawn on them),
  // and letting one pre-empt the chain showed Fredy a blurry
  // photo while the sharp cover photo sat unused (Dec 14). A
  // photo fetched fresh is cached next to the report PDF so
  // reopening the report shows it instantly. View-only: nothing
  // here saves a drawing or touches the automatic measurement
  // chain.
  const [photo, setPhoto] = useState<HousePhotoState>({ status: "loading" });
  const viewPicked = useRef(false);
  // In-flight 2D Plan rotate drag: the pointer's angle around the
  // viewport centre when the drag began, and the rotation then.
  const planDrag = useRef<{
    pointerId: number;
    centerX: number;
    centerY: number;
    startPointerDeg: number;
    startRotationDeg: number;
  } | null>(null);
  const storedAerialItem = media.find((item) => item.category === "aerial");
  const coverFraming = roofCoverFraming(d);
  // The photo centres on the drawing when it has coordinates, else
  // on the report's measurement pin: a failed measurement leaves the
  // workspace without a drawing, and without this fallback the photo
  // fetch is never attempted at all.
  const measurementPin = report ? parseMeasurementPin(report.notes) : null;
  const photoCenter = housePhotoCenter(d, measurementPin);
  const coverLatitude = photoCenter?.latitude;
  const coverLongitude = photoCenter?.longitude;
  // Geographic registration for the house-photo view: the window
  // the fetch below centres on (the cached cover was fetched for
  // the same window — report generation centres it with the same
  // framing function), the pin to mark on the photo, and the
  // house's own rectangle inside the window, so the view can open
  // framed on the house with the pin on it. The pin is the order's
  // confirmed measurement pin when the report recorded one, else
  // the measured footprint's centroid. With no measured roof yet
  // the pin still gets a framing box of its own, so the photo
  // opens on the property instead of the whole window. A stored
  // aerial item records no window size, so the effect attaches
  // this overlay only to the cached-cover and fresh-fetch
  // resolutions, never to the stored item.
  const photoPinLatLon = measurementPin
    ? { latitude: measurementPin.lat, longitude: measurementPin.lon }
    : d.geo_reference
      ? localPointToLatLon(
          d.geo_reference,
          addressMarkerPosition(d) ?? addressPinPosition(d.geo_reference),
        )
      : null;
  const photoOverlay: HousePhotoOverlay | undefined =
    coverLatitude !== undefined && coverLongitude !== undefined
      ? {
          centerLatitude: coverLatitude,
          centerLongitude: coverLongitude,
          halfExtentMeters: coverFraming?.halfExtentMeters ?? 42,
          pin: photoPinLatLon,
          house: coverFraming
            ? {
                centerLatitude: coverFraming.latitude,
                centerLongitude: coverFraming.longitude,
                widthMeters: coverFraming.roofWidthMeters,
                heightMeters: coverFraming.roofHeightMeters,
              }
            : photoPinLatLon
              ? {
                  centerLatitude: photoPinLatLon.latitude,
                  centerLongitude: photoPinLatLon.longitude,
                  widthMeters: 30,
                  heightMeters: 30,
                }
              : null,
        }
      : undefined;
  const photoKey = [
    storedAerialItem?.path ?? "",
    report?.id ?? "",
    coverLatitude?.toFixed(6) ?? "",
    coverLongitude?.toFixed(6) ?? "",
    coverFraming?.halfExtentMeters?.toFixed(1) ?? "",
  ].join("|");
  useEffect(() => {
    let active = true;
    let objectUrl = "";
    const showObjectUrl = (blob: Blob, source: string, overlay?: HousePhotoOverlay) => {
      objectUrl = URL.createObjectURL(blob);
      if (active)
        setPhoto({
          status: "ready",
          url: objectUrl,
          source,
          ...(overlay ? { overlay } : {}),
        });
    };
    setPhoto({ status: "loading" });
    void (async () => {
      const cachePath = report?.id ? `roof-report/${report.id}/aerial-cover.jpg` : null;
      if (cachePath) {
        const { data: cached, error } = await supabase.storage
          .from("roofing-proposals")
          .download(cachePath);
        if (active && !error && cached) {
          showObjectUrl(cached, NAIP_AERIAL_SOURCE_LABEL, photoOverlay);
          return;
        }
      }
      if (coverLatitude !== undefined && coverLongitude !== undefined) {
        let bytes: Uint8Array | null = null;
        let source = NAIP_AERIAL_SOURCE_LABEL;
        let cacheable = false;
        try {
          const result = await reportAerialFn({
            data: {
              latitude: coverLatitude,
              longitude: coverLongitude,
              ...(coverFraming ? { halfExtentMeters: coverFraming.halfExtentMeters } : {}),
            },
          });
          if ("imageBase64" in result && result.imageBase64) {
            const binary = atob(result.imageBase64);
            bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            cacheable = true;
            // The server chain names the imagery that actually
            // produced the photo (county GIS / USDA NAIP) — show
            // that attribution, not the generic fallback label.
            if ("source" in result && typeof result.source === "string" && result.source)
              source = result.source;
          }
        } catch {
          // Fall through to the client-side stitch, like report generation.
        }
        if (!bytes) {
          try {
            const { fetchAerialPhoto } = await import("@/lib/aerial-photo");
            const stitched = await fetchAerialPhoto(
              coverLatitude,
              coverLongitude,
              coverFraming?.halfExtentMeters,
            );
            if (stitched) {
              bytes = stitched.bytes;
              source = stitched.source;
            }
          } catch {
            // Imagery is best-effort; the photo view degrades honestly.
          }
        }
        if (bytes) {
          const blob = new Blob([Uint8Array.from(bytes)], { type: "image/jpeg" });
          showObjectUrl(blob, source, photoOverlay);
          if (cacheable && cachePath) {
            void supabase.storage
              .from("roofing-proposals")
              .upload(cachePath, blob, { contentType: "image/jpeg", upsert: true })
              .then(undefined, () => undefined);
          }
          return;
        }
      }
      // Last resort: a stored aerial saved with the drawing (the
      // legacy USGS NAIP imports). It carries no recorded window,
      // so it shows plain — no pin, no framing — exactly as it
      // always has; it only reaches the screen when the cover
      // chain produced nothing.
      if (storedAerialItem) {
        const { data, error } = await supabase.storage
          .from("roof-job-photos")
          .createSignedUrl(storedAerialItem.path, 300);
        if (active && !error && data?.signedUrl) {
          setPhoto({
            status: "ready",
            url: data.signedUrl,
            source: storedAerialItem.source ?? "Aerial photo",
          });
          return;
        }
      }
      if (active) setPhoto({ status: "unavailable" });
    })();
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
    // reportAerialFn is a stable server-fn handle; the photo key
    // captures every input that can change the resolved photo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photoKey]);
  // Until Fredy picks a view himself, a property with no aerial
  // photo opens on the 3D house instead of an empty photo pane.
  useEffect(() => {
    if (photo.status === "unavailable" && !viewPicked.current) setView("3d");
  }, [photo.status]);
  // The 3D/2D scene's ground: the same resolved photo the House
  // photo view shows, whenever that photo carries its geographic
  // window (the cached-cover and fresh-fetch resolutions). The
  // ground plane is sized to the window and centred on it, so the
  // house sits on the photo in the scene exactly as the pin sits
  // on it in the photo view — before this, the scene's only ground
  // was the stored NAIP import on a fixed 120 m plane. A photo
  // resolved from a stored aerial item carries no window, so the
  // scene keeps that item's own ground path (its recorded centre,
  // the historical plane) for those drawings.
  const coverGround =
    photo.status === "ready" && photo.overlay && d.geo_reference
      ? {
          url: photo.url,
          center: addressPinPosition({
            addressLatitude: photo.overlay.centerLatitude,
            addressLongitude: photo.overlay.centerLongitude,
            originLatitude: d.geo_reference.originLatitude,
            originLongitude: d.geo_reference.originLongitude,
          }),
          sizeFt: aerialGroundPlaneSizeFt(photo.overlay.halfExtentMeters),
        }
      : null;
  function edit(next: RoofDrawing) {
    userEditedDrawing.current = true;
    setHasMeasurement(true);
    setD({ ...next, verified: false });
    setDirty(true);
  }
  let measurement: ReturnType<typeof measureDrawing> | null = null;
  let error = "";
  try {
    measurement = measureDrawing(d);
  } catch (e) {
    error = e instanceof Error ? e.message : "Check drawing geometry";
  }
  // A report with no saved drawing opens on a blank 40 x 30 ft
  // pitch-6 gable template so the sketch editor has something to
  // draw on. That template is NOT a measurement: its 1,341.6 sq ft,
  // 2 planes and 6.00:12 pitch are the preset's own dimensions, and
  // showing them under "Measured roof area" is how 2875 NW 4th St
  // was read as a finished report. Until a real measurement is
  // applied or the owner draws, show the not-yet-measured state
  // instead of the template's numbers. (save() already refuses to
  // persist an untouched template; this gates the display.)
  const isBlankTemplate = !initialDrawing && !userEditedDrawing.current;
  const roofSummary = measurement
    ? calculateRoofSummary({
        facets: measurement.planes.map((p) => ({
          id: p.id,
          name: p.name,
          surfaceAreaSqFt: p.area,
          pitchRisePer12: p.pitch,
        })),
        edges: measuredEdgeTotalsToInputs(measurement.edges),
        wastePercent: d.waste,
      })
    : null;
  // Multi-structure display: the picker swaps which structure's
  // drawing the scene, headline stats and plane table describe.
  // Saving, the material list and the report PDF on file always stay
  // with the main drawing `d` — the picker is display-only.
  const entries = structureEntries(d);
  const picked = pickedStructureDrawing(entries, pickedStructureKey);
  const displayDrawing = picked?.drawing ?? d;
  // The confidence badge's order-level signal (CRM improvement #3):
  // the refresh sweep's durable state for this report, read the same
  // way the report cards read it. The drawing-level signals come
  // from the displayed drawing itself.
  const reportRefreshState = report
    ? refreshFieldsOf(report as unknown as Record<string, unknown>).refresh_state
    : null;
  // The order's confirmed measurement pin for the 3D/2D scene, in
  // drawing coordinates — the scene marks it instead of the
  // footprint centroid. Only for the main drawing: a picked
  // structure's view keeps the centroid marker, since the recorded
  // pin belongs to the main building's report.
  const scenePin = picked ? null : measurementPinPosition(d, measurementPin);
  let displayMeasurement: ReturnType<typeof measureDrawing> | null = measurement;
  if (picked) {
    try {
      displayMeasurement = measureDrawing(displayDrawing);
    } catch {
      displayMeasurement = null;
    }
  }
  const displaySummary = picked
    ? displayMeasurement
      ? calculateRoofSummary({
          facets: displayMeasurement.planes.map((p) => ({
            id: p.id,
            name: p.name,
            surfaceAreaSqFt: p.area,
            pitchRisePer12: p.pitch,
          })),
          edges: measuredEdgeTotalsToInputs(displayMeasurement.edges),
          wastePercent: displayDrawing.waste,
        })
      : null
    : roofSummary;
  const pickChangeSeen = useRef(false);
  useEffect(() => {
    if (!pickChangeSeen.current) {
      pickChangeSeen.current = true;
      return;
    }
    setSelected(displayDrawing.planes[0]?.id ?? "");
    setFit((value) => value + 1);
    // Only the pick itself reframes the view; displayDrawing is
    // derived from it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedStructureKey]);
  const propertyRow = properties.data?.find((p) => p.id === property),
    customer = customers.data?.find((c) => c.id === propertyRow?.customer_id);
  const workspaceAddress = report?.address?.trim() || propertyRow?.address?.trim() || "";
  // The address is shown exactly once in this header, big and bold,
  // in its short form — the fullest stored spelling wins (the one
  // carrying the ZIP). The report title, the report address and the
  // property address are three spellings of the same property, and a
  // placeholder customer named with the address is a fourth: none of
  // them is printed again in the subtitle below the heading.
  const displayAddress = pickDisplayAddress([workspaceAddress, title]);
  const customerIsAddress =
    !!customer && isSamePropertyAddress(customer.name, workspaceAddress || title);
  async function persistDrawing(drawingToSave: RoofDrawing): Promise<boolean> {
    if (report && !initialDrawing && !parent && !userEditedDrawing.current) {
      toast.error("Run the automatic measurement before saving this report");
      return false;
    }
    let nextMeasurement: ReturnType<typeof measureDrawing> | null = null;
    try {
      nextMeasurement = measureDrawing(drawingToSave);
    } catch {
      nextMeasurement = null;
    }
    if (!nextMeasurement || !property) {
      toast.error("Choose a property and correct the drawing first");
      return false;
    }
    setBusy(true);
    try {
      const row = await saveFn({
        data: {
          property_id: property,
          title,
          geometry: drawingToSave,
          parent_id: parent,
          media,
          ...(report ? { report_order_id: report.id } : {}),
        },
      });
      setParent(row.id);
      setDirty(false);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["roof-drawings"] }),
        qc.invalidateQueries({ queryKey: ["roof-report-orders"] }),
      ]);
      toast.success(`Drawing revision ${row.revision} saved`);
      if (report) {
        // Hand the PDF step to the background engine (one finisher):
        // releasing the claim lets its drawing-saved → PDF path run
        // for the revision just saved, and when this save superseded
        // a PDF already on file, the refresh intent has the engine
        // regenerate it from the new drawing.
        if (report.file_path) requestReportPdfRefresh(report.id, row.id);
        releaseFinishClaim();
      }
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save drawing");
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function save(): Promise<boolean> {
    return persistDrawing(d);
  }
  // Sketch editor Done: the edited drawing becomes the workspace's
  // drawing and is saved through the exact same path as every other
  // workspace save (a new immutable revision, the query
  // invalidations, and the PDF hand-off to the one finisher). A hand
  // edit also retires the detection service's edge totals
  // (service_edge_lengths_lf): they classified the seams of the
  // drawing as detected, so once a person changes the geometry the
  // edited drawing is the only truth, and the material list and the
  // report PDF derive their edge totals from it. Cancel and
  // Done-with-no-edits just close the editor.
  async function handleSketchEditorDone(next: RoofDrawing, changed: boolean) {
    setSketchEditorOpen(false);
    if (!changed) return;
    const { service_edge_lengths_lf: _serviceTotals, ...editedGeometry } = next;
    const editedDrawing: RoofDrawing = { ...editedGeometry, verified: false };
    userEditedDrawing.current = true;
    setD(editedDrawing);
    setSelected(editedDrawing.planes[0]?.id ?? "");
    setDirty(true);
    await persistDrawing(editedDrawing);
  }
  const saveRef = useRef(save);
  saveRef.current = save;
  // Run the armed hands-off save once the automated drawing is in the
  // editor and measurable. The flag is consumed before saving so the
  // effect cannot loop; a failed save is surfaced by save()'s toast.
  useEffect(() => {
    if (!autoSaveArmed.current || !report || !dirty || busy || autoSaving) return;
    if (!measurement || !property) return;
    autoSaveArmed.current = false;
    setAutoSaving(true);
    void (async () => {
      const saved = await saveRef.current();
      if (saved) {
        try {
          setAutoMaterials(automaticMaterialList(d));
        } catch {
          setAutoMaterials(null);
        }
        toast.success(
          "Measurement saved and material list built automatically — the report PDF is finishing in the background.",
        );
      }
      setAutoSaving(false);
    })();
  }, [autoSaving, busy, d, dirty, measurement, property, report]);
  async function downloadAutoTakeoff() {
    if (!autoMaterials || !autoMaterials.lines.length) return;
    try {
      const [{ materialTakeoffPdf }, { downloadPdf }] = await Promise.all([
        import("@/lib/material-order-pdf"),
        import("./proposal-data"),
      ]);
      const bytes = await materialTakeoffPdf({
        title,
        source: "Automatic measurement — generated from the saved roof drawing",
        report: autoMaterials.report,
        lines: autoMaterials.lines,
        warnings: autoMaterials.warnings,
      });
      downloadPdf(bytes, `Material Takeoff - ${title}`);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not generate material takeoff PDF",
      );
    }
  }
  const statusLabel = report
    ? (REPORT_STATUS_LABELS[report.status as keyof typeof REPORT_STATUS_LABELS] ?? report.status)
    : null;
  const reportDate = report
    ? new Date(report.created_at).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : null;
  // Subtitle parts after the address heading: a real customer name
  // only (never the address again), then status and date.
  const subtitleParts = [
    customer?.name && !customerIsAddress ? customer.name : null,
    statusLabel,
    reportDate,
  ].filter((part): part is string => Boolean(part));
  // The background engine's terminal outcome for this report, when
  // it failed before the workspace opened: the engine records it in
  // the measurement-activity store ("Automatic measurement stopped:
  // …" on the report card), but the workspace never read it — so
  // opening the report showed the preset numbers with no error.
  // A failed/attention entry survives the workspace's claim (only
  // running entries are forgotten on hand-off), so it is still here
  // to display. A fresh page load has an empty store, but then the
  // workspace's own automatic run fails the same way and sets
  // applyError instead.
  const activitySnapshot = useSyncExternalStore(
    subscribeMeasurementActivity,
    getMeasurementActivitySnapshot,
    getMeasurementActivitySnapshot,
  );
  const engineFailure =
    report && !hasMeasurement
      ? activitySnapshot.find(
          (entry) =>
            entry.id === report.id && (entry.status === "failed" || entry.status === "attention"),
        )
      : undefined;
  const engineFailureMessage =
    engineFailure?.message && engineFailure.message !== suppressedEngineMessage
      ? engineFailure.message
      : null;
  // This workspace's own failed apply takes precedence; either way
  // the failure is shown with its reason and a retry, and the
  // numbers stay at 0 until a measurement succeeds.
  const failureMessage = applyError ?? engineFailureMessage;
  function retryMeasurement() {
    setApplyError(null);
    if (engineFailure?.message) setSuppressedEngineMessage(engineFailure.message);
    setRetrySignal((value) => value + 1);
  }
  // Draw-sample wiring shared by the sketch editor and the Draw
  // sample studio (both mount SketchEditor): samples persist
  // through these server functions into crm_drawing_samples and
  // never touch the drawing revision flow. Only a saved report has
  // samples; without one neither surface offers the tool.
  const sampleProps = report
    ? {
        sampleTitle: title,
        samples: {
          items: samplesQuery.data ?? [],
          onSave: async (input: {
            name: string;
            strokes: import("@/lib/drawing-samples").SampleStroke[];
          }) => {
            try {
              await saveSampleFn({
                data: {
                  property_id: report.property_id,
                  report_order_id: report.id,
                  source_drawing_id: parent ?? undefined,
                  name: input.name,
                  strokes: input.strokes,
                },
              });
              toast.success("Sample saved — it never changes the measured drawing");
              await qc.invalidateQueries({ queryKey: ["drawing-samples", report.id] });
            } catch (e) {
              toast.error(e instanceof Error ? e.message : "Could not save the sample");
              throw e;
            }
          },
          onDelete: async (id: string) => {
            try {
              await deleteSampleFn({ data: { sample_id: id } });
              toast.success("Sample deleted");
              await qc.invalidateQueries({ queryKey: ["drawing-samples", report.id] });
            } catch (e) {
              toast.error(e instanceof Error ? e.message : "Could not delete the sample");
              throw e;
            }
          },
        },
      }
    : null;
  return (
    <div>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-2xl font-extrabold text-foreground">{displayAddress || title}</h2>
          {subtitleParts.length > 0 && (
            <p className="mt-1 text-sm text-muted-foreground">{subtitleParts.join(" · ")}</p>
          )}
        </div>
        {parent && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              title="Edit sketch in the workspace"
              onClick={() => setSketchEditorOpen(true)}
            >
              <Pencil /> Edit sketch
            </Button>
            {report && (
              <Button
                variant="outline"
                title="Open the Draw sample screen for this measurement"
                onClick={() => setSampleStudioOpen(true)}
              >
                <PencilLine /> Draw sample
              </Button>
            )}
          </div>
        )}
      </div>
      <div className="min-w-0 border-b border-border">
        {entries.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-3">
            <span className="text-xs font-medium text-muted-foreground">Structure</span>
            {entries.map((entry) => (
              <Button
                key={entry.key}
                size="sm"
                variant={pickedStructureKey === entry.key ? "secondary" : "ghost"}
                onClick={() => setPickedStructureKey(entry.key)}
              >
                {entry.label}
              </Button>
            ))}
            <Button
              size="sm"
              variant={pickedStructureKey === ALL_STRUCTURES_KEY ? "secondary" : "ghost"}
              onClick={() => setPickedStructureKey(ALL_STRUCTURES_KEY)}
            >
              All structures
            </Button>
            <span className="text-xs text-muted-foreground">
              {picked
                ? `Showing ${picked.label.toLowerCase()} — the drawing and measurements update automatically.`
                : "Showing the main house."}
            </span>
          </div>
        )}
        <div className="flex items-center justify-between border-b border-border py-3">
          <div className="flex gap-2">
            <WorkspaceViewTabs
              view={view}
              onChange={(next) => {
                viewPicked.current = true;
                if (next !== "plan") setPlanRotateActive(false);
                setView(next);
              }}
            />
            <Button
              size="icon"
              variant="outline"
              title="Zoom in"
              aria-label="Zoom in on roof drawing"
              onClick={() => {
                setZoomDirection("in");
                setZoomKey((key) => key + 1);
              }}
            >
              <ZoomIn />
            </Button>
            <Button
              size="icon"
              variant="outline"
              title="Zoom out"
              aria-label="Zoom out on roof drawing"
              onClick={() => {
                setZoomDirection("out");
                setZoomKey((key) => key + 1);
              }}
            >
              <ZoomOut />
            </Button>
          </div>
          {view === "3d" && (
            <Button
              size="sm"
              variant={autoRotate ? "secondary" : "outline"}
              onClick={() => setAutoRotate((value) => !value)}
              aria-label={
                autoRotate ? "Pause automatic 3D rotation" : "Start automatic 3D rotation"
              }
              title={autoRotate ? "Pause automatic rotation" : "Start automatic rotation"}
            >
              {autoRotate ? <Pause /> : <Play />}
              {autoRotate ? "Pause rotation" : "Auto rotate"}
            </Button>
          )}
          {view === "plan" && (
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant={planRotateActive ? "secondary" : "outline"}
                aria-pressed={planRotateActive}
                aria-label="Rotate plan by dragging"
                title="Drag on the plan to rotate it"
                onClick={() => setPlanRotateActive((value) => !value)}
              >
                <RotateCw />
                Rotate
              </Button>
              <Button
                size="sm"
                variant="outline"
                aria-label="Rotate plan by -15 degrees"
                title="Rotate plan −15°"
                onClick={() =>
                  setPlanRotationDeg((deg) => normalizePlanAngleDeg(deg - PLAN_ROTATION_STEP_DEG))
                }
              >
                −15°
              </Button>
              <span
                className="min-w-10 text-center text-sm tabular-nums"
                aria-label="Current plan rotation"
              >
                {Math.round(normalizePlanAngleDeg(planRotationDeg))}°
              </span>
              <Button
                size="sm"
                variant="outline"
                aria-label="Rotate plan by +15 degrees"
                title="Rotate plan +15°"
                onClick={() =>
                  setPlanRotationDeg((deg) => normalizePlanAngleDeg(deg + PLAN_ROTATION_STEP_DEG))
                }
              >
                +15°
              </Button>
              <Button
                size="icon"
                variant="ghost"
                title="Reset plan rotation (north up)"
                aria-label="Reset plan rotation"
                onClick={() => setPlanRotationDeg(0)}
              >
                <Compass />
              </Button>
            </div>
          )}
          <Button
            size="icon"
            variant="ghost"
            title="Fit drawing"
            aria-label="Fit drawing"
            onClick={() => setFit((f) => f + 1)}
          >
            <RotateCcw />
          </Button>
        </div>
        <p className="px-3 py-2 text-xs text-muted-foreground">
          House photo shows the actual aerial photo of this property — the same photo printed on the
          report cover. 3D House shows a simplified building mass beneath the measured roof. 2D Plan
          shows the roof from directly above; its Rotate control turns the plan to match how you're
          looking at the house. The building shape is generated from measured roof geometry, not a
          photorealistic model of the actual home.
        </p>
        <div className="relative h-[440px] min-w-0 bg-muted sm:h-[560px]">
          {view === "photo" ? (
            <HousePhotoView
              photo={photo}
              zoomDirection={zoomDirection}
              zoomKey={zoomKey}
              fitKey={fit}
            />
          ) : (
            <DrawingErrorBoundary>
              <Suspense
                fallback={<p className="p-8 text-muted-foreground">Loading drawing workspace…</p>}
              >
                <Scene
                  drawing={displayDrawing}
                  aerialImageUrl={
                    coverGround ? coverGround.url : aerialGroundImage ? aerialImageUrl : ""
                  }
                  {...(coverGround
                    ? {
                        aerialImageCenter: [coverGround.center.x, 0.05, coverGround.center.z] as [
                          number,
                          number,
                          number,
                        ],
                        aerialImageSizeFt: coverGround.sizeFt,
                      }
                    : aerialImageCenter
                      ? {
                          aerialImageCenter: [aerialImageCenter.x, 0.05, aerialImageCenter.z] as [
                            number,
                            number,
                            number,
                          ],
                        }
                      : {})}
                  {...(scenePin ? { pinPosition: scenePin } : {})}
                  selected={selected}
                  onSelect={setSelected}
                  view={view}
                  fitKey={fit}
                  autoRotate={autoRotate}
                  zoomDirection={zoomDirection}
                  zoomKey={zoomKey}
                  planRotationDeg={planRotationDeg}
                  planRotateActive={planRotateActive}
                />
              </Suspense>
            </DrawingErrorBoundary>
          )}
          {view === "plan" && planRotateActive && (
            <div
              data-testid="plan-rotate-overlay"
              aria-label="Drag to rotate the 2D plan"
              className="absolute inset-0 z-10 cursor-grab active:cursor-grabbing"
              style={{ touchAction: "none" }}
              onPointerDown={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                const center = {
                  x: rect.left + rect.width / 2,
                  y: rect.top + rect.height / 2,
                };
                planDrag.current = {
                  pointerId: event.pointerId,
                  centerX: center.x,
                  centerY: center.y,
                  startPointerDeg: pointerAngleDeg(center, {
                    x: event.clientX,
                    y: event.clientY,
                  }),
                  startRotationDeg: planRotationDeg,
                };
                try {
                  event.currentTarget.setPointerCapture(event.pointerId);
                } catch {
                  // Pointer capture is best-effort; the drag still
                  // tracks while the pointer stays over the plan.
                }
              }}
              onPointerMove={(event) => {
                const drag = planDrag.current;
                if (!drag || drag.pointerId !== event.pointerId) return;
                const currentPointerDeg = pointerAngleDeg(
                  { x: drag.centerX, y: drag.centerY },
                  { x: event.clientX, y: event.clientY },
                );
                setPlanRotationDeg(
                  dragPlanRotationDeg(
                    drag.startRotationDeg,
                    drag.startPointerDeg,
                    currentPointerDeg,
                  ),
                );
              }}
              onPointerUp={(event) => {
                if (planDrag.current?.pointerId === event.pointerId) planDrag.current = null;
              }}
              onPointerCancel={() => {
                planDrag.current = null;
              }}
              onWheel={(event) => {
                // The overlay owns the pointer in rotate mode; keep
                // the toolbar's wheel-zoom path working through it.
                setZoomDirection(event.deltaY < 0 ? "in" : "out");
                setZoomKey((key) => key + 1);
              }}
            />
          )}
          {/* The 3D / 2D views render the starter preset as their
            canvas until a measurement lands — label it, so the
            shape is never mistaken for the measured roof. */}
          {!hasMeasurement && view !== "photo" && (
            <div className="pointer-events-none absolute left-3 top-3 z-10 rounded bg-background/95 px-2 py-1 text-xs font-medium shadow">
              Starter outline — not a measured roof yet
            </div>
          )}
        </div>
        {view !== "photo" && (
          <div
            className="flex flex-wrap gap-x-4 gap-y-2 border-t border-border bg-background px-3 py-3"
            aria-label="Roof feature color legend"
          >
            {ROOF_FEATURE_LEGEND.map((feature) => (
              <div
                key={feature.id}
                className="flex items-center gap-2 text-xs text-muted-foreground"
              >
                <span
                  aria-hidden="true"
                  className="inline-block h-1 w-6 rounded-full"
                  style={{ backgroundColor: feature.color }}
                />
                <span>{feature.label}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      {error && (
        <p
          role="alert"
          className="my-4 border-l-2 border-destructive pl-3 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      {/* Measurements are shown only for a real measurement. While
        the workspace holds just the starter preset the grid renders
        at 0 / "—": the preset's area, pitch and edge lengths must
        never read as measured data. */}
      <div className="grid grid-cols-2 gap-4 border-b border-border py-5 sm:grid-cols-4">
        <div>
          <p className="text-xs text-muted-foreground">Measured roof area</p>
          <p className="text-xl font-bold">
            {hasMeasurement && displayMeasurement
              ? `${displayMeasurement.area.toFixed(1)} sq ft`
              : "0.0 sq ft"}
          </p>
          {hasMeasurement && (
            <ReportConfidenceBadge
              drawing={displayDrawing}
              refreshState={reportRefreshState}
              className="mt-1"
            />
          )}
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Roofing squares</p>
          <p className="text-xl font-bold">
            {hasMeasurement && displayMeasurement ? displayMeasurement.squares.toFixed(2) : "0.00"}
          </p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Ridge / hip / valley</p>
          <p className="text-sm font-bold">
            {hasMeasurement && displayMeasurement
              ? `${displayMeasurement.edges.ridge.toFixed(1)} / ${displayMeasurement.edges.hip.toFixed(1)} / ${displayMeasurement.edges.valley.toFixed(1)} ft`
              : "0.0 / 0.0 / 0.0 ft"}
          </p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Eaves / rakes</p>
          <p className="text-sm font-bold">
            {hasMeasurement && displayMeasurement
              ? `${displayMeasurement.edges.eave.toFixed(1)} / ${displayMeasurement.edges.rake.toFixed(1)} ft`
              : "0.0 / 0.0 ft"}
          </p>
        </div>
      </div>
      {hasMeasurement && displaySummary && (
        <p className="mt-2 text-xs text-muted-foreground">
          Including {displayDrawing.waste}% waste: {displaySummary.orderSquares.toFixed(2)} order
          squares
        </p>
      )}
      {hasMeasurement && displayMeasurement && !isBlankTemplate ? (
        <section className="my-5 rounded-lg border border-border p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-lg font-bold">Roof plane measurements</h3>
            <span className="text-xs text-muted-foreground">
              Measured automatically from the roof drawing
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-sm">
              <thead>
                <tr className="border-b border-border text-left text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">Roof plane</th>
                  <th className="py-2 pr-3 text-right font-medium">Pitch</th>
                  <th className="py-2 pr-3 text-right font-medium">Area (sq ft)</th>
                  <th className="py-2 text-right font-medium">Squares</th>
                </tr>
              </thead>
              <tbody>
                {displayMeasurement.planes.map((facet) => (
                  <tr key={facet.id} className="border-b border-border/60">
                    <td className="py-2 pr-3 font-medium">{facet.name}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {facet.pitch.toFixed(2)}:12
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">{facet.area.toFixed(1)}</td>
                    <td className="py-2 text-right tabular-nums">
                      {(facet.area / 100).toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-semibold">
                  <td className="py-2 pr-3">Total</td>
                  <td className="py-2 pr-3 text-right">—</td>
                  <td className="py-2 pr-3 text-right tabular-nums">
                    {displayMeasurement.area.toFixed(1)}
                  </td>
                  <td className="py-2 text-right tabular-nums">
                    {displayMeasurement.squares.toFixed(2)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            Preliminary geometry-based quantities only. Confirm roof dimensions, pitch, and
            classifications with field measurements before ordering materials or pricing work.
          </p>
        </section>
      ) : failureMessage ? (
        // No measurement yet: the plane table (and its per-plane
        // pitches) is replaced, never pre-filled with the starter
        // preset's planes. A failed run names its reason and offers
        // a retry; a pending run shows nothing here — the grid above
        // already reads 0 until the measurement lands.
        <section
          className="my-5 rounded-lg border border-border p-5"
          aria-label="Measurement status"
        >
          <div role="alert">
            <h3 className="text-lg font-bold">Measurement failed</h3>
            <p className="mt-1 text-sm text-muted-foreground">{failureMessage}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              No measurements are shown until a measurement succeeds — the numbers above stay at 0.
            </p>
            <Button className="mt-3" onClick={retryMeasurement}>
              Retry measurement
            </Button>
          </div>
        </section>
      ) : null}
      <AutomatedRoofReport
        address={workspaceAddress}
        reportId={report?.id ?? null}
        pointHint={measurementPin}
        includeOutbuilding={report ? parseIncludeOutbuilding(report.notes) : false}
        roofType={d.roof_type}
        retrySignal={retrySignal}
        onApply={(detectedDrawing, detachedStructures = []) => {
          // Only real work blocks a hands-off replace: a saved
          // drawing, or an edit Fredy made in this session. The
          // starter preset is NOT existing work — counting its two
          // planes here used to pop a confirm dialog in front of
          // the first automatic measurement, so a fresh report
          // could only finish if Fredy happened to click through
          // it, and a Cancel left the preset numbers on screen.
          const hasExistingWork =
            Boolean(initialDrawing) || userEditedDrawing.current || hasMeasurement;
          if (
            hasExistingWork &&
            !confirm(
              "Replace the current roof planes with public LiDAR candidates? Existing planes and penetrations will be removed.",
            )
          )
            return false;
          try {
            const nextDrawing: RoofDrawing = {
              ...detectedDrawing,
              roof_type: d.roof_type,
              waste: d.waste,
              condition: d.condition,
              // Detached structures measured in the same run ride
              // inside the main drawing so they save, reload and
              // delete with the report. They are data for the
              // structure picker — the main drawing's own planes
              // stay the main house only.
              ...(detachedStructures.length
                ? {
                    detached_structures: detachedStructures.map((structure) => ({
                      ...structure,
                      drawing: {
                        ...structure.drawing,
                        roof_type: d.roof_type,
                        waste: d.waste,
                        condition: d.condition,
                      },
                    })),
                  }
                : {}),
            };
            // Validate externally sourced geometry before it enters the editable report.
            measureDrawing(nextDrawing);
            edit(nextDrawing);
            setApplyError(null);
            setPickedStructureKey("main");
            setSelected(nextDrawing.planes[0]?.id ?? "");
            setFit((value) => value + 1);
            toast.success(
              "Preliminary LiDAR facets loaded. Review every plane and classify all edges before generating a takeoff.",
            );
            // Hands-off: the save + report PDF + material list chain
            // runs by itself for a drawing the automated measurement
            // just produced inside a report workspace.
            if (report) autoSaveArmed.current = true;
            return true;
          } catch (cause) {
            // The facets failed validation (e.g. the 2026-11-30
            // 2875 run: "A roof edge cannot be shared by more than
            // two planes"). Record the reason as the workspace's
            // failure state instead of dropping it in a toast: the
            // drawing stays the starter preset, and without this
            // the screen kept showing the preset's numbers as if
            // they were a measurement.
            const message =
              cause instanceof Error
                ? cause.message
                : "LiDAR facets failed roof geometry validation.";
            setApplyError(message);
            toast.error(message);
            return false;
          }
        }}
      />
      {(autoSaving || autoMaterials) && (
        <section className="space-y-3 rounded-lg border border-border bg-card p-4">
          <div className="flex items-center gap-2">
            <Package className="size-5 text-primary" />
            <h3 className="font-semibold">Material list — generated automatically</h3>
          </div>
          {autoSaving ? (
            <p className="text-sm text-muted-foreground" role="status">
              Saving the measurement and building the material list…
            </p>
          ) : autoMaterials ? (
            <>
              <p className="text-sm text-muted-foreground">
                {autoMaterials.report.roof_type} · {autoMaterials.report.area_sqft.toLocaleString()}{" "}
                sq ft · +{autoMaterials.wastePct}% waste. Quantities come straight from the
                automated measurement — the same takeoff printed in the saved report PDF.
              </p>
              {autoMaterials.warnings.length > 0 && (
                <div
                  role="note"
                  className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm"
                >
                  <ul className="list-disc space-y-1 pl-5">
                    {autoMaterials.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </div>
              )}
              {autoMaterials.lines.length ? (
                <table className="w-full text-sm">
                  <tbody>
                    {autoMaterials.lines.map((line) => (
                      <tr key={line.item} className="border-b border-border">
                        <td className="py-2">
                          <div>{line.item}</div>
                          {line.notes && (
                            <p className="mt-1 text-xs text-muted-foreground">{line.notes}</p>
                          )}
                        </td>
                        <td className="py-2 text-right font-semibold">
                          {line.qty} {line.unit}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No order-ready quantities yet — see the review note above.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={!autoMaterials.lines.length}
                  onClick={() => void downloadAutoTakeoff()}
                >
                  <FileDown /> Takeoff PDF
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Quantities are estimates — confirm with your supplier before ordering. You can edit
                them any time in the job's Material Order.
              </p>
            </>
          ) : null}
        </section>
      )}
      {sketchEditorOpen && (
        <SketchEditor
          drawing={d}
          onCancel={() => setSketchEditorOpen(false)}
          onDone={(next, changed) => void handleSketchEditorDone(next, changed)}
          {...(sampleProps
            ? {
                ...sampleProps,
                // The editor's Draw sample button navigates to the
                // dedicated studio screen instead of flipping an
                // inline mode (Fredy, 2026-12-08: the toggle "stays
                // in the same one, so it's not working").
                onOpenSampleStudio: () => {
                  setSketchEditorOpen(false);
                  setSampleStudioOpen(true);
                },
              }
            : {})}
        />
      )}
      {sampleStudioOpen && sampleProps && (
        <SketchEditor
          sampleStudio
          drawing={d}
          onCancel={() => setSampleStudioOpen(false)}
          // The studio's header has Back instead of Done and its
          // mode can never edit the drawing, so onDone is never
          // invoked from it; samples save through sampleProps.
          onDone={() => setSampleStudioOpen(false)}
          {...sampleProps}
        />
      )}
    </div>
  );
}
