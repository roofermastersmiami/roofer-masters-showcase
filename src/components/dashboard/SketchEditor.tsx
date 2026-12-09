import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  ArrowLeft,
  Box,
  Check,
  Compass,
  Eraser,
  Eye,
  EyeOff,
  FileDown,
  Group,
  ImageDown,
  Info,
  MapPin,
  Minus,
  PenTool,
  PencilLine,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  ScanLine,
  Shapes,
  Spline,
  Trash2,
  Undo2,
  Ungroup,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  satelliteMapTiles,
  satelliteTileZoom,
  satelliteUpscale,
  SATELLITE_MIN_ZOOM,
} from "@/lib/satellite-map";
import {
  dragPlanRotationDeg,
  normalizePlanAngleDeg,
  planRotationFitFactor,
  pointerAngleDeg,
  rotateScreenPointDeg,
  PLAN_ROTATION_STEP_DEG,
} from "@/lib/plan-rotation";
import { PENETRATION_COLORS, ROOF_FACE_COLORS } from "@/lib/roof-feature-styles";
import type { EdgeType, Point, RoofDrawing } from "@/lib/roof-geometry";

type Penetration = RoofDrawing["penetrations"][number];
import {
  addSketchLine,
  applyPitchToPlane,
  createPlaneFromDraft,
  createSketchLine,
  deleteAllEdges,
  deleteEdge,
  deleteSketchLine,
  drawingPointToLatLon,
  edgeLengthFt,
  formatEdgeLength,
  insertVertexOnEdge,
  latLonToDrawingPoint,
  latLonToWorldPx,
  moveSketchLine,
  moveSketchLineEndpoint,
  moveVertex,
  planeCentroid,
  planePitchArea,
  retypeEdge,
  retypeSketchLine,
  SKETCH_EDGE_ACTION_ORDER,
  SKETCH_EDGE_STYLES,
  SKETCH_LINE_TYPE_ORDER,
  sketchLineLengthFt,
  sketchLines,
  snapScreenPoint,
  snapSegmentPoint,
  snapVertexPosition,
  translateDrawing,
  validateSketchDrawing,
  worldPxToLatLon,
  type PitchDirection,
  type SketchMode,
  type SnapHit,
} from "@/lib/sketch-editor";
import { DrawingErrorBoundary } from "./DrawingErrorBoundary";
import {
  defaultSampleName,
  outerBoundaryPolylines,
  sampleTotalLengthFt,
  simplifyFreehandPoints,
  strokeLengthFt,
  translateSampleStrokes,
  SAMPLE_EDGE_PICKER_ORDER,
  SAMPLE_EDGE_STYLES,
  type DrawingSample,
  type SampleEdgeType,
  type SampleStroke,
  type SampleStrokePoint,
  type SampleStrokeTool,
} from "@/lib/drawing-samples";
import { rulerTicks } from "@/lib/sketch-ruler";
import {
  anchorTraceToHouse,
  detectTraceSegments,
  type PxPoint,
} from "@/lib/drawing-sample-autotrace";

const Scene = lazy(() => import("./RoofScene"));

/**
 * Deepest zoom the editor allows on a geo-referenced drawing. Esri
 * imagery tiles stop at SATELLITE_MAX_ZOOM (z20); past that the tile
 * mosaic is upscaled (blurrier, but present) while the drawing overlay
 * keeps projecting with exact Mercator math at the deeper level, so
 * the sketch stays registered to the imagery at every zoom. z24 is
 * 16x closer than z20 — at the deepest level a single roof facet
 * fills the whole editor view, which is what precise edge work needs.
 */
const SKETCH_MAX_GEO_ZOOM = 24;
/** Deepest local (non-geo) scale, px per foot — same idea as z24. */
const SKETCH_MAX_LOCAL_SCALE = 160;

const PENETRATION_LABELS: Record<Penetration["kind"], string> = {
  pipe: "Pipe",
  vent: "Vent",
  skylight: "Skylight",
  chimney: "Chimney",
  other: "Other",
};

const MODE_BUTTONS: { mode: SketchMode; label: string; icon: typeof PenTool }[] = [
  { mode: "draw", label: "Draw", icon: PenTool },
  { mode: "edges", label: "Edges", icon: Spline },
  { mode: "facets", label: "Facets", icon: Shapes },
  { mode: "pins", label: "Pins", icon: MapPin },
];

type SelectedEdge = { planeId: string; edgeIndex: number };

type DragState =
  | { kind: "vertex"; planeId: string; vertexIndex: number }
  | { kind: "line-endpoint"; lineId: string; which: "a" | "b" }
  | { kind: "line-segment"; lineId: string; lastX: number; lastZ: number }
  | { kind: "pin"; pinId: string }
  | null;

/** The Draw sample drawing tools. "freehand" and "segment" are the
 * stored stroke tools; "points" is the click-to-click polyline
 * tool (Fredy, 2026-12-08) — a finished chain is stored as plain
 * two-point "segment" strokes, so the saved vocabulary (and its
 * zod schema) does not change. */
type SampleDrawTool = SampleStrokeTool | "points";

/**
 * Edit Sketch: a RoofSnap-style sketch editor for one roof drawing.
 * The 2D Sketch view draws the facets over Esri World Imagery tiles
 * (geo-referenced drawings) or a measured grid (drawings without a
 * geo reference), with edges coloured by classification and live
 * length labels. The 3D view reuses the workspace's Three.js scene
 * (RoofScene) on the same in-progress drawing. Save hands the edited
 * drawing back to the workspace, which saves it as a new revision
 * through the existing report-linked save path and clears review
 * state — this component never writes to the database itself.
 */
export function SketchEditor({
  drawing: initialDrawing,
  onDone,
  onCancel,
  samples,
  sampleTitle,
  sampleStudio = false,
  onOpenSampleStudio,
}: {
  drawing: RoofDrawing;
  onDone: (next: RoofDrawing, changed: boolean) => void;
  onCancel: () => void;
  /**
   * Draw-sample support, supplied by the workspace when the
   * drawing belongs to a saved measurement report. When absent
   * the editor is exactly as before (no Draw sample mode). The
   * callbacks persist samples through the workspace's server
   * functions; samples live in their own table and NEVER touch
   * the drawing handed to onDone.
   */
  samples?: {
    items: DrawingSample[];
    onSave: (input: { name: string; strokes: SampleStroke[] }) => Promise<void>;
    onDelete: (id: string) => Promise<void>;
  };
  /** Report title printed on sample PDF downloads. */
  sampleTitle?: string;
  /**
   * Dedicated Draw sample screen: this mount IS the sample tool —
   * its own full-screen drawing view with a studio header (Back +
   * title) instead of the sketch editor's toolbar, locked to the
   * sample mode. Fredy, 2026-12-08: clicking "Draw sample" in the
   * editor "doesn't take me to another tab. It stays in the same
   * one, so it's not working." The inline mode toggle only swapped
   * a side panel, which read as a dead button; the sample tool now
   * opens as a screen of its own. onCancel is the studio's Back.
   */
  sampleStudio?: boolean;
  /**
   * When the workspace supplies this, the toolbar's "Draw sample"
   * button navigates: the workspace closes this editor and mounts
   * the dedicated sample screen. Absent (mounts with no workspace
   * behind them), the button keeps the original inline mode toggle.
   */
  onOpenSampleStudio?: () => void;
}) {
  const geoRef = initialDrawing.geo_reference ?? null;
  const [drawing, setDrawing] = useState<RoofDrawing>(initialDrawing);
  const [past, setPast] = useState<RoofDrawing[]>([]);
  const [future, setFuture] = useState<RoofDrawing[]>([]);
  const [changed, setChanged] = useState(false);
  const [mode, setMode] = useState<SketchMode>(sampleStudio ? "sample" : "edges");
  const [view, setView] = useState<"sketch" | "3d">("sketch");
  const [fitKey, setFitKey] = useState(0);
  const [selectedPlaneId, setSelectedPlaneId] = useState(initialDrawing.planes[0]?.id ?? "");
  const [selectedEdge, setSelectedEdge] = useState<SelectedEdge | null>(null);
  const [selectedLineId, setSelectedLineId] = useState<string | null>(null);
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [drawRightAngleSnap, setDrawRightAngleSnap] = useState(true);
  /* Drag angle snap is a SEPARATE switch with the opposite
     default: it predates the draw snap (the old "90 Mode") and was
     off by default, because an exact drag must land exactly where
     the roofer puts it — reshaping and alignment work depend on
     that contract. It stays available, off unless asked for. */
  const [dragAngleSnap, setDragAngleSnap] = useState(false);
  const [showLengths, setShowLengths] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [draftPoints, setDraftPoints] = useState<Point[]>([]);
  const [draftPitch, setDraftPitch] = useState("6");
  const [draftDirection, setDraftDirection] = useState<PitchDirection>("south");
  const [facetPitch, setFacetPitch] = useState("6");
  const [facetDirection, setFacetDirection] = useState<PitchDirection>("south");
  const [error, setError] = useState("");
  const [helpOpen, setHelpOpen] = useState(false);
  /* View-only rotation of the 2D sketch, in degrees, counter-
     clockwise on screen (the workspace 2D Plan's convention, PR
     #241). Geometry is never touched: project() rotates drawing →
     screen and unproject() inverts it, so vertex drags, edge
     picking and pin drops stay exact at any angle. */
  const [viewRotationDeg, setViewRotationDeg] = useState(0);
  const [rotateMode, setRotateMode] = useState(false);
  const rotateDragRef = useRef<{ startPointerDeg: number; startRotationDeg: number } | null>(null);

  /* ---------------- Draw sample mode ----------------
     The roofer's own hand-drawn sample strokes over the aerial.
     Strokes live in component state until Save hands them to the
     workspace's callback; they are never written into `drawing`,
     so a sample can never change the measured sketch, an owner
     hand-edit, or the editor's own undo history. */
  const [sampleStrokes, setSampleStrokes] = useState<SampleStroke[]>([]);
  const [sampleType, setSampleType] = useState<SampleEdgeType>("ridge");
  /* The studio opens on the precision tool, not freehand (Fredy,
     2026-12-08): freehand is too imprecise for roof work, so Point
     to point — click a corner, click the next, exact 90° turns —
     is the default hand; freehand stays one tap away. */
  const [sampleTool, setSampleTool] = useState<SampleDrawTool>("points");
  /* Save feedback for the studio header's Save button: after a
     save it reads "Saved" (or "Save failed") briefly instead of
     failing or succeeding silently. */
  const [sampleSaveState, setSampleSaveState] = useState<"idle" | "saved" | "failed">("idle");
  const sampleSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (sampleSaveTimerRef.current) clearTimeout(sampleSaveTimerRef.current);
    },
    [],
  );
  /* Leave-without-saving guard (Fredy, 2026-12-08): Back never
     throws work away silently — with unsaved changes it asks once
     ("Leave without saving?" — Save / Discard / Stay). */
  const [leaveConfirmOpen, setLeaveConfirmOpen] = useState(false);
  const [activeStroke, setActiveStroke] = useState<SampleStroke | null>(null);
  const [sampleName, setSampleName] = useState(() => defaultSampleName(new Date()));
  const [sampleBusy, setSampleBusy] = useState(false);
  const [sampleDownloading, setSampleDownloading] = useState<string | null>(null);
  const [viewingSampleId, setViewingSampleId] = useState<string | null>(null);
  const [traceBusy, setTraceBusy] = useState(false);
  const samplePointersRef = useRef(new Map<number, { x: number; y: number }>());
  const activeStrokeRef = useRef<{
    type: SampleEdgeType;
    tool: SampleStrokeTool;
    points: SampleStrokePoint[];
    lastPx: number;
    lastPy: number;
  } | null>(null);
  const pinchRef = useRef<{
    startDistance: number;
    lastX: number;
    lastY: number;
    startGeoZoom: number;
    startLocalScale: number;
  } | null>(null);
  const viewingSample = samples?.items.find((item) => item.id === viewingSampleId) ?? null;
  /* The Draw sample studio opens on a CLEAN canvas: the aerial
     only, with none of the measured sketch drawn, and an empty
     draft — every entry starts a fresh sample (Fredy, 2026-12-08:
     the old sample mode "doesn't remove the previous work that is
     there. It just stays there so it's kind of confusing knowing
     what I have to do"). The measured sketch remains available in
     the studio as an opt-in reference layer, off by default; the
     plain editor always shows it. Saved samples are never
     pre-loaded onto the canvas either — they live in the list and
     render only when explicitly viewed. */
  const [sketchReferenceOn, setSketchReferenceOn] = useState(false);
  const showSystemSketch = !sampleStudio || sketchReferenceOn;

  /* ---------------- Drawing accuracy tools (Fredy, 2026-12-08) ---
     Point-to-point chain (sample "points" tool): clicked corners
     accumulate here with a live snapped preview point; finishing
     turns the chain into ordinary two-point segment strokes.
     Right-angle snap is ON by default for the chain — each new
     segment turns at exactly 90° off the previous one — and Alt
     held during a click or move overrides it for that point.
     Group state (drawing + sample variants): while grouped, a
     canvas drag translates EVERYTHING as one rigid unit. */
  const [chainPoints, setChainPoints] = useState<SampleStrokePoint[]>([]);
  const [chainCursor, setChainCursor] = useState<SampleStrokePoint | null>(null);
  const chainPointsRef = useRef<SampleStrokePoint[]>([]);
  const [rightAngleSnap, setRightAngleSnap] = useState(true);
  const [grouped, setGrouped] = useState(false);
  const [sampleGrouped, setSampleGrouped] = useState(false);
  const groupDragRef = useRef<{ lastX: number; lastZ: number } | null>(null);
  const sampleGroupDragRef = useRef<{ lastPx: number; lastPy: number } | null>(null);
  /* Draw mode (main editor): the live rubber-band point under the
     pointer, resolved through the same snapping a click would use,
     so the preview segment and its length readout never lie about
     where the next corner will land. */
  const [draftCursor, setDraftCursor] = useState<Point | null>(null);

  function newStrokeId(): string {
    return globalThis.crypto?.randomUUID?.() ?? `stroke-${Date.now()}-${Math.random()}`;
  }

  /** Screen pixels per plan foot at the current camera — the
   * freehand capture gate (≥3 screen px between kept points) is
   * expressed through it so strokes thin out the same way at
   * every zoom. */
  function screenPxPerFoot(): number {
    const a = project({ x: 0, z: 0 });
    const bx = project({ x: 1, z: 0 });
    const bz = project({ x: 0, z: 1 });
    return Math.max(
      0.01,
      Math.hypot(bx.px - a.px, bx.py - a.py),
      Math.hypot(bz.px - a.px, bz.py - a.py),
    );
  }

  /* ---------------- point-to-point chain (sample tool) ----------
     Click one point, click the next: each click drops a corner and
     the segments between corners are perfectly straight. With
     Right-angle snap on (the default), the candidate point is
     rotated around the last corner so the new segment leaves it at
     a multiple of 90° from the incoming segment — the editor's own
     snapSegmentPoint with a 90° step; the first segment, having no
     predecessor, snaps to the plan axes. Holding Alt while
     clicking or moving suspends the snap for that point. The
     preview always shows the SNAPPED position, never the raw
     pointer, so what Fredy sees is exactly what a click will drop. */
  function chainPointFromEvent(event: {
    clientX: number;
    clientY: number;
    altKey?: boolean;
  }): SampleStrokePoint {
    const rect = svgRef.current?.getBoundingClientRect();
    const px = rect ? event.clientX - rect.left : 0;
    const py = rect ? event.clientY - rect.top : 0;
    const raw = unproject(px, py, baseElevation());
    const candidate = { x: raw.x, z: raw.z };
    const points = chainPointsRef.current;
    if (!rightAngleSnap || event.altKey || points.length === 0) return candidate;
    const anchor = points[points.length - 1]!;
    const before = points.length >= 2 ? points[points.length - 2]! : null;
    return snapSegmentPoint(anchor, before, candidate, 90);
  }

  function placeChainPoint(event: ReactPointerEvent) {
    const point = chainPointFromEvent(event);
    const points = chainPointsRef.current;
    const last = points[points.length - 1];
    // A double-click's second press lands within a hair of the
    // corner it follows — never store it as a near-zero segment.
    if (last && Math.hypot(point.x - last.x, point.z - last.z) < 0.05) return;
    const next = [...points, point];
    chainPointsRef.current = next;
    setChainPoints(next);
    setChainCursor(point);
  }

  /** Finish the chain: every consecutive pair of corners becomes a
   * plain two-point segment stroke of the picker's current class —
   * the same stored shape the Straight line tool and Auto trace
   * produce. Segments under the editor's half-foot minimum (a
   * stray double-click point) are dropped. */
  function finishChain(pointsOverride?: SampleStrokePoint[]) {
    const points = pointsOverride ?? chainPointsRef.current;
    chainPointsRef.current = [];
    setChainPoints([]);
    setChainCursor(null);
    if (points.length < 2) return;
    const additions: SampleStroke[] = [];
    for (let index = 1; index < points.length; index++) {
      const a = points[index - 1]!;
      const b = points[index]!;
      if (Math.hypot(b.x - a.x, b.z - a.z) < 0.5) continue;
      additions.push({ id: newStrokeId(), type: sampleType, tool: "segment", points: [a, b] });
    }
    if (additions.length) setSampleStrokes((strokes) => [...strokes, ...additions]);
  }

  function cancelChain() {
    chainPointsRef.current = [];
    setChainPoints([]);
    setChainCursor(null);
  }

  /** Double-click finish: the second press of the double-click has
   * already dropped a corner a few screen px from the previous one
   * (past the half-foot filter), so drop that trailing corner
   * before finishing — the mainstream pen-tool behaviour. */
  function finishChainFromDoubleClick() {
    let points = chainPointsRef.current;
    if (points.length >= 2) {
      const last = project(points[points.length - 1]!);
      const before = project(points[points.length - 2]!);
      if (Math.hypot(last.px - before.px, last.py - before.py) < 6) {
        points = points.slice(0, -1);
      }
    }
    finishChain(points);
  }

  /** Draw mode (main editor): resolve where a click at (px, py)
   * would place the next draft corner — geometry snap first (the
   * yellow ring), then Right-angle snap — shared by the click
   * itself and by the hover preview, so the rubber band and its
   * live length readout always match the click that follows.
   * Right-angle snap is ON by default (Fredy, 2026-12-08: the old
   * "90 Mode" was off by default, buried in Drawing Options, and
   * snapped to the 45° family — his point-to-point clicks landed
   * at raw angles and the snap read as "not working"). Draft
   * placement now snaps at a strict 90° step: click one point,
   * click the next, and the line turns at exactly 90°. Holding Alt
   * suspends the snap for that point. (Dragging existing corners
   * has its own separate angle snap — off by default, because an
   * exact drag must land exactly where it is put.) */
  function resolveDraftPoint(
    px: number,
    py: number,
    freeAngle: boolean = false,
  ): { point: Point; hit: SnapHit | null } {
    const raw = unproject(px, py, baseElevation());
    const exclusions = draftPointExclusions();
    const hit = computeSnap(px, py, drawing, exclusions.skipPoint, exclusions.skipSegment);
    if (hit) return { point: unproject(hit.px, hit.py, baseElevation()), hit };
    let placed = { x: raw.x, z: raw.z };
    if (drawRightAngleSnap && !freeAngle && draftPoints.length >= 1) {
      const anchor = draftPoints[draftPoints.length - 1]!;
      const before = draftPoints.length >= 2 ? draftPoints[draftPoints.length - 2]! : null;
      placed = snapSegmentPoint(anchor, before, raw, 90);
    }
    return { point: { ...raw, x: placed.x, z: placed.z }, hit: null };
  }

  /* ---------------- canvas size + camera ---------------- */
  const canvasWrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 960, h: 640 });
  useEffect(() => {
    const element = canvasWrapRef.current;
    if (!element) return;
    const update = () => {
      const rect = element.getBoundingClientRect();
      if (rect.width > 40 && rect.height > 40)
        setSize({ w: Math.round(rect.width), h: Math.round(rect.height) });
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [view]);

  const initialCentroid = useMemo(() => {
    const points = initialDrawing.planes.flatMap((plane) => plane.points);
    if (!points.length) return { x: 0, z: 0 };
    return {
      x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
      z: points.reduce((sum, p) => sum + p.z, 0) / points.length,
    };
  }, [initialDrawing]);

  const [geoCenter, setGeoCenter] = useState(() => {
    if (!geoRef) return { lat: 0, lon: 0 };
    return drawingPointToLatLon(initialCentroid, geoRef);
  });
  const [geoZoom, setGeoZoom] = useState(19);
  const [localCenter, setLocalCenter] = useState(initialCentroid);
  const [localScale, setLocalScale] = useState<number | null>(null);
  const fitScale = useMemo(() => {
    const points = initialDrawing.planes.flatMap((plane) => plane.points);
    if (!points.length) return 4;
    const spanX = Math.max(...points.map((p) => p.x)) - Math.min(...points.map((p) => p.x));
    const spanZ = Math.max(...points.map((p) => p.z)) - Math.min(...points.map((p) => p.z));
    const span = Math.max(spanX, spanZ, 10);
    return Math.max(0.5, (Math.min(size.w, size.h) * 0.72) / span);
  }, [initialDrawing, size]);
  const scale = localScale ?? fitScale;

  const camWorldPx = useMemo(
    () => (geoRef ? latLonToWorldPx(geoCenter.lat, geoCenter.lon, geoZoom) : { x: 0, y: 0 }),
    [geoRef, geoCenter, geoZoom],
  );

  function projectBase(point: { x: number; z: number }): { px: number; py: number } {
    if (geoRef) {
      const latLon = drawingPointToLatLon(point, geoRef);
      const world = latLonToWorldPx(latLon.lat, latLon.lon, geoZoom);
      return { px: world.x - camWorldPx.x + size.w / 2, py: world.y - camWorldPx.y + size.h / 2 };
    }
    return {
      px: (point.x - localCenter.x) * scale + size.w / 2,
      py: (point.z - localCenter.z) * scale + size.h / 2,
    };
  }

  function unprojectBase(px: number, py: number, y: number): Point {
    if (geoRef) {
      const latLon = worldPxToLatLon(
        px + camWorldPx.x - size.w / 2,
        py + camWorldPx.y - size.h / 2,
        geoZoom,
      );
      return latLonToDrawingPoint(latLon.lat, latLon.lon, geoRef, y);
    }
    return {
      x: (px - size.w / 2) / scale + localCenter.x,
      y,
      z: (py - size.h / 2) / scale + localCenter.z,
    };
  }

  /* The view rotation lives entirely in these two wrappers: every
     render and every pointer handler goes through project() /
     unproject(), so rotating the view rotates the drawing, labels
     and handles together while the stored geometry — and the
     pointer → geometry mapping — stay exact. The satellite backdrop
     is rotated by the same angle in the tile layer's CSS transform;
     its centre is the canvas centre, the same pivot used here. */
  function project(point: { x: number; z: number }): { px: number; py: number } {
    const base = projectBase(point);
    if (viewRotationDeg === 0) return base;
    return rotateScreenPointDeg(base, { px: size.w / 2, py: size.h / 2 }, viewRotationDeg);
  }

  function unproject(px: number, py: number, y: number): Point {
    if (viewRotationDeg !== 0) {
      const unrotated = rotateScreenPointDeg(
        { px, py },
        { px: size.w / 2, py: size.h / 2 },
        -viewRotationDeg,
      );
      return unprojectBase(unrotated.px, unrotated.py, y);
    }
    return unprojectBase(px, py, y);
  }

  function stepViewRotation(deltaDeg: number) {
    setViewRotationDeg((deg) => normalizePlanAngleDeg(deg + deltaDeg));
  }

  function panBy(dxPx: number, dyPx: number) {
    if (geoRef) {
      const next = worldPxToLatLon(camWorldPx.x - dxPx, camWorldPx.y - dyPx, geoZoom);
      setGeoCenter(next);
    } else {
      setLocalCenter((center) => ({ x: center.x - dxPx / scale, z: center.z - dyPx / scale }));
    }
  }

  function zoomBy(direction: 1 | -1) {
    if (geoRef) {
      setGeoZoom((zoom) =>
        Math.max(SATELLITE_MIN_ZOOM, Math.min(SKETCH_MAX_GEO_ZOOM, zoom + direction)),
      );
    } else {
      setLocalScale(
        Math.max(0.25, Math.min(SKETCH_MAX_LOCAL_SCALE, scale * (direction > 0 ? 1.3 : 1 / 1.3))),
      );
    }
  }

  // Native non-passive wheel listener: React's synthetic wheel is
  // passive at the root and cannot stop the page scrolling behind
  // the editor (same pattern as SatelliteMap). Works with a mouse
  // wheel, a Magic Mouse, and trackpad pinch (ctrlKey wheel).
  const zoomRef = useRef({ geoRef: Boolean(geoRef), geoZoom, scale });
  zoomRef.current = { geoRef: Boolean(geoRef), geoZoom, scale };
  useEffect(() => {
    const element = canvasWrapRef.current;
    if (!element || view !== "sketch") return;
    let accum = 0;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      const delta = event.deltaY * unit;
      if (zoomRef.current.geoRef) {
        accum += delta;
        const threshold = event.ctrlKey ? 12 : 60;
        while (accum <= -threshold) {
          accum += threshold;
          setGeoZoom((zoom) => Math.min(SKETCH_MAX_GEO_ZOOM, zoom + 1));
        }
        while (accum >= threshold) {
          accum -= threshold;
          setGeoZoom((zoom) => Math.max(SATELLITE_MIN_ZOOM, zoom - 1));
        }
      } else {
        setLocalScale((current) => {
          const base = current ?? zoomRef.current.scale;
          return Math.max(0.25, Math.min(SKETCH_MAX_LOCAL_SCALE, base * Math.exp(-delta * 0.0015)));
        });
      }
    };
    element.addEventListener("wheel", handleWheel, { passive: false });
    return () => element.removeEventListener("wheel", handleWheel);
  }, [view]);

  /* ---------------- history ---------------- */
  const transientBase = useRef<RoofDrawing | null>(null);
  /* Synchronous mirror of the drawing: drag handlers read it
     instead of the render closure, so a drag that ends before the
     next frame still lands its final position in history. */
  const drawingRef = useRef(drawing);
  /* Drags update through requestAnimationFrame so a fast pointer
     move coalesces into one render per frame instead of one render
     per mousemove event — that per-event full-editor re-render is
     what made corner dragging feel janky. Pointer handlers that
     need the not-yet-rendered drawing (segment drags are delta
     based) read pendingTransientRef first. */
  const rafRef = useRef<number | null>(null);
  const pendingTransientRef = useRef<RoofDrawing | null>(null);
  function transientSmooth(next: RoofDrawing) {
    pendingTransientRef.current = next;
    if (rafRef.current !== null) return;
    const apply = () => {
      rafRef.current = null;
      const pending = pendingTransientRef.current;
      pendingTransientRef.current = null;
      if (pending) transient(pending);
    };
    if (typeof requestAnimationFrame === "function") rafRef.current = requestAnimationFrame(apply);
    else apply();
  }
  function flushTransient() {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const pending = pendingTransientRef.current;
    pendingTransientRef.current = null;
    if (pending) transient(pending);
  }
  function commit(next: RoofDrawing) {
    transientBase.current = null;
    drawingRef.current = next;
    setPast((entries) => [...entries.slice(-49), drawing]);
    setFuture([]);
    setDrawing(next);
    setChanged(true);
  }
  function transient(next: RoofDrawing) {
    if (!transientBase.current) transientBase.current = drawing;
    drawingRef.current = next;
    setDrawing(next);
  }
  function endTransient() {
    flushTransient();
    const latest = drawingRef.current;
    if (transientBase.current && transientBase.current !== latest) {
      const base = transientBase.current;
      setPast((entries) => [...entries.slice(-49), base]);
      setFuture([]);
      setChanged(true);
    }
    transientBase.current = null;
  }
  function undo() {
    const previous = past[past.length - 1];
    if (!previous) return;
    transientBase.current = null;
    drawingRef.current = previous;
    setFuture((entries) => [drawing, ...entries]);
    setPast(past.slice(0, -1));
    setDrawing(previous);
    setSelectedEdge(null);
    setSelectedLineId(null);
  }
  function redo() {
    const next = future[0];
    if (!next) return;
    transientBase.current = null;
    drawingRef.current = next;
    setPast((entries) => [...entries, drawing]);
    setFuture(future.slice(1));
    setDrawing(next);
    setSelectedEdge(null);
    setSelectedLineId(null);
  }

  /* ---------------- pointer interaction ---------------- */
  const dragRef = useRef<DragState>(null);
  const panRef = useRef<{
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null>(null);

  /* Snap indicator: the yellow ring drawn where a drawn or dragged
     point will land when it snaps to existing geometry (solid ring
     = an existing corner, dashed ring = an existing edge). Touch:
     handles also carry invisible 22px hit circles (below) so a
     finger can grab a 5.5px handle, and the svg's touch-none class
     keeps a finger drag from scrolling the page. */
  const [snapIndicator, setSnapIndicator] = useState<SnapHit | null>(null);
  /* Hot handle: hovered (mouse) or actively dragged — the visible
     feedback that a corner or line end can be grabbed, the way
     RoofSnap's cursor turns red → green → blue over a point. */
  const [hoverHandleKey, setHoverHandleKey] = useState<string | null>(null);
  const [activeHandleKey, setActiveHandleKey] = useState<string | null>(null);

  function setSnapIndicatorIfChanged(next: SnapHit | null) {
    setSnapIndicator((current) => {
      if (!current && !next) return current;
      if (
        current &&
        next &&
        current.px === next.px &&
        current.py === next.py &&
        current.kind === next.kind
      )
        return current;
      return next;
    });
  }

  const samePlanPoint = (a: Point, b: Point) =>
    Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.z - b.z) < 1e-6;

  /**
   * Snap candidates for a screen point, from the drawing's existing
   * geometry: every facet corner and line end as points, every facet
   * edge and line as segments. The caller excludes the geometry
   * being moved, so a dragged corner can never snap to itself, to
   * its own facet (landing on another corner of the same ring would
   * collapse it), or to an edge starting at it — and a drawn point
   * can never snap to a draft point placed a moment ago. The
   * planeId is the facet a candidate belongs to (null for a
   * standalone line) so exclusions can name a whole facet.
   */
  function computeSnap(
    px: number,
    py: number,
    source: RoofDrawing,
    skipPoint: (point: Point, planeId: string | null) => boolean,
    skipSegment: (a: Point, b: Point, planeId: string | null) => boolean,
  ): SnapHit | null {
    const points: { px: number; py: number }[] = [];
    const segments: { a: { px: number; py: number }; b: { px: number; py: number } }[] = [];
    for (const plane of source.planes) {
      for (const point of plane.points) {
        if (!skipPoint(point, plane.id)) points.push(project(point));
      }
      for (let index = 0; index < plane.points.length; index++) {
        const a = plane.points[index]!;
        const b = plane.points[(index + 1) % plane.points.length]!;
        if (!skipSegment(a, b, plane.id)) segments.push({ a: project(a), b: project(b) });
      }
    }
    for (const line of sketchLines(source)) {
      if (!skipPoint(line.a, null)) points.push(project(line.a));
      if (!skipPoint(line.b, null)) points.push(project(line.b));
      if (!skipSegment(line.a, line.b, null))
        segments.push({ a: project(line.a), b: project(line.b) });
    }
    return snapScreenPoint(px, py, points, segments);
  }

  /** Exclusions for dragging one facet corner: the corner itself,
   * its two ring neighbours, and any edge touching any of them —
   * plus the whole facet it belongs to, since landing on another
   * corner (or edge) of the same ring would collapse it. Positions
   * come from the live (mid-drag) drawing, so the exclusion tracks
   * the corner as it moves. Corners of other facets stay snap
   * targets, so two facets can still be aligned exactly. */
  function vertexDragExclusions(source: RoofDrawing, planeId: string, vertexIndex: number) {
    const plane = source.planes.find((p) => p.id === planeId);
    if (!plane) return { skipPoint: () => false, skipSegment: () => false };
    const n = plane.points.length;
    const near = [
      plane.points[vertexIndex]!,
      plane.points[(vertexIndex - 1 + n) % n]!,
      plane.points[(vertexIndex + 1) % n]!,
    ];
    return {
      skipPoint: (point: Point, candidatePlaneId: string | null) =>
        candidatePlaneId === planeId || near.some((q) => samePlanPoint(point, q)),
      skipSegment: (a: Point, b: Point, candidatePlaneId: string | null) =>
        candidatePlaneId === planeId ||
        near.some((q) => samePlanPoint(a, q) || samePlanPoint(b, q)),
    };
  }

  /** Exclusions for dragging one end of a standalone line: both
   * ends of that line, and any edge touching either end (an end
   * snapping onto the other end would collapse the line). */
  function lineEndDragExclusions(source: RoofDrawing, lineId: string) {
    const line = sketchLines(source).find((entry) => entry.id === lineId);
    if (!line) return { skipPoint: () => false, skipSegment: () => false };
    const ends = [line.a, line.b];
    return {
      skipPoint: (point: Point) => ends.some((q) => samePlanPoint(point, q)),
      skipSegment: (a: Point, b: Point) =>
        ends.some((q) => samePlanPoint(a, q) || samePlanPoint(b, q)),
    };
  }

  /** Exclusions for placing a draft point: the draft's own points —
   * a new corner snapping to the one just placed would be a
   * zero-length segment. (Closing a facet on the first corner is
   * the separate 14px check in handleCanvasClick, which runs first.) */
  function draftPointExclusions() {
    return {
      skipPoint: (point: Point) => draftPoints.some((draft) => samePlanPoint(point, draft)),
      skipSegment: () => false,
    };
  }

  function pointerPosition(event: ReactPointerEvent): { px: number; py: number } {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return { px: 0, py: 0 };
    return { px: event.clientX - rect.left, py: event.clientY - rect.top };
  }

  function baseElevation(): number {
    const ys = drawing.planes.flatMap((plane) => plane.points.map((p) => p.y));
    return ys.length ? Math.min(...ys) : 10;
  }

  function handleVertexDrag(event: ReactPointerEvent) {
    const drag = dragRef.current;
    if (!drag || drag.kind !== "vertex") return;
    const source = drawingRef.current;
    const plane = source.planes.find((p) => p.id === drag.planeId);
    if (!plane) return;
    const current = plane.points[drag.vertexIndex];
    if (!current) return;
    const { px, py } = pointerPosition(event);
    const exclusions = vertexDragExclusions(source, drag.planeId, drag.vertexIndex);
    const hit = computeSnap(px, py, source, exclusions.skipPoint, exclusions.skipSegment);
    setSnapIndicatorIfChanged(hit);
    // Geometry snap wins over angle snap: a corner landing exactly
    // on existing geometry is the precise move; the angle snap is
    // the fallback when nothing is near.
    const point = hit ? unproject(hit.px, hit.py, current.y) : unproject(px, py, current.y);
    const snapped =
      !hit && dragAngleSnap
        ? snapVertexPosition(plane, drag.vertexIndex, point.x, point.z)
        : { x: point.x, z: point.z };
    transientSmooth(moveVertex(source, drag.planeId, drag.vertexIndex, snapped.x, snapped.z));
  }

  function handleLineEndpointDrag(event: ReactPointerEvent) {
    const drag = dragRef.current;
    if (!drag || drag.kind !== "line-endpoint") return;
    const source = drawingRef.current;
    const line = sketchLines(source).find((entry) => entry.id === drag.lineId);
    if (!line) return;
    const current = line[drag.which];
    const other = drag.which === "a" ? line.b : line.a;
    const { px, py } = pointerPosition(event);
    const exclusions = lineEndDragExclusions(source, drag.lineId);
    const hit = computeSnap(px, py, source, exclusions.skipPoint, exclusions.skipSegment);
    setSnapIndicatorIfChanged(hit);
    const point = hit ? unproject(hit.px, hit.py, current.y) : unproject(px, py, current.y);
    // Angle snap while dragging (its own switch, off by default)
    // snaps the dragged end against the fixed end, so the line
    // lands on a 45°-family angle like a dragged facet corner.
    const snapped =
      !hit && dragAngleSnap ? snapSegmentPoint(other, null, point) : { x: point.x, z: point.z };
    transientSmooth(moveSketchLineEndpoint(source, drag.lineId, drag.which, snapped.x, snapped.z));
  }

  function handleLineSegmentDrag(event: ReactPointerEvent) {
    const drag = dragRef.current;
    if (!drag || drag.kind !== "line-segment") return;
    const { px, py } = pointerPosition(event);
    const point = unproject(px, py, 0);
    const dx = point.x - drag.lastX;
    const dz = point.z - drag.lastZ;
    if (dx === 0 && dz === 0) return;
    drag.lastX = point.x;
    drag.lastZ = point.z;
    // Delta-based, so build on the not-yet-rendered pending drawing
    // when a previous move in this frame is still queued — otherwise
    // the earlier delta in the same frame is lost.
    const base = pendingTransientRef.current ?? drawing;
    let moved = moveSketchLine(base, drag.lineId, dx, dz);
    // Snap the whole line: if either moved end lands near existing
    // geometry, translate the line again so that end sits exactly on
    // the snap target (length/direction preserved). The nearer end
    // wins; the line itself is excluded, so it can never snap to
    // itself.
    const movedLine = sketchLines(moved).find((entry) => entry.id === drag.lineId);
    if (movedLine) {
      const exclusions = lineEndDragExclusions(moved, drag.lineId);
      let best: { hit: SnapHit; end: Point } | null = null;
      for (const end of [movedLine.a, movedLine.b]) {
        const projected = project(end);
        const hit = computeSnap(
          projected.px,
          projected.py,
          moved,
          exclusions.skipPoint,
          exclusions.skipSegment,
        );
        if (
          hit &&
          (!best ||
            Math.hypot(hit.px - projected.px, hit.py - projected.py) <
              Math.hypot(best.hit.px - project(best.end).px, best.hit.py - project(best.end).py))
        ) {
          best = { hit, end };
        }
      }
      setSnapIndicatorIfChanged(best?.hit ?? null);
      if (best) {
        const target = unproject(best.hit.px, best.hit.py, best.end.y);
        moved = moveSketchLine(moved, drag.lineId, target.x - best.end.x, target.z - best.end.z);
      }
    }
    transientSmooth(moved);
  }

  function handlePinDrag(event: ReactPointerEvent) {
    const drag = dragRef.current;
    if (!drag || drag.kind !== "pin") return;
    const { px, py } = pointerPosition(event);
    const point = unproject(px, py, 0);
    transientSmooth({
      ...drawing,
      penetrations: drawing.penetrations.map((pin) =>
        pin.id === drag.pinId ? { ...pin, x: point.x, z: point.z } : pin,
      ),
    });
  }

  /* ----- drag starts, shared by the handle elements themselves and
     the canvas-level touch hit-test (startHandleDragNear) ----- */

  function startVertexDrag(planeId: string, vertexIndex: number, pointerId: number) {
    setSelectedPlaneId(planeId);
    dragRef.current = { kind: "vertex", planeId, vertexIndex };
    svgRef.current?.setPointerCapture(pointerId);
  }

  function startInsertCornerDrag(planeId: string, edgeIndex: number, pointerId: number) {
    const plane = drawing.planes.find((p) => p.id === planeId);
    if (!plane) return;
    const point = plane.points[edgeIndex];
    const next = plane.points[(edgeIndex + 1) % plane.points.length];
    if (!point || !next) return;
    const inserted = insertVertexOnEdge(drawing, plane.id, edgeIndex, {
      x: (point.x + next.x) / 2,
      y: point.y,
      z: (point.z + next.z) / 2,
    });
    commit(inserted);
    dragRef.current = { kind: "vertex", planeId: plane.id, vertexIndex: edgeIndex + 1 };
    svgRef.current?.setPointerCapture(pointerId);
  }

  function startLineEndpointDrag(lineId: string, which: "a" | "b", pointerId: number) {
    setSelectedLineId(lineId);
    setSelectedEdge(null);
    dragRef.current = { kind: "line-endpoint", lineId, which };
    svgRef.current?.setPointerCapture(pointerId);
  }

  function startPinDrag(pinId: string, pointerId: number) {
    setSelectedPinId(pinId);
    dragRef.current = { kind: "pin", pinId };
    svgRef.current?.setPointerCapture(pointerId);
  }

  /**
   * Touch hit area for the drag handles. The visible handles are
   * 11-12px dots — too small for a finger — but enlarging them with
   * invisible overlay circles broke the drags: an overlay painted
   * over a neighbouring handle wins the press by paint order, not by
   * proximity, so the press started the WRONG handle's drag (and the
   * visible dot itself was left with no handler at all). Instead the
   * canvas hit-tests here: a press that reaches the canvas within
   * HANDLE_HIT_RADIUS of a handle starts the NEAREST handle's drag.
   * The drag itself is driven by the pointer position (see the move
   * handlers), never by the handle's centre, so a press anywhere in
   * the target still lands the dragged point exactly under the
   * pointer. Candidates mirror the rendered handles and their mode
   * guards exactly; rotate mode keeps the whole canvas for rotating.
   * Draw mode is the exception for corners and line ends: a press
   * near one there is a draft-point click, which snaps onto the
   * corner or end itself — claiming it as a vertex drag would eat
   * the click and break draw snapping. Only the midpoint insert
   * handles are drag candidates in Draw mode.
   */
  const HANDLE_HIT_RADIUS = 20;
  function startHandleDragNear(event: ReactPointerEvent): boolean {
    if (rotateMode) return false;
    // Grouped: no individual handle claims a press — every drag is
    // the whole-drawing slide.
    if (grouped) return false;
    const { px, py } = pointerPosition(event);
    const hits: { distance: number; start: () => void }[] = [];
    const consider = (hx: number, hy: number, start: () => void) => {
      const distance = Math.hypot(hx - px, hy - py);
      if (distance <= HANDLE_HIT_RADIUS) hits.push({ distance, start });
    };
    if (mode === "draw") {
      const plane = drawing.planes.find((p) => p.id === selectedPlaneId);
      if (plane) {
        const projected = plane.points.map((point) => project(point));
        plane.points.forEach((_, edgeIndex) => {
          const a = projected[edgeIndex]!;
          const b = projected[(edgeIndex + 1) % projected.length]!;
          consider((a.px + b.px) / 2, (a.py + b.py) / 2, () =>
            startInsertCornerDrag(plane.id, edgeIndex, event.pointerId),
          );
        });
      }
    }
    if (mode !== "pins" && mode !== "draw" && mode !== "sample") {
      for (const plane of drawing.planes) {
        plane.points.forEach((point, vertexIndex) => {
          const position = project(point);
          consider(position.px, position.py, () =>
            startVertexDrag(plane.id, vertexIndex, event.pointerId),
          );
        });
      }
      for (const line of sketchLines(drawing)) {
        (["a", "b"] as const).forEach((which) => {
          const position = project(line[which]);
          consider(position.px, position.py, () =>
            startLineEndpointDrag(line.id, which, event.pointerId),
          );
        });
      }
    }
    if (mode === "pins") {
      for (const pin of drawing.penetrations) {
        const position = project(pin);
        consider(position.px, position.py, () => startPinDrag(pin.id, event.pointerId));
      }
    }
    // Nearest hit wins; hits are collected in paint order and <=
    // lets the topmost handle win an exact tie.
    let winner: { distance: number; start: () => void } | null = null;
    for (const hit of hits) {
      if (!winner || hit.distance <= winner.distance) winner = hit;
    }
    if (!winner) return false;
    winner.start();
    return true;
  }

  /** Save a 2-point draft as a labelled standalone line: draw →
   * pick type → done. The line is committed (undoable, and Save
   * saves it with the drawing) and selected in Edges mode, where
   * it can be re-typed, dragged or deleted. */
  function finishLine(type: EdgeType) {
    if (draftPoints.length !== 2) return;
    const line = createSketchLine(draftPoints[0]!, draftPoints[1]!, type);
    commit(addSketchLine(drawing, line));
    setSelectedLineId(line.id);
    setSelectedEdge(null);
    setDraftPoints([]);
    setMode("edges");
  }

  function finishDraft() {
    if (draftPoints.length < 3) return;
    let plane = createPlaneFromDraft(draftPoints, `Facet ${drawing.planes.length + 1}`);
    const pitch = Number(draftPitch);
    if (Number.isFinite(pitch) && pitch > 0)
      plane = applyPitchToPlane(plane, pitch, draftDirection);
    commit({ ...drawing, planes: [...drawing.planes, plane] });
    setSelectedPlaneId(plane.id);
    setDraftPoints([]);
    setMode("facets");
  }

  /** Insert a corner at the midpoint of a facet edge (the white
   * midpoint handle in Draw mode) and start dragging it at once,
   * so one press both splits the edge and places the new corner. */
  function insertMidpointCorner(planeId: string, edgeIndex: number) {
    const plane = drawing.planes.find((p) => p.id === planeId);
    if (!plane) return;
    const point = plane.points[edgeIndex]!;
    const next = plane.points[(edgeIndex + 1) % plane.points.length]!;
    const inserted = insertVertexOnEdge(drawing, planeId, edgeIndex, {
      x: (point.x + next.x) / 2,
      y: point.y,
      z: (point.z + next.z) / 2,
    });
    commit(inserted);
    dragRef.current = { kind: "vertex", planeId, vertexIndex: edgeIndex + 1 };
    setActiveHandleKey(`v:${planeId}:${edgeIndex + 1}`);
  }

  function handleCanvasClick(event: ReactPointerEvent) {
    const { px, py } = pointerPosition(event);
    if (mode === "draw") {
      // Clicking the first draft corner again closes the facet.
      if (draftPoints.length >= 3) {
        const first = project(draftPoints[0]!);
        if (Math.hypot(first.px - px, first.py - py) <= 14) {
          finishDraft();
          return;
        }
      }
      // A new corner snaps to existing geometry (a facet corner or
      // an edge) when it lands close — the yellow ring previews the
      // landing spot while hovering, so a line can start exactly on
      // a ridge end or an eave corner instead of near it. The
      // resolution is shared with the hover rubber band
      // (resolveDraftPoint), so the click lands where the preview
      // and its length readout said it would.
      const { point } = resolveDraftPoint(px, py, event.altKey);
      setSnapIndicatorIfChanged(null);
      setDraftPoints((points) => [...points, point]);
      setDraftCursor(point);
    } else if (mode === "pins") {
      const point = unproject(px, py, 0);
      const pin: Penetration = {
        id: globalThis.crypto?.randomUUID?.() ?? `pin-${Date.now()}`,
        kind: "other",
        x: point.x,
        z: point.z,
        width: 2,
        length: 2,
      };
      commit({ ...drawing, penetrations: [...drawing.penetrations, pin] });
      setSelectedPinId(pin.id);
    }
  }

  /* ----- Draw sample pointer handling -----
     One pointer draws; two pointers pinch-zoom/pan (the PDF
     Studio gesture) and the half-drawn stroke is discarded, never
     half-saved. A stroke commits on finger-lift, per the brief. */
  function onSamplePointerDown(event: ReactPointerEvent<SVGSVGElement>) {
    svgRef.current?.setPointerCapture(event.pointerId);
    samplePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (samplePointersRef.current.size === 2) {
      activeStrokeRef.current = null;
      setActiveStroke(null);
      sampleGroupDragRef.current = null;
      const [p1, p2] = [...samplePointersRef.current.values()] as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      pinchRef.current = {
        startDistance: Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
        lastX: (p1.x + p2.x) / 2,
        lastY: (p1.y + p2.y) / 2,
        startGeoZoom: geoZoom,
        startLocalScale: scale,
      };
      return;
    }
    if (samplePointersRef.current.size > 2) return;
    // Grouped: a press starts the whole-sample slide, never a
    // stroke — the group frame is showing, and drawing is suspended
    // until Ungroup (see the sample panel).
    if (sampleGrouped && sampleStrokes.length) {
      const { px, py } = pointerPosition(event);
      sampleGroupDragRef.current = { lastPx: px, lastPy: py };
      return;
    }
    // Point to point: a press drops the next corner of the chain.
    if (sampleTool === "points") {
      placeChainPoint(event);
      return;
    }
    const { px, py } = pointerPosition(event);
    const point = unproject(px, py, baseElevation());
    const start: SampleStrokePoint = { x: point.x, z: point.z };
    activeStrokeRef.current = {
      type: sampleType,
      tool: sampleTool,
      points: [start],
      lastPx: px,
      lastPy: py,
    };
    setActiveStroke({ id: "active", type: sampleType, tool: sampleTool, points: [start] });
  }

  function onSamplePointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    const tracked = samplePointersRef.current.get(event.pointerId);
    if (tracked) {
      tracked.x = event.clientX;
      tracked.y = event.clientY;
    }
    const pinch = pinchRef.current;
    if (pinch && samplePointersRef.current.size >= 2) {
      const [p1, p2] = [...samplePointersRef.current.values()] as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      const distance = Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y));
      const midX = (p1.x + p2.x) / 2;
      const midY = (p1.y + p2.y) / 2;
      const ratio = distance / pinch.startDistance;
      if (geoRef) {
        setGeoZoom(
          Math.max(
            SATELLITE_MIN_ZOOM,
            Math.min(SKETCH_MAX_GEO_ZOOM, pinch.startGeoZoom + Math.log2(ratio)),
          ),
        );
      } else {
        setLocalScale(
          Math.max(0.25, Math.min(SKETCH_MAX_LOCAL_SCALE, pinch.startLocalScale * ratio)),
        );
      }
      let stepX = midX - pinch.lastX;
      let stepY = midY - pinch.lastY;
      if (viewRotationDeg !== 0) {
        const unrotated = rotateScreenPointDeg(
          { px: stepX, py: stepY },
          { px: 0, py: 0 },
          -viewRotationDeg,
        );
        stepX = unrotated.px;
        stepY = unrotated.py;
      }
      if (stepX !== 0 || stepY !== 0) panBy(stepX, stepY);
      pinch.lastX = midX;
      pinch.lastY = midY;
      return;
    }
    // Group slide: translate every sample stroke by the pointer's
    // plan delta. Both unprojects use the current camera, so each
    // step's delta is exact even right after a pinch settles.
    const sampleGroupDrag = sampleGroupDragRef.current;
    if (sampleGroupDrag) {
      const { px, py } = pointerPosition(event);
      const from = unproject(sampleGroupDrag.lastPx, sampleGroupDrag.lastPy, 0);
      const to = unproject(px, py, 0);
      sampleGroupDragRef.current = { lastPx: px, lastPy: py };
      const dx = to.x - from.x;
      const dz = to.z - from.z;
      if (dx !== 0 || dz !== 0) {
        setSampleStrokes((strokes) => translateSampleStrokes(strokes, dx, dz));
      }
      return;
    }
    // Point to point: the preview corner follows the pointer,
    // already snapped, so the rubber band shows the exact segment
    // the next click will drop. (Pinch returned above, so reaching
    // here means at most one pointer is down — hover moves with no
    // pointer down land here too.)
    if (sampleTool === "points") {
      setChainCursor(chainPointFromEvent(event));
      return;
    }
    const active = activeStrokeRef.current;
    if (!active) return;
    const { px, py } = pointerPosition(event);
    if (active.tool === "segment") {
      const point = unproject(px, py, baseElevation());
      active.points = [active.points[0]!, { x: point.x, z: point.z }];
      setActiveStroke({
        id: "active",
        type: active.type,
        tool: active.tool,
        points: active.points,
      });
      return;
    }
    // Freehand: keep a point every ~3 screen px so the stored
    // stroke stays light without losing the hand's path.
    if (Math.hypot(px - active.lastPx, py - active.lastPy) < 3) return;
    const point = unproject(px, py, baseElevation());
    active.points = [...active.points, { x: point.x, z: point.z }];
    active.lastPx = px;
    active.lastPy = py;
    setActiveStroke({ id: "active", type: active.type, tool: active.tool, points: active.points });
  }

  function onSamplePointerUp(event: ReactPointerEvent<SVGSVGElement>) {
    samplePointersRef.current.delete(event.pointerId);
    if (pinchRef.current) {
      if (samplePointersRef.current.size < 2) {
        pinchRef.current = null;
        // Settle on a whole tile level, like the +/- buttons use.
        if (geoRef) setGeoZoom((zoom) => Math.round(zoom));
      }
      return;
    }
    if (sampleGroupDragRef.current) {
      sampleGroupDragRef.current = null;
      return;
    }
    const active = activeStrokeRef.current;
    activeStrokeRef.current = null;
    setActiveStroke(null);
    if (!active) return;
    const points =
      active.tool === "freehand"
        ? simplifyFreehandPoints(active.points, 2.5 / screenPxPerFoot())
        : active.points;
    const stroke: SampleStroke = {
      id: newStrokeId(),
      type: active.type,
      tool: active.tool,
      points,
    };
    if (points.length >= 2 && strokeLengthFt(stroke) >= 0.5) {
      setSampleStrokes((strokes) => [...strokes, stroke]);
    }
  }

  function clearSampleGesture() {
    samplePointersRef.current.clear();
    pinchRef.current = null;
    activeStrokeRef.current = null;
    sampleGroupDragRef.current = null;
    setActiveStroke(null);
  }

  function noteSampleSaveResult(ok: boolean) {
    setSampleSaveState(ok ? "saved" : "failed");
    if (sampleSaveTimerRef.current) clearTimeout(sampleSaveTimerRef.current);
    sampleSaveTimerRef.current = setTimeout(() => setSampleSaveState("idle"), 2500);
  }

  async function saveSample(): Promise<boolean> {
    if (!samples || !sampleStrokes.length || sampleBusy) return false;
    setSampleBusy(true);
    try {
      await samples.onSave({
        name: sampleName.trim() || defaultSampleName(new Date()),
        strokes: sampleStrokes,
      });
      setSampleStrokes([]);
      setSampleName(defaultSampleName(new Date()));
      noteSampleSaveResult(true);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the sample.");
      noteSampleSaveResult(false);
      return false;
    } finally {
      setSampleBusy(false);
    }
  }

  /* ---------------- Back / Save leave flow ----------------
     Back is the header button on both surfaces (the studio's own
     header and the editor's toolbar). With nothing unsaved it
     leaves at once; with unsaved work it opens the one-question
     dialog instead of discarding silently. */
  function requestLeave() {
    if (changed || sampleStrokes.length > 0) {
      setLeaveConfirmOpen(true);
      return;
    }
    onCancel();
  }

  async function leaveWithSave() {
    setLeaveConfirmOpen(false);
    if (sampleStrokes.length > 0) {
      const saved = await saveSample();
      if (!saved) return; // the failure is showing; stay and let him retry
    }
    if (changed) {
      // Validates, then leaves through the workspace save path; a
      // validation problem keeps the editor open with the error up.
      handleDone();
      return;
    }
    onCancel();
  }

  function leaveWithDiscard() {
    setLeaveConfirmOpen(false);
    onCancel();
  }

  async function deleteSample(sample: DrawingSample) {
    if (!samples) return;
    if (!window.confirm(`Delete the sample "${sample.name}"? This cannot be undone.`)) return;
    try {
      await samples.onDelete(sample.id);
      if (viewingSampleId === sample.id) setViewingSampleId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the sample.");
    }
  }

  async function downloadSample(sample: DrawingSample, kind: "aerial" | "lines" | "pdf") {
    const busyKey = `${sample.id}:${kind}`;
    setSampleDownloading(busyKey);
    try {
      const exporter = await import("@/lib/drawing-sample-export");
      const stem = exporter.sampleFileStem(sample.name);
      if (kind === "lines") {
        exporter.downloadBlob(
          await exporter.renderSampleLinesPng(sample, drawing),
          `${stem}-lines.png`,
        );
      } else if (kind === "pdf") {
        exporter.downloadBlob(
          await exporter.renderSamplePdf(sample, drawing, {
            title: sampleTitle ?? "Roof measurement",
          }),
          `${stem}.pdf`,
        );
      } else {
        try {
          exporter.downloadBlob(
            await exporter.renderSampleAerialPng(sample, drawing),
            `${stem}-aerial.png`,
          );
        } catch {
          // A tile source without CORS taints the composited
          // canvas; the lines-only PNG is the honest fallback.
          exporter.downloadBlob(
            await exporter.renderSampleLinesPng(sample, drawing),
            `${stem}-lines.png`,
          );
          setError(
            "The satellite image could not be composited — saved the lines-only PNG instead.",
          );
        }
      }
    } catch {
      setError("That download could not be created.");
    } finally {
      setSampleDownloading(null);
    }
  }

  /** Auto trace: propose strokes from the aerial in the current
   * view — FOR THIS JOB'S HOUSE ONLY (Fredy, 2026-12-08: the old
   * trace "draws lines everywhere"). Detection reads the whole
   * viewport, so every detected segment is anchored before it can
   * land: when the job has a measured drawing, its footprint is
   * the anchor and the trace proposes that footprint's outline
   * corner-to-corner (corners refined onto detected edges) plus
   * the detected seams INSIDE the footprint; when there is no
   * measurement yet, the geocoded address point anchors a search
   * region and the trace segments the building around it. Lines
   * belonging to neighbouring houses, driveways, trees or shadows
   * are dropped, never drawn. Everything that lands is an
   * ordinary draft stroke — re-typable, undoable, deletable —
   * because the trace PROPOSES and the roofer disposes. */
  async function runAutoTrace() {
    if (!geoRef || traceBusy) return;
    setTraceBusy(true);
    try {
      const exporter = await import("@/lib/drawing-sample-export");
      const image = await exporter.captureAerialViewport(geoCenter, geoZoom, size.w, size.h);
      if (!image) {
        setError("Auto trace could not read the satellite image in this view.");
        return;
      }
      // Detection looks wider than the old 28-segment cap: the
      // anchor below drops every off-house line anyway, and at the
      // old cap the target house's own seams lost the length race
      // against streets and neighbours before the anchor ever saw
      // them (acceptance runs: Maria kept 5 of 28 at cap 28, 11 at
      // cap 64; Francisco 1 → 6).
      const segments = detectTraceSegments(image, { minLengthPx: 36, maxSegments: 64 });

      // The anchor, in the same image pixels the capture uses
      // (projectBase — the capture composites the unrotated tile
      // view, exactly like the old trace's unprojectBase calls).
      const pxPerFoot = screenPxPerFoot();
      const toPxPoint = (point: { x: number; z: number }): PxPoint => {
        const projected = projectBase(point);
        return { x: projected.px, y: projected.py };
      };
      const footprintsPx: PxPoint[][] = outerBoundaryPolylines(drawing)
        .filter((line) => line.length >= 3)
        .map((line) => line.map(toPxPoint));
      const addressPlan = latLonToDrawingPoint(
        geoRef.addressLatitude,
        geoRef.addressLongitude,
        geoRef,
        0,
      );
      const addressPx = toPxPoint(addressPlan);
      const anchored = anchorTraceToHouse(segments, {
        footprintsPx,
        addressPx,
        radiusPx: Math.min(size.w, size.h) * 0.45,
        marginPx: Math.max(6, 4 * pxPerFoot),
        cornerSnapPx: Math.max(10, 6 * pxPerFoot),
      });

      const toStroke = (aPx: PxPoint, bPx: PxPoint, type: SampleEdgeType): SampleStroke | null => {
        const a = unprojectBase(aPx.x, aPx.y, baseElevation());
        const b = unprojectBase(bPx.x, bPx.y, baseElevation());
        const pa: SampleStrokePoint = { x: a.x, z: a.z };
        const pb: SampleStrokePoint = { x: b.x, z: b.z };
        if (Math.hypot(pb.x - pa.x, pb.z - pa.z) < 3) return null;
        return { id: newStrokeId(), type, tool: "segment", points: [pa, pb] };
      };

      const additions: SampleStroke[] = [];
      // The outline is drawn corner-to-corner from the identified
      // corners of THIS house — never as raw viewport segments.
      if (anchored.corners.length >= 3) {
        for (let i = 0; i < anchored.corners.length; i++) {
          const stroke = toStroke(
            anchored.corners[i]!,
            anchored.corners[(i + 1) % anchored.corners.length]!,
            "eave",
          );
          if (stroke) additions.push(stroke);
        }
      } else {
        for (const segment of anchored.outline) {
          const stroke = toStroke(
            { x: segment.x1, y: segment.y1 },
            { x: segment.x2, y: segment.y2 },
            "eave",
          );
          if (stroke) additions.push(stroke);
        }
      }
      // The seams inside the house take the picker's current class.
      for (const segment of anchored.interior) {
        const stroke = toStroke(
          { x: segment.x1, y: segment.y1 },
          { x: segment.x2, y: segment.y2 },
          sampleType,
        );
        if (stroke) additions.push(stroke);
      }
      if (!additions.length) {
        setError(
          "Auto trace found no lines on this house in this view — zoom in on the roof and try again.",
        );
        return;
      }
      setSampleStrokes((strokes) => [...strokes, ...additions]);
    } catch {
      setError("Auto trace could not run in this view.");
    } finally {
      setTraceBusy(false);
    }
  }

  function onCanvasPointerDown(event: ReactPointerEvent<SVGSVGElement>) {
    if (view !== "sketch") return;
    // A press near a drag handle (but not exactly on its dot) starts
    // the nearest handle's drag — the handles' 40px touch target.
    if (startHandleDragNear(event)) return;
    if (mode === "sample") {
      onSamplePointerDown(event);
      return;
    }
    // Grouped (Edges/Facets): the press starts the whole-drawing
    // slide. The drag runs through the transient machinery, so the
    // pointer-up commits it as ONE history entry — one undo takes
    // the whole move back.
    if (grouped && !rotateMode && (mode === "edges" || mode === "facets")) {
      svgRef.current?.setPointerCapture(event.pointerId);
      const { px, py } = pointerPosition(event);
      const point = unproject(px, py, 0);
      groupDragRef.current = { lastX: point.x, lastZ: point.z };
      panRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        moved: false,
      };
      return;
    }
    svgRef.current?.setPointerCapture(event.pointerId);
    panRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      moved: false,
    };
    if (rotateMode) {
      const { px, py } = pointerPosition(event);
      rotateDragRef.current = {
        startPointerDeg: pointerAngleDeg({ x: size.w / 2, y: size.h / 2 }, { x: px, y: py }),
        startRotationDeg: viewRotationDeg,
      };
    }
  }
  function onCanvasPointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    if (mode === "sample") return onSamplePointerMove(event);
    // Group slide: delta-based on the live drawing (the pending
    // transient when a move in this frame is still queued), exactly
    // like the line-segment drag, so no step of the slide is lost.
    const groupDrag = groupDragRef.current;
    if (groupDrag) {
      const { px, py } = pointerPosition(event);
      const point = unproject(px, py, 0);
      const dx = point.x - groupDrag.lastX;
      const dz = point.z - groupDrag.lastZ;
      if (dx !== 0 || dz !== 0) {
        groupDragRef.current = { lastX: point.x, lastZ: point.z };
        const base = pendingTransientRef.current ?? drawingRef.current;
        transientSmooth(translateDrawing(base, dx, dz));
      }
      return;
    }
    if (dragRef.current?.kind === "vertex") return handleVertexDrag(event);
    if (dragRef.current?.kind === "line-endpoint") return handleLineEndpointDrag(event);
    if (dragRef.current?.kind === "line-segment") return handleLineSegmentDrag(event);
    if (dragRef.current?.kind === "pin") return handlePinDrag(event);
    const rotateDrag = rotateDragRef.current;
    if (rotateDrag) {
      const { px, py } = pointerPosition(event);
      const currentDeg = pointerAngleDeg({ x: size.w / 2, y: size.h / 2 }, { x: px, y: py });
      setViewRotationDeg(
        dragPlanRotationDeg(rotateDrag.startRotationDeg, rotateDrag.startPointerDeg, currentDeg),
      );
      // A rotate drag is not a click: keep the pointer-up handler
      // from dropping a pin / draft point / edge selection.
      if (panRef.current) panRef.current.moved = true;
      return;
    }
    // Hover preview in Draw mode (no button held): show where the
    // next click would snap, before the user commits to it. Only
    // the indicator state changes, and only when the snap target
    // itself changes, so hovering does not re-render per mousemove.
    if (mode === "draw" && !dragRef.current && !panRef.current) {
      const { px, py } = pointerPosition(event);
      const exclusions = draftPointExclusions();
      setSnapIndicatorIfChanged(
        computeSnap(px, py, drawing, exclusions.skipPoint, exclusions.skipSegment),
      );
      // Rubber band: once a corner is placed, the next segment and
      // its live length readout follow the pointer, resolved
      // through the same snapping the click will use.
      setDraftCursor(draftPoints.length ? resolveDraftPoint(px, py, event.altKey).point : null);
      return;
    }
    const pan = panRef.current;
    if (!pan) return;
    const dx = event.clientX - pan.lastX;
    const dy = event.clientY - pan.lastY;
    if (Math.hypot(event.clientX - pan.startX, event.clientY - pan.startY) > 4) pan.moved = true;
    if (pan.moved) {
      // Pan in the rotated view's own axes: the on-screen delta is
      // inverse-rotated into the unrotated camera space panBy uses,
      // so the drawing follows the pointer exactly at any angle.
      let stepX = dx;
      let stepY = dy;
      if (viewRotationDeg !== 0) {
        const unrotated = rotateScreenPointDeg(
          { px: dx, py: dy },
          { px: 0, py: 0 },
          -viewRotationDeg,
        );
        stepX = unrotated.px;
        stepY = unrotated.py;
      }
      panBy(stepX, stepY);
      pan.lastX = event.clientX;
      pan.lastY = event.clientY;
    }
  }
  function onCanvasPointerUp(event: ReactPointerEvent<SVGSVGElement>) {
    if (mode === "sample") {
      onSamplePointerUp(event);
      return;
    }
    if (groupDragRef.current) {
      // The whole slide commits as one history entry.
      groupDragRef.current = null;
      panRef.current = null;
      endTransient();
      setSnapIndicatorIfChanged(null);
      return;
    }
    rotateDragRef.current = null;
    setActiveHandleKey(null);
    if (dragRef.current) {
      dragRef.current = null;
      endTransient();
      setSnapIndicatorIfChanged(null);
      panRef.current = null;
      return;
    }
    const pan = panRef.current;
    panRef.current = null;
    if (pan && !pan.moved) {
      if (mode === "draw" || mode === "pins") handleCanvasClick(event);
      else if (mode === "edges") selectNearestEdge(event);
    }
  }

  /**
   * Edges-mode click on the roof body: the natural place to click for an
   * edge is on the facet right next to it, and the facet fill is not a
   * hit target outside Facets mode — so select the edge nearest to the
   * click (within a generous on-screen distance) instead of doing
   * nothing. Without this, clicks that miss the thin edge band by a few
   * pixels silently select nothing and the Edge Actions look dead.
   */
  function selectNearestEdge(event: ReactPointerEvent) {
    const { px, py } = pointerPosition(event);
    const distanceToSegment = (
      a: { px: number; py: number },
      b: { px: number; py: number },
    ): number => {
      const dx = b.px - a.px;
      const dy = b.py - a.py;
      const lengthSq = dx * dx + dy * dy;
      const t =
        lengthSq === 0
          ? 0
          : Math.min(1, Math.max(0, ((px - a.px) * dx + (py - a.py) * dy) / lengthSq));
      return Math.hypot(px - (a.px + t * dx), py - (a.py + t * dy));
    };
    let best:
      | { kind: "edge"; planeId: string; edgeIndex: number; distance: number }
      | { kind: "line"; lineId: string; distance: number }
      | null = null;
    for (const plane of drawing.planes) {
      const projected = plane.points.map((point) => project(point));
      for (let edgeIndex = 0; edgeIndex < projected.length; edgeIndex++) {
        const a = projected[edgeIndex]!;
        const b = projected[(edgeIndex + 1) % projected.length]!;
        const distance = distanceToSegment(a, b);
        if (!best || distance < best.distance)
          best = { kind: "edge", planeId: plane.id, edgeIndex, distance };
      }
    }
    for (const line of sketchLines(drawing)) {
      const distance = distanceToSegment(project(line.a), project(line.b));
      if (!best || distance < best.distance) best = { kind: "line", lineId: line.id, distance };
    }
    if (best && best.distance <= 48) {
      if (best.kind === "line") {
        setSelectedLineId(best.lineId);
        setSelectedEdge(null);
      } else {
        setSelectedPlaneId(best.planeId);
        setSelectedEdge({ planeId: best.planeId, edgeIndex: best.edgeIndex });
        setSelectedLineId(null);
      }
    }
  }

  /* ---------------- derived render data ---------------- */
  const selectedPlane = drawing.planes.find((plane) => plane.id === selectedPlaneId);
  const selectedEdgeData = (() => {
    if (!selectedEdge) return null;
    const plane = drawing.planes.find((p) => p.id === selectedEdge.planeId);
    if (!plane || selectedEdge.edgeIndex >= plane.points.length) return null;
    const a = plane.points[selectedEdge.edgeIndex]!;
    const b = plane.points[(selectedEdge.edgeIndex + 1) % plane.points.length]!;
    return { plane, a, b, length: edgeLengthFt(a, b), type: plane.edges[selectedEdge.edgeIndex]! };
  })();
  const selectedPin = drawing.penetrations.find((pin) => pin.id === selectedPinId);
  const selectedLine = sketchLines(drawing).find((line) => line.id === selectedLineId) ?? null;

  /* ---------------- selection deletes (panel buttons + keyboard) ---
     One code path per selection kind: the Edge Actions / Facets /
     Pins panel buttons and the Delete/Backspace shortcut all call
     these, so the keyboard can never drift from what the UI does. */
  function deleteSelectedEdge() {
    if (!selectedEdge) return;
    const next = deleteEdge(drawing, selectedEdge.planeId, selectedEdge.edgeIndex);
    if (!next) {
      setError("A facet needs at least 3 corners — this edge cannot be deleted.");
      return;
    }
    commit(next);
    setSelectedEdge(null);
  }

  function deleteSelectedLine() {
    if (!selectedLine) return;
    commit(deleteSketchLine(drawing, selectedLine.id));
    setSelectedLineId(null);
  }

  function deleteSelectedFacet() {
    if (!selectedPlane) return;
    commit({
      ...drawing,
      planes: drawing.planes.filter((plane) => plane.id !== selectedPlane.id),
    });
    setSelectedPlaneId(drawing.planes.find((plane) => plane.id !== selectedPlane.id)?.id ?? "");
  }

  function deleteSelectedPin() {
    if (!selectedPin) return;
    commit({
      ...drawing,
      penetrations: drawing.penetrations.filter((pin) => pin.id !== selectedPin.id),
    });
    setSelectedPinId(null);
  }

  /** Delete whatever the current mode has selected — the same target
   *  the visible panel's delete button would act on. */
  function deleteSelection() {
    if (mode === "edges" && selectedLine) deleteSelectedLine();
    else if (mode === "edges" && selectedEdge) deleteSelectedEdge();
    else if (mode === "facets" && selectedPlane) deleteSelectedFacet();
    else if (mode === "pins" && selectedPin) deleteSelectedPin();
  }

  /* ---------------- keyboard shortcuts ----------------
     Delete/Backspace removes the current selection; Cmd+Z / Ctrl+Z
     undoes and Cmd+Shift+Z / Ctrl+Shift+Z / Ctrl+Y redoes, through
     the same undo()/redo() the toolbar buttons call; Enter finishes
     an in-progress point-to-point chain (or a facet draft); Escape
     cancels the chain, leaves group mode, then clears the selection
     and any in-progress draft. Nothing fires while the
     user is typing in a form field (Backspace in the facet-name
     input must edit text, not delete geometry) or while the Help
     dialog is open. There is deliberately no vertex shortcut: the
     editor has no persistent vertex selection — corners are dragged,
     and removing one is exactly what Delete Edge does. */
  useEffect(() => {
    function isFormField(target: EventTarget | null): boolean {
      if (!(target instanceof HTMLElement)) return false;
      if (target.isContentEditable) return true;
      return target.closest("input, textarea, select, [contenteditable]") !== null;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (helpOpen || leaveConfirmOpen) return;
      if (isFormField(event.target)) return;
      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && key === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (event.ctrlKey && key === "y") {
        event.preventDefault();
        redo();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Delete" || event.key === "Backspace") {
        // Selections live in the Sketch view; in 3D there is nothing
        // visible to delete.
        if (view !== "sketch") return;
        event.preventDefault();
        deleteSelection();
        return;
      }
      if (event.key === "Enter") {
        // Finish what is being drawn: the sample point-to-point
        // chain, or a Draw-mode facet with enough corners. (The
        // form-field guard above keeps Enter in the sample-name
        // input from finishing a chain instead of editing text.)
        if (mode === "sample" && chainPointsRef.current.length) {
          event.preventDefault();
          finishChain();
          return;
        }
        if (mode === "draw" && draftPoints.length >= 3) {
          event.preventDefault();
          finishDraft();
          return;
        }
      }
      if (event.key === "Escape") {
        // Esc cancels the in-progress chain first, then leaves
        // group mode, then falls through to the long-standing
        // clear-selection / clear-draft behaviour.
        if (mode === "sample" && chainPointsRef.current.length) {
          cancelChain();
          return;
        }
        if (mode === "sample" && sampleGrouped) {
          setSampleGrouped(false);
          return;
        }
        if (grouped) {
          setGrouped(false);
          return;
        }
        setSelectedEdge(null);
        setSelectedLineId(null);
        setSelectedPinId(null);
        if (draftPoints.length) setDraftPoints([]);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // The handler reads the current selection/history closures, so it
    // re-subscribes whenever they change — cheap and always fresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    helpOpen,
    leaveConfirmOpen,
    view,
    mode,
    drawing,
    past,
    future,
    selectedEdge,
    selectedLineId,
    selectedPlane,
    selectedPin,
    draftPoints,
    sampleType,
    grouped,
    sampleGrouped,
  ]);

  const viewRotated = viewRotationDeg !== 0;
  const tileLayer = useMemo(() => {
    if (!geoRef || view !== "sketch") return null;
    // When the view is rotated, the backdrop layer rotates with it
    // (CSS transform in the render), so it must be a square big
    // enough to cover the canvas diagonal — otherwise the corners
    // would show empty background at angles near 45°.
    const layerW = viewRotated
      ? Math.ceil(Math.hypot(size.w, size.h)) + 512
      : Math.ceil(size.w * 1.5) + 256;
    const layerH = viewRotated ? layerW : Math.ceil(size.h * 1.5) + 256;
    // Past the deepest real tile level, fetch the z21 mosaic for the
    // (proportionally smaller) viewport it has to cover and upscale it
    // by `upscale` when rendering, so the backdrop survives deep zoom.
    const tileZoom = satelliteTileZoom(geoZoom);
    const upscale = satelliteUpscale(geoZoom);
    return {
      width: layerW,
      height: layerH,
      upscale,
      tiles: satelliteMapTiles(
        geoCenter.lat,
        geoCenter.lon,
        tileZoom,
        layerW / upscale,
        layerH / upscale,
      ),
    };
    // viewRotated (not the angle itself) is the dep: the mosaic only
    // needs rebuilding when rotation starts/stops, not per degree.
  }, [geoRef, view, size, geoCenter, geoZoom, viewRotated]);

  const gridLines = useMemo(() => {
    if (geoRef || view !== "sketch") return null;
    const stepFt = scale >= 8 ? 5 : scale >= 3 ? 10 : 25;
    // Widen the grid's extent when the view is rotated so the
    // rotated grid still covers the whole canvas.
    const fit = planRotationFitFactor(viewRotationDeg);
    const minX = localCenter.x - (size.w / 2 / scale) * fit;
    const maxX = localCenter.x + (size.w / 2 / scale) * fit;
    const minZ = localCenter.z - (size.h / 2 / scale) * fit;
    const maxZ = localCenter.z + (size.h / 2 / scale) * fit;
    const lines: { x1: number; y1: number; x2: number; y2: number; key: string }[] = [];
    for (let x = Math.floor(minX / stepFt) * stepFt; x <= maxX; x += stepFt) {
      const a = project({ x, z: minZ });
      const b = project({ x, z: maxZ });
      lines.push({ x1: a.px, y1: a.py, x2: b.px, y2: b.py, key: `v${x}` });
    }
    for (let z = Math.floor(minZ / stepFt) * stepFt; z <= maxZ; z += stepFt) {
      const a = project({ x: minX, z });
      const b = project({ x: maxX, z });
      lines.push({ x1: a.px, y1: a.py, x2: b.px, y2: b.py, key: `h${z}` });
    }
    return lines;
    // project closes over camera state; recompute when it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geoRef, view, scale, localCenter, size, viewRotationDeg]);

  /* Group frames (screen px): the projected bounds of every point
     in the grouped geometry, padded — one frame around the whole
     drawing (or the whole sample) while grouped, so the state is
     impossible to miss. Bounds come from the projected points
     themselves, so the frame is exact at any view rotation. */
  function projectedFrame(points: { x: number; z: number }[]) {
    if (!points.length) return null;
    const projected = points.map((point) => project(point));
    const pad = 12;
    return {
      minPx: Math.min(...projected.map((p) => p.px)) - pad,
      maxPx: Math.max(...projected.map((p) => p.px)) + pad,
      minPy: Math.min(...projected.map((p) => p.py)) - pad,
      maxPy: Math.max(...projected.map((p) => p.py)) + pad,
    };
  }
  const groupFrame = grouped
    ? projectedFrame([
        ...drawing.planes.flatMap((plane) => plane.points),
        ...sketchLines(drawing).flatMap((line) => [line.a, line.b]),
        ...drawing.penetrations,
      ])
    : null;
  const sampleGroupFrame =
    sampleGrouped && mode === "sample"
      ? projectedFrame(sampleStrokes.flatMap((stroke) => stroke.points))
      : null;

  /* Draw-mode rubber band geometry: last placed corner → the live
     cursor point, with the segment's true length for the readout. */
  const draftPreview = (() => {
    if (mode !== "draw" || !draftCursor || !draftPoints.length) return null;
    const last = draftPoints[draftPoints.length - 1]!;
    return {
      a: project(last),
      b: project(draftCursor),
      length: edgeLengthFt(last, draftCursor),
    };
  })();

  /* Measurement rulers: ground feet per screen pixel along the top
     and left canvas edges, sampled from the editor's own
     unprojection (100 screen px → its true plan distance), so the
     rulers read true ground distance at the current zoom/pan and
     stay honest under view rotation. The tick LABELS are drawing
     coordinates — feet from the drawing's origin along each view
     axis — so the numbers travel with the roof when the camera
     pans and the tick under a corner reads that corner's own
     position. Ticks come from src/lib/sketch-ruler.ts — no second
     scale source. */
  const ruler = (() => {
    if (view !== "sketch") return null;
    const origin = unproject(0, 0, 0);
    const right = unproject(100, 0, 0);
    const down = unproject(0, 100, 0);
    const across = { x: right.x - origin.x, z: right.z - origin.z };
    const downVec = { x: down.x - origin.x, z: down.z - origin.z };
    const feetAcross100 = Math.hypot(across.x, across.z);
    const feetDown100 = Math.hypot(downVec.x, downVec.z);
    if (!(feetAcross100 > 0) || !(feetDown100 > 0)) return null;
    // The canvas corner's drawing coordinate along each axis: the
    // corner plan point projected onto the axis unit vector.
    const topOffsetFt = (origin.x * across.x + origin.z * across.z) / feetAcross100;
    const leftOffsetFt = (origin.x * downVec.x + origin.z * downVec.z) / feetDown100;
    return {
      top: rulerTicks(100 / feetAcross100, size.w, undefined, topOffsetFt),
      left: rulerTicks(100 / feetDown100, size.h, undefined, leftOffsetFt),
    };
  })();

  function handleDone() {
    const problem = validateSketchDrawing(drawing);
    if (problem) {
      setError(problem);
      return;
    }
    onDone(drawing, changed);
  }

  const hints: Record<SketchMode, string> = {
    draw: "Draw point to point: click one point, then the next — straight lines that turn at exactly 90° (Right-angle snap, on by default; hold Alt for a free angle), with the length live on every segment. Two points make a line — pick its type right away — or click three or more corners for a facet, then click the first corner to close it. Points also snap to existing corners and edges: the yellow ring shows where the next click will land. Drag the map to pan; scroll to zoom.",
    edges:
      "Click an edge or a line to select it, then assign its type or delete it in Edge Actions. Drag green corners to reshape — they snap to existing points and edges; drag a line's body to move the whole line. On a phone, drag with your finger: the handles have large touch targets.",
    facets:
      "Click a facet to select it. See its pitch and area, re-slope it, or delete it. Drag green corners to reshape.",
    pins: "Click the roof to drop a pin (saved with the drawing as a penetration). Drag pins to move them.",
    sample:
      "Draw sample: pick a line type, then draw on the roof — freehand, straight two-point lines, or point to point (click each corner; Right-angle snap keeps turns at 90°). Every segment shows its length as you draw, and the rulers along the top and left edges read true feet. Pinch with two fingers to zoom while drawing. Samples save with this measurement and never change the measured drawing.",
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-background"
      role="dialog"
      aria-label={sampleStudio ? "Draw sample" : "Edit roof sketch"}
    >
      {sampleStudio ? (
        /* ---------- Draw sample studio header ----------
           The dedicated sample screen carries its own chrome: a
           Back that returns to the measurement workspace, the
           screen's name, and the zoom controls drawing needs.
           None of the sketch editor's mode / view / save controls
           exist here — samples save through their own panel, and
           leaving never touches the measured drawing. */
        <div className="flex flex-wrap items-center gap-1.5 bg-primary px-3 py-2 text-primary-foreground">
          <Button
            size="sm"
            variant="ghost"
            className="text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
            onClick={requestLeave}
          >
            <ArrowLeft /> Back
          </Button>
          <div className="mx-1 h-6 w-px bg-primary-foreground/30" />
          <span className="text-sm font-bold">Draw sample</span>
          {sampleTitle && (
            <span className="min-w-0 truncate text-xs text-primary-foreground/80">
              {sampleTitle}
            </span>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              disabled={!sampleStrokes.length || sampleBusy}
              onClick={() => void saveSample()}
            >
              <Save />
              {sampleBusy
                ? "Saving…"
                : sampleSaveState === "saved"
                  ? "Saved"
                  : sampleSaveState === "failed"
                    ? "Save failed"
                    : "Save"}
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
              aria-label="Zoom out"
              onClick={() => zoomBy(-1)}
            >
              <Minus />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
              aria-label="Zoom in"
              onClick={() => zoomBy(1)}
            >
              <Plus />
            </Button>
            <span className="min-w-12 text-center text-xs font-medium">
              {geoRef ? `z${geoZoom}` : `${Math.round(scale * 10) / 10} px/ft`}
            </span>
            <Button
              size="sm"
              variant="ghost"
              className="text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
              onClick={() => setHelpOpen(true)}
            >
              <Info /> Help
            </Button>
          </div>
        </div>
      ) : (
        <>
          {/* ---------- toolbar (reference layout) ---------- */}
          <div className="flex flex-wrap items-center gap-1.5 bg-primary px-3 py-2 text-primary-foreground">
            <Button
              size="sm"
              variant="ghost"
              className="text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
              onClick={() => setHelpOpen(true)}
            >
              <Info /> Help
            </Button>
            <div className="mx-1 h-6 w-px bg-primary-foreground/30" />
            <Button
              size="icon"
              variant="ghost"
              className="text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
              aria-label="Zoom out"
              onClick={() => zoomBy(-1)}
              disabled={view === "3d"}
            >
              <Minus />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
              aria-label="Zoom in"
              onClick={() => zoomBy(1)}
              disabled={view === "3d"}
            >
              <Plus />
            </Button>
            <span className="min-w-12 text-center text-xs font-medium">
              {view === "3d"
                ? "3D"
                : geoRef
                  ? `z${geoZoom}`
                  : `${Math.round(scale * 10) / 10} px/ft`}
            </span>
            <Button
              size="icon"
              variant="ghost"
              className="text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
              aria-label="Undo"
              title="Undo (⌘Z)"
              onClick={undo}
              disabled={!past.length}
            >
              <Undo2 />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
              aria-label="Redo"
              title="Redo (⌘⇧Z)"
              onClick={redo}
              disabled={!future.length}
            >
              <Redo2 />
            </Button>
            <div className="mx-1 h-6 w-px bg-primary-foreground/30" />
            <Button
              size="sm"
              variant={rotateMode && view === "sketch" ? "secondary" : "ghost"}
              className={
                rotateMode && view === "sketch"
                  ? ""
                  : "text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
              }
              onClick={() => {
                setRotateMode((on) => !on);
                setView("sketch");
              }}
              aria-pressed={rotateMode && view === "sketch"}
              disabled={view === "3d"}
            >
              <RotateCw /> Rotate
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
              aria-label="Rotate view 15° counter-clockwise"
              onClick={() => stepViewRotation(PLAN_ROTATION_STEP_DEG)}
              disabled={view === "3d"}
            >
              <RotateCcw />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
              aria-label="Rotate view 15° clockwise"
              onClick={() => stepViewRotation(-PLAN_ROTATION_STEP_DEG)}
              disabled={view === "3d"}
            >
              <RotateCw />
            </Button>
            {viewRotationDeg !== 0 && (
              <span className="min-w-10 text-center text-xs font-medium">
                {Math.round(viewRotationDeg)}°
              </span>
            )}
            <Button
              size="icon"
              variant="ghost"
              className="text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
              aria-label="Reset view rotation"
              onClick={() => setViewRotationDeg(0)}
              disabled={view === "3d" || viewRotationDeg === 0}
            >
              <Compass />
            </Button>
            <div className="mx-1 h-6 w-px bg-primary-foreground/30" />
            {MODE_BUTTONS.map(({ mode: buttonMode, label, icon: Icon }) => (
              <Button
                key={buttonMode}
                size="sm"
                variant={mode === buttonMode && view === "sketch" ? "secondary" : "ghost"}
                className={
                  mode === buttonMode && view === "sketch"
                    ? ""
                    : "text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
                }
                onClick={() => {
                  setMode(buttonMode);
                  setView("sketch");
                  setSnapIndicator(null);
                }}
                aria-pressed={mode === buttonMode && view === "sketch"}
              >
                <Icon /> {label}
              </Button>
            ))}
            {samples && (
              <Button
                size="sm"
                variant={mode === "sample" && view === "sketch" ? "secondary" : "ghost"}
                className={
                  mode === "sample" && view === "sketch"
                    ? ""
                    : "text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
                }
                onClick={() => {
                  // With a workspace behind this editor, Draw sample
                  // NAVIGATES to the dedicated sample screen (the
                  // workspace closes this editor and mounts the
                  // studio). The inline mode toggle below is only the
                  // fallback for mounts with no workspace to navigate.
                  if (onOpenSampleStudio) {
                    onOpenSampleStudio();
                    return;
                  }
                  setMode("sample");
                  setView("sketch");
                  setSnapIndicator(null);
                }}
                aria-pressed={mode === "sample" && view === "sketch"}
              >
                <PencilLine /> Draw sample
              </Button>
            )}
            <div className="mx-1 h-6 w-px bg-primary-foreground/30" />
            <Button
              size="sm"
              variant={view === "sketch" ? "secondary" : "ghost"}
              className={
                view === "sketch"
                  ? ""
                  : "text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
              }
              onClick={() => setView("sketch")}
              aria-pressed={view === "sketch"}
            >
              <PenTool /> Sketch
            </Button>
            <Button
              size="sm"
              variant={view === "3d" ? "secondary" : "ghost"}
              className={
                view === "3d"
                  ? ""
                  : "text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
              }
              onClick={() => {
                setView("3d");
                setRotateMode(false);
                setFitKey((key) => key + 1);
              }}
              aria-pressed={view === "3d"}
            >
              <Box /> 3D
            </Button>
            <div className="ml-auto flex items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                className="text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground"
                onClick={requestLeave}
              >
                <ArrowLeft /> Back
              </Button>
              <Button size="sm" variant="secondary" onClick={handleDone}>
                <Save /> Save
              </Button>
            </div>
          </div>
        </>
      )}

      {sampleStudio && (
        <p className="border-b border-border bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground">
          Pick a line type, then draw on the roof. Save when done.
        </p>
      )}

      {/* Below lg (phones, portrait tablets) the panel stacks under the
          canvas instead of squeezing it into a sliver beside a fixed
          288px sidebar; desktop keeps the side-by-side layout. */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* ---------- canvas ---------- */}
        <div ref={canvasWrapRef} className="relative min-w-0 flex-1 overflow-hidden bg-neutral-900">
          {view === "sketch" ? (
            <>
              {tileLayer && (
                <div
                  className="absolute left-1/2 top-1/2"
                  style={{
                    width: tileLayer.width,
                    height: tileLayer.height,
                    // CSS rotate() turns clockwise on screen for
                    // positive angles; the view rotation is counter-
                    // clockwise positive (plan-rotation convention),
                    // hence the negation — the backdrop then turns
                    // exactly with the SVG overlay above it.
                    transform: `translate(-50%, -50%) rotate(${-viewRotationDeg}deg)`,
                  }}
                  aria-hidden="true"
                >
                  {tileLayer.tiles.map((tile) => (
                    <img
                      key={tile.key}
                      src={tile.src}
                      alt=""
                      draggable={false}
                      className="absolute max-w-none select-none"
                      style={{
                        left: tile.left * tileLayer.upscale,
                        top: tile.top * tileLayer.upscale,
                        width: 256 * tileLayer.upscale,
                        height: 256 * tileLayer.upscale,
                      }}
                      onError={(event) => {
                        // Per-tile fallback, same as the order map:
                        // a Broward County tile that 404s swaps to
                        // the Esri tile for the same slot only.
                        const img = event.currentTarget;
                        if (tile.fallbackSrc && img.src !== tile.fallbackSrc)
                          img.src = tile.fallbackSrc;
                      }}
                    />
                  ))}
                </div>
              )}
              <svg
                ref={svgRef}
                width={size.w}
                height={size.h}
                className="absolute inset-0 touch-none"
                style={{ cursor: mode === "draw" || mode === "sample" ? "crosshair" : "grab" }}
                onPointerDown={onCanvasPointerDown}
                onPointerMove={onCanvasPointerMove}
                onPointerUp={onCanvasPointerUp}
                onPointerCancel={() => {
                  dragRef.current = null;
                  panRef.current = null;
                  rotateDragRef.current = null;
                  groupDragRef.current = null;
                  clearSampleGesture();
                  setActiveHandleKey(null);
                  setSnapIndicatorIfChanged(null);
                  setDraftCursor(null);
                  endTransient();
                }}
                onDoubleClick={() => {
                  // Pen-tool convention: a double-click finishes
                  // the point-to-point chain being placed.
                  if (mode === "sample" && sampleTool === "points") {
                    finishChainFromDoubleClick();
                  }
                }}
                onPointerLeave={() => {
                  // Hover preview only: leaving the canvas clears
                  // the snap ring (a drag holds pointer capture, so
                  // this cannot fire mid-drag).
                  if (!dragRef.current) setSnapIndicatorIfChanged(null);
                  if (!dragRef.current) setDraftCursor(null);
                }}
                role="img"
                aria-label="Roof sketch over satellite imagery. Drag corners to reshape the roof."
              >
                {gridLines?.map((line) => (
                  <line
                    key={line.key}
                    x1={line.x1}
                    y1={line.y1}
                    x2={line.x2}
                    y2={line.y2}
                    stroke="#ffffff"
                    strokeOpacity="0.12"
                    strokeWidth="1"
                  />
                ))}
                {showSystemSketch && (
                  <>
                    {/* Paint order matters: facet fills first, then every
                  edge and vertex above them. A later facet's fill used to
                  paint over (and, in Edges mode, hit-test over) the edges
                  of the facets drawn before it, so shared edges could not
                  be clicked and the Edge Actions looked dead. */}
                    {drawing.planes.map((plane, planeIndex) => {
                      const projected = plane.points.map((point) => project(point));
                      const polygonPoints = projected.map((p) => `${p.px},${p.py}`).join(" ");
                      const centroid = planeCentroid(plane);
                      const centroidPx = project(centroid);
                      const info = planePitchArea(plane);
                      return (
                        <g key={plane.id}>
                          <polygon
                            points={polygonPoints}
                            fill={ROOF_FACE_COLORS[planeIndex % ROOF_FACE_COLORS.length]}
                            fillOpacity={plane.id === selectedPlaneId ? 0.3 : 0.16}
                            stroke="none"
                            pointerEvents={mode === "facets" ? "auto" : "none"}
                            onPointerDown={(event) => {
                              if (mode !== "facets" || grouped) return;
                              event.stopPropagation();
                              // The fill covers the facet body, so a press
                              // near a corner lands here, not on the canvas:
                              // give the corner's touch target first claim.
                              if (startHandleDragNear(event)) return;
                              setSelectedPlaneId(plane.id);
                            }}
                            style={{ cursor: mode === "facets" ? "pointer" : undefined }}
                          />
                          {mode === "facets" && (
                            <text
                              x={centroidPx.px}
                              y={centroidPx.py}
                              textAnchor="middle"
                              fontSize="12"
                              fontWeight="700"
                              fill="#ffffff"
                              stroke="rgba(0,0,0,0.7)"
                              strokeWidth="3"
                              paintOrder="stroke"
                              pointerEvents="none"
                            >
                              {plane.name}
                              {info
                                ? ` · ${info.pitch.toFixed(1)}/12 · ${Math.round(info.area)} sf`
                                : ""}
                            </text>
                          )}
                        </g>
                      );
                    })}
                    {drawing.planes.map((plane) => {
                      const projected = plane.points.map((point) => project(point));
                      return (
                        <g key={plane.id}>
                          {plane.points.map((point, edgeIndex) => {
                            const a = projected[edgeIndex]!;
                            const b = projected[(edgeIndex + 1) % projected.length]!;
                            const type = plane.edges[edgeIndex] ?? "other";
                            const style = SKETCH_EDGE_STYLES[type];
                            const isSelected =
                              selectedEdge !== null &&
                              selectedEdge.planeId === plane.id &&
                              selectedEdge.edgeIndex === edgeIndex;
                            const mid = { px: (a.px + b.px) / 2, py: (a.py + b.py) / 2 };
                            return (
                              <g key={edgeIndex}>
                                <line
                                  x1={a.px}
                                  y1={a.py}
                                  x2={b.px}
                                  y2={b.py}
                                  stroke="transparent"
                                  strokeWidth="24"
                                  onPointerDown={(event) => {
                                    if (mode !== "edges" || grouped) return;
                                    event.stopPropagation();
                                    setSelectedPlaneId(plane.id);
                                    setSelectedEdge({ planeId: plane.id, edgeIndex });
                                    setSelectedLineId(null);
                                  }}
                                  style={{ cursor: mode === "edges" ? "pointer" : undefined }}
                                />
                                {isSelected && (
                                  <line
                                    x1={a.px}
                                    y1={a.py}
                                    x2={b.px}
                                    y2={b.py}
                                    stroke="#ffffff"
                                    strokeWidth="7"
                                    strokeLinecap="round"
                                    pointerEvents="none"
                                  />
                                )}
                                <line
                                  x1={a.px}
                                  y1={a.py}
                                  x2={b.px}
                                  y2={b.py}
                                  stroke={style.color}
                                  strokeWidth={isSelected ? 4 : 3}
                                  strokeLinecap="round"
                                  pointerEvents="none"
                                />
                                {showLengths && (
                                  <text
                                    x={mid.px}
                                    y={mid.py - 4}
                                    textAnchor="middle"
                                    fontSize="11"
                                    fontWeight="700"
                                    fill="#ffffff"
                                    stroke="rgba(0,0,0,0.7)"
                                    strokeWidth="3"
                                    paintOrder="stroke"
                                    pointerEvents="none"
                                  >
                                    {formatEdgeLength(
                                      edgeLengthFt(
                                        point,
                                        plane.points[(edgeIndex + 1) % plane.points.length]!,
                                      ),
                                    )}
                                  </text>
                                )}
                                {showLabels && (
                                  <text
                                    x={mid.px}
                                    y={mid.py + 12}
                                    textAnchor="middle"
                                    fontSize="8.5"
                                    fontWeight="600"
                                    fill={style.color}
                                    stroke="rgba(0,0,0,0.7)"
                                    strokeWidth="3"
                                    paintOrder="stroke"
                                    pointerEvents="none"
                                    style={{ textTransform: "uppercase" }}
                                  >
                                    {style.label}
                                  </text>
                                )}
                                {mode === "draw" && plane.id === selectedPlaneId && (
                                  <circle
                                    cx={mid.px}
                                    cy={mid.py}
                                    r={hoverHandleKey === `mid:${plane.id}:${edgeIndex}` ? 8 : 6}
                                    fill="#ffffff"
                                    stroke="#111827"
                                    strokeWidth="1.5"
                                    onPointerEnter={() =>
                                      setHoverHandleKey(`mid:${plane.id}:${edgeIndex}`)
                                    }
                                    onPointerLeave={() =>
                                      setHoverHandleKey((current) =>
                                        current === `mid:${plane.id}:${edgeIndex}` ? null : current,
                                      )
                                    }
                                    onPointerDown={(event) => {
                                      event.stopPropagation();
                                      insertMidpointCorner(plane.id, edgeIndex);
                                      svgRef.current?.setPointerCapture(event.pointerId);
                                    }}
                                    style={{ cursor: "copy" }}
                                  >
                                    <title>Insert corner on this edge</title>
                                  </circle>
                                )}
                              </g>
                            );
                          })}
                          {!grouped &&
                            projected.map((position, vertexIndex) => {
                              const handleKey = `v:${plane.id}:${vertexIndex}`;
                              const isActive = activeHandleKey === handleKey;
                              const isHot = !isActive && hoverHandleKey === handleKey;
                              const onVertexPointerDown = (event: ReactPointerEvent) => {
                                if (mode === "pins" || mode === "sample") return;
                                event.stopPropagation();
                                setSelectedPlaneId(plane.id);
                                setActiveHandleKey(handleKey);
                                dragRef.current = {
                                  kind: "vertex",
                                  planeId: plane.id,
                                  vertexIndex,
                                };
                                svgRef.current?.setPointerCapture(event.pointerId);
                              };
                              return (
                                <circle
                                  key={vertexIndex}
                                  cx={position.px}
                                  cy={position.py}
                                  r={isActive ? 8.5 : isHot ? 7.5 : 5.5}
                                  fill={isActive ? "#16A34A" : isHot ? "#4ADE80" : "#22C55E"}
                                  stroke="#ffffff"
                                  strokeWidth={isActive ? 3 : 2}
                                  onPointerEnter={() => setHoverHandleKey(handleKey)}
                                  onPointerLeave={() =>
                                    setHoverHandleKey((current) =>
                                      current === handleKey ? null : current,
                                    )
                                  }
                                  onPointerDown={onVertexPointerDown}
                                  style={{ cursor: "move" }}
                                />
                              );
                            })}
                        </g>
                      );
                    })}
                    {/* Standalone 2-point lines (drawing.sketch_lines):
                  drawn in Draw mode with two clicks and labelled
                  there, then selected, re-typed and dragged here in
                  Edges mode like any facet edge. Green ends drag one
                  end; dragging the line body (the wide invisible hit
                  line) moves the whole line without changing its
                  length or direction. */}
                    {sketchLines(drawing).map((line) => {
                      const a = project(line.a);
                      const b = project(line.b);
                      const style = SKETCH_EDGE_STYLES[line.type];
                      const isSelected = line.id === selectedLineId;
                      const mid = { px: (a.px + b.px) / 2, py: (a.py + b.py) / 2 };
                      return (
                        <g key={line.id}>
                          <line
                            x1={a.px}
                            y1={a.py}
                            x2={b.px}
                            y2={b.py}
                            stroke="transparent"
                            strokeWidth="24"
                            onPointerDown={(event) => {
                              if (mode !== "edges" || grouped) return;
                              event.stopPropagation();
                              setSelectedLineId(line.id);
                              setSelectedEdge(null);
                              setActiveHandleKey(`ls:${line.id}`);
                              const { px, py } = pointerPosition(event);
                              const plan = unproject(px, py, 0);
                              dragRef.current = {
                                kind: "line-segment",
                                lineId: line.id,
                                lastX: plan.x,
                                lastZ: plan.z,
                              };
                              svgRef.current?.setPointerCapture(event.pointerId);
                            }}
                            style={{ cursor: mode === "edges" ? "move" : undefined }}
                          />
                          {isSelected && (
                            <line
                              x1={a.px}
                              y1={a.py}
                              x2={b.px}
                              y2={b.py}
                              stroke="#ffffff"
                              strokeWidth="7"
                              strokeLinecap="round"
                              pointerEvents="none"
                            />
                          )}
                          <line
                            x1={a.px}
                            y1={a.py}
                            x2={b.px}
                            y2={b.py}
                            stroke={style.color}
                            strokeWidth={isSelected ? 4 : 3}
                            strokeLinecap="round"
                            pointerEvents="none"
                          />
                          {showLengths && (
                            <text
                              x={mid.px}
                              y={mid.py - 4}
                              textAnchor="middle"
                              fontSize="11"
                              fontWeight="700"
                              fill="#ffffff"
                              stroke="rgba(0,0,0,0.7)"
                              strokeWidth="3"
                              paintOrder="stroke"
                              pointerEvents="none"
                            >
                              {formatEdgeLength(sketchLineLengthFt(line))}
                            </text>
                          )}
                          {showLabels && (
                            <text
                              x={mid.px}
                              y={mid.py + 12}
                              textAnchor="middle"
                              fontSize="8.5"
                              fontWeight="600"
                              fill={style.color}
                              stroke="rgba(0,0,0,0.7)"
                              strokeWidth="3"
                              paintOrder="stroke"
                              pointerEvents="none"
                              style={{ textTransform: "uppercase" }}
                            >
                              {style.label}
                            </text>
                          )}
                          {!grouped &&
                            (["a", "b"] as const).map((which) => {
                              const position = which === "a" ? a : b;
                              const handleKey = `le:${line.id}:${which}`;
                              const isActive = activeHandleKey === handleKey;
                              const isHot = !isActive && hoverHandleKey === handleKey;
                              const startEndDrag = (event: ReactPointerEvent) => {
                                if (mode === "pins" || mode === "sample") return;
                                event.stopPropagation();
                                setSelectedLineId(line.id);
                                setSelectedEdge(null);
                                setActiveHandleKey(handleKey);
                                dragRef.current = { kind: "line-endpoint", lineId: line.id, which };
                                svgRef.current?.setPointerCapture(event.pointerId);
                              };
                              return (
                                <circle
                                  key={which}
                                  cx={position.px}
                                  cy={position.py}
                                  r={isActive ? 8.5 : isHot ? 7.5 : 5.5}
                                  fill={isActive ? "#16A34A" : isHot ? "#4ADE80" : "#22C55E"}
                                  stroke="#ffffff"
                                  strokeWidth={isActive ? 3 : 2}
                                  onPointerEnter={() => setHoverHandleKey(handleKey)}
                                  onPointerLeave={() =>
                                    setHoverHandleKey((current) =>
                                      current === handleKey ? null : current,
                                    )
                                  }
                                  onPointerDown={startEndDrag}
                                  style={{ cursor: "move" }}
                                >
                                  <title>Drag to move this end of the line</title>
                                </circle>
                              );
                            })}
                        </g>
                      );
                    })}
                    {draftPoints.length > 0 && (
                      <g>
                        <polyline
                          points={draftPoints
                            .map((point) => {
                              const p = project(point);
                              return `${p.px},${p.py}`;
                            })
                            .join(" ")}
                          fill="none"
                          stroke="#FACC15"
                          strokeWidth="2.5"
                          strokeDasharray="6 4"
                          pointerEvents="none"
                        />
                        {draftPoints.map((point, index) => {
                          const p = project(point);
                          return (
                            <circle
                              key={index}
                              cx={p.px}
                              cy={p.py}
                              r={index === 0 && draftPoints.length >= 3 ? 9 : 5.5}
                              fill={index === 0 && draftPoints.length >= 3 ? "#FACC15" : "#22C55E"}
                              stroke="#ffffff"
                              strokeWidth="2"
                              pointerEvents="none"
                            />
                          );
                        })}
                        {/* Placed draft segments carry their lengths
                          as they are drawn, like finished edges. */}
                        {showLengths &&
                          draftPoints.slice(1).map((point, index) => {
                            const a = draftPoints[index]!;
                            const pa = project(a);
                            const pb = project(point);
                            return (
                              <text
                                key={`draft-len-${index}`}
                                x={(pa.px + pb.px) / 2}
                                y={(pa.py + pb.py) / 2 - 4}
                                textAnchor="middle"
                                fontSize="11"
                                fontWeight="700"
                                fill="#ffffff"
                                stroke="rgba(0,0,0,0.7)"
                                strokeWidth="3"
                                paintOrder="stroke"
                                pointerEvents="none"
                              >
                                {formatEdgeLength(edgeLengthFt(a, point))}
                              </text>
                            );
                          })}
                        {/* Rubber band: the next segment, with its
                          live length, following the pointer. */}
                        {draftPreview && draftPreview.length >= 0.1 && (
                          <g pointerEvents="none">
                            <line
                              x1={draftPreview.a.px}
                              y1={draftPreview.a.py}
                              x2={draftPreview.b.px}
                              y2={draftPreview.b.py}
                              stroke="#FACC15"
                              strokeWidth="2.5"
                              strokeDasharray="6 4"
                            />
                            <text
                              data-testid="draft-live-length"
                              x={(draftPreview.a.px + draftPreview.b.px) / 2}
                              y={(draftPreview.a.py + draftPreview.b.py) / 2 - 4}
                              textAnchor="middle"
                              fontSize="11"
                              fontWeight="700"
                              fill="#ffffff"
                              stroke="rgba(0,0,0,0.7)"
                              strokeWidth="3"
                              paintOrder="stroke"
                            >
                              {formatEdgeLength(draftPreview.length)}
                            </text>
                          </g>
                        )}
                      </g>
                    )}
                    {/* Snap preview: solid ring = the point will land
                  exactly on an existing corner; dashed ring = it
                  will land on an existing edge. */}
                    {snapIndicator && (
                      <g pointerEvents="none">
                        <circle
                          cx={snapIndicator.px}
                          cy={snapIndicator.py}
                          r={snapIndicator.kind === "point" ? 10 : 9}
                          fill="none"
                          stroke="#FACC15"
                          strokeWidth="2.5"
                          strokeDasharray={snapIndicator.kind === "edge" ? "3 3" : undefined}
                        />
                        {snapIndicator.kind === "point" && (
                          <circle
                            cx={snapIndicator.px}
                            cy={snapIndicator.py}
                            r={2.5}
                            fill="#FACC15"
                          />
                        )}
                      </g>
                    )}
                    {drawing.penetrations.map((pin) => {
                      const position = project(pin);
                      const isSelected = pin.id === selectedPinId;
                      return (
                        <g
                          key={pin.id}
                          transform={`translate(${position.px},${position.py})`}
                          onPointerDown={(event) => {
                            if (mode !== "pins") return;
                            event.stopPropagation();
                            startPinDrag(pin.id, event.pointerId);
                          }}
                          style={{ cursor: mode === "pins" ? "move" : undefined }}
                          pointerEvents={mode === "pins" ? "auto" : "none"}
                        >
                          {/* Touch target around the pin marker. */}
                          <circle r={20} fill="transparent" />
                          <circle
                            r={isSelected ? 13 : 11}
                            fill={PENETRATION_COLORS[pin.kind]}
                            stroke="#ffffff"
                            strokeWidth={isSelected ? 3 : 2}
                          />
                          <text
                            textAnchor="middle"
                            dy="3.5"
                            fontSize="10"
                            fontWeight="800"
                            fill="#ffffff"
                            pointerEvents="none"
                          >
                            {PENETRATION_LABELS[pin.kind].charAt(0)}
                          </text>
                        </g>
                      );
                    })}
                    {/* Group frame: while the drawing is grouped,
                      one dashed frame wraps the whole drawing and
                      the individual handles are gone — a drag
                      anywhere slides everything together. */}
                    {groupFrame && (
                      <g data-testid="group-frame" pointerEvents="none">
                        <rect
                          x={groupFrame.minPx}
                          y={groupFrame.minPy}
                          width={groupFrame.maxPx - groupFrame.minPx}
                          height={groupFrame.maxPy - groupFrame.minPy}
                          fill="rgba(250, 204, 21, 0.06)"
                          stroke="#FACC15"
                          strokeWidth="2"
                          strokeDasharray="8 5"
                        />
                        {[
                          [groupFrame.minPx, groupFrame.minPy],
                          [groupFrame.maxPx, groupFrame.minPy],
                          [groupFrame.minPx, groupFrame.maxPy],
                          [groupFrame.maxPx, groupFrame.maxPy],
                        ].map(([cx, cy], index) => (
                          <rect
                            key={index}
                            x={cx! - 4.5}
                            y={cy! - 4.5}
                            width={9}
                            height={9}
                            fill="#FACC15"
                            stroke="#111827"
                            strokeWidth="1"
                          />
                        ))}
                        <text
                          x={groupFrame.minPx + 2}
                          y={groupFrame.minPy > 30 ? groupFrame.minPy - 8 : groupFrame.minPy + 18}
                          fontSize="12"
                          fontWeight="700"
                          fill="#FACC15"
                          stroke="rgba(0,0,0,0.7)"
                          strokeWidth="3"
                          paintOrder="stroke"
                        >
                          Grouped — drag to move all lines together
                        </text>
                      </g>
                    )}
                  </>
                )}
                {/* Draw-sample strokes: a SAVED sample being viewed
                  renders under the draft strokes, dimmer, in every
                  mode; the in-progress sample (draft + the stroke
                  under the finger) renders only in Draw sample mode.
                  All pointerEvents none — samples are viewed and
                  drawn on the canvas itself, never grabbed. */}
                {viewingSample &&
                  viewingSample.strokes.map((stroke) => {
                    const style = SAMPLE_EDGE_STYLES[stroke.type];
                    return (
                      <polyline
                        key={`view:${stroke.id}`}
                        points={stroke.points
                          .map((point) => {
                            const p = project(point);
                            return `${p.px},${p.py}`;
                          })
                          .join(" ")}
                        fill="none"
                        stroke={style.color}
                        strokeWidth="3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity={0.65}
                        pointerEvents="none"
                      />
                    );
                  })}
                {mode === "sample" &&
                  [...sampleStrokes, ...(activeStroke ? [activeStroke] : [])].map((stroke) => {
                    const style = SAMPLE_EDGE_STYLES[stroke.type];
                    const midPoint = stroke.points[Math.floor(stroke.points.length / 2)]!;
                    const mid = project(midPoint);
                    return (
                      <g key={`draft:${stroke.id}`} pointerEvents="none">
                        <polyline
                          points={stroke.points
                            .map((point) => {
                              const p = project(point);
                              return `${p.px},${p.py}`;
                            })
                            .join(" ")}
                          fill="none"
                          stroke={style.color}
                          strokeWidth="3"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        {showLengths && stroke.points.length >= 2 && (
                          <text
                            x={mid.px}
                            y={mid.py - 4}
                            textAnchor="middle"
                            fontSize="11"
                            fontWeight="700"
                            fill="#ffffff"
                            stroke="rgba(0,0,0,0.7)"
                            strokeWidth="3"
                            paintOrder="stroke"
                          >
                            {formatEdgeLength(strokeLengthFt(stroke))}
                          </text>
                        )}
                        {showLabels && stroke.points.length >= 2 && (
                          <text
                            x={mid.px}
                            y={mid.py + 12}
                            textAnchor="middle"
                            fontSize="8.5"
                            fontWeight="600"
                            fill={style.color}
                            stroke="rgba(0,0,0,0.7)"
                            strokeWidth="3"
                            paintOrder="stroke"
                            style={{ textTransform: "uppercase" }}
                          >
                            {style.label}
                          </text>
                        )}
                      </g>
                    );
                  })}
                {/* Point-to-point chain in progress: placed corners
                  joined by straight segments with their lengths,
                  plus the live rubber band to the (snapped) cursor
                  corner with its own running length. */}
                {mode === "sample" && chainPoints.length > 0 && (
                  <g pointerEvents="none">
                    <polyline
                      points={chainPoints
                        .map((point) => {
                          const p = project(point);
                          return `${p.px},${p.py}`;
                        })
                        .join(" ")}
                      fill="none"
                      stroke={SAMPLE_EDGE_STYLES[sampleType].color}
                      strokeWidth="3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    {chainPoints.slice(1).map((point, index) => {
                      const a = chainPoints[index]!;
                      const pa = project(a);
                      const pb = project(point);
                      return (
                        <text
                          key={`chain-len-${index}`}
                          data-testid="chain-segment-length"
                          x={(pa.px + pb.px) / 2}
                          y={(pa.py + pb.py) / 2 - 4}
                          textAnchor="middle"
                          fontSize="11"
                          fontWeight="700"
                          fill="#ffffff"
                          stroke="rgba(0,0,0,0.7)"
                          strokeWidth="3"
                          paintOrder="stroke"
                        >
                          {formatEdgeLength(Math.hypot(point.x - a.x, point.z - a.z))}
                        </text>
                      );
                    })}
                    {chainCursor &&
                      (() => {
                        const last = chainPoints[chainPoints.length - 1]!;
                        const a = project(last);
                        const b = project(chainCursor);
                        const length = Math.hypot(chainCursor.x - last.x, chainCursor.z - last.z);
                        if (length < 0.1) return null;
                        return (
                          <>
                            <line
                              x1={a.px}
                              y1={a.py}
                              x2={b.px}
                              y2={b.py}
                              stroke={SAMPLE_EDGE_STYLES[sampleType].color}
                              strokeWidth="2.5"
                              strokeDasharray="6 4"
                            />
                            <text
                              data-testid="chain-live-length"
                              x={(a.px + b.px) / 2}
                              y={(a.py + b.py) / 2 - 4}
                              textAnchor="middle"
                              fontSize="11"
                              fontWeight="700"
                              fill="#ffffff"
                              stroke="rgba(0,0,0,0.7)"
                              strokeWidth="3"
                              paintOrder="stroke"
                            >
                              {formatEdgeLength(length)}
                            </text>
                          </>
                        );
                      })()}
                    {chainPoints.map((point, index) => {
                      const p = project(point);
                      return (
                        <circle
                          key={`chain-pt-${index}`}
                          cx={p.px}
                          cy={p.py}
                          r={5}
                          fill={SAMPLE_EDGE_STYLES[sampleType].color}
                          stroke="#ffffff"
                          strokeWidth="2"
                        />
                      );
                    })}
                  </g>
                )}
                {/* Sample group frame: same contract as the drawing
                  group — one frame, no per-line handles, drag
                  slides everything. */}
                {sampleGroupFrame && (
                  <g data-testid="sample-group-frame" pointerEvents="none">
                    <rect
                      x={sampleGroupFrame.minPx}
                      y={sampleGroupFrame.minPy}
                      width={sampleGroupFrame.maxPx - sampleGroupFrame.minPx}
                      height={sampleGroupFrame.maxPy - sampleGroupFrame.minPy}
                      fill="rgba(250, 204, 21, 0.06)"
                      stroke="#FACC15"
                      strokeWidth="2"
                      strokeDasharray="8 5"
                    />
                    {[
                      [sampleGroupFrame.minPx, sampleGroupFrame.minPy],
                      [sampleGroupFrame.maxPx, sampleGroupFrame.minPy],
                      [sampleGroupFrame.minPx, sampleGroupFrame.maxPy],
                      [sampleGroupFrame.maxPx, sampleGroupFrame.maxPy],
                    ].map(([cx, cy], index) => (
                      <rect
                        key={index}
                        x={cx! - 4.5}
                        y={cy! - 4.5}
                        width={9}
                        height={9}
                        fill="#FACC15"
                        stroke="#111827"
                        strokeWidth="1"
                      />
                    ))}
                    <text
                      x={sampleGroupFrame.minPx + 2}
                      y={
                        sampleGroupFrame.minPy > 30
                          ? sampleGroupFrame.minPy - 8
                          : sampleGroupFrame.minPy + 18
                      }
                      fontSize="12"
                      fontWeight="700"
                      fill="#FACC15"
                      stroke="rgba(0,0,0,0.7)"
                      strokeWidth="3"
                      paintOrder="stroke"
                    >
                      Grouped — drag to slide all lines together
                    </text>
                  </g>
                )}
              </svg>
              {/* Measurement rulers (Fredy, 2026-12-08): true ground
                feet along the top and left canvas edges, derived
                from the editor's own projection — they rescale and
                scroll with the camera, so what the ruler says is
                what a segment measures. The strips are deliberately
                chunky and high-contrast (26 px, near-solid backing,
                11 px labels): the first version's 18 px translucent
                strip with 9 px labels was on the canvas but Fredy
                could not see it on a phone over a bright aerial.
                Overlays sit OUTSIDE the drawing svg and never take
                pointer events. */}
              {ruler && (
                <>
                  <div
                    className="pointer-events-none absolute left-[26px] top-0"
                    style={{ width: Math.max(0, size.w - 26), height: 26 }}
                    data-testid="sketch-ruler-top"
                    aria-hidden="true"
                  >
                    <svg width={Math.max(0, size.w - 26)} height={26}>
                      <rect width="100%" height={26} fill="rgba(0,0,0,0.85)" />
                      {ruler.top.minor
                        .filter((tick) => tick.px >= 26)
                        .map((tick) => (
                          <line
                            key={`tm${tick.px}`}
                            x1={tick.px - 26}
                            y1={19}
                            x2={tick.px - 26}
                            y2={26}
                            stroke="rgba(255,255,255,0.5)"
                            strokeWidth={1}
                          />
                        ))}
                      {ruler.top.major
                        .filter((tick) => tick.px >= 26)
                        .map((tick) => (
                          <g key={`tM${tick.feet}`}>
                            <line
                              x1={tick.px - 26}
                              y1={12}
                              x2={tick.px - 26}
                              y2={26}
                              stroke="rgba(255,255,255,0.95)"
                              strokeWidth={1}
                            />
                            <text x={tick.px - 26 + 3} y={12} fontSize={11} fill="#ffffff">
                              {tick.feet}
                            </text>
                          </g>
                        ))}
                    </svg>
                  </div>
                  <div
                    className="pointer-events-none absolute left-0 top-[26px]"
                    style={{ width: 26, height: Math.max(0, size.h - 26) }}
                    data-testid="sketch-ruler-left"
                    aria-hidden="true"
                  >
                    <svg width={26} height={Math.max(0, size.h - 26)}>
                      <rect width={26} height="100%" fill="rgba(0,0,0,0.85)" />
                      {ruler.left.minor
                        .filter((tick) => tick.px >= 26)
                        .map((tick) => (
                          <line
                            key={`lm${tick.px}`}
                            x1={19}
                            y1={tick.px - 26}
                            x2={26}
                            y2={tick.px - 26}
                            stroke="rgba(255,255,255,0.5)"
                            strokeWidth={1}
                          />
                        ))}
                      {ruler.left.major
                        .filter((tick) => tick.px >= 26)
                        .map((tick) => (
                          <g key={`lM${tick.feet}`}>
                            <line
                              x1={12}
                              y1={tick.px - 26}
                              x2={26}
                              y2={tick.px - 26}
                              stroke="rgba(255,255,255,0.95)"
                              strokeWidth={1}
                            />
                            <text
                              x={13}
                              y={tick.px - 26 - 3}
                              fontSize={11}
                              fill="#ffffff"
                              textAnchor="end"
                              transform={`rotate(-90 13 ${tick.px - 26 - 3})`}
                            >
                              {tick.feet}
                            </text>
                          </g>
                        ))}
                    </svg>
                  </div>
                  <div
                    className="pointer-events-none absolute left-0 top-0 flex items-center justify-center bg-black/85 text-[10px] font-bold text-white"
                    style={{ width: 26, height: 26 }}
                    aria-hidden="true"
                  >
                    ft
                  </div>
                </>
              )}
              {viewingSample && (
                <div className="absolute left-2 top-2 flex max-w-[92%] flex-wrap items-center gap-1.5 rounded bg-black/70 px-2 py-1.5 text-white">
                  <span className="text-xs font-semibold">{viewingSample.name}</span>
                  <span className="text-[11px] text-white/70">
                    sample sketch — not the measured drawing
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-7 px-2 text-xs"
                    disabled={sampleDownloading !== null}
                    onClick={() => void downloadSample(viewingSample, "aerial")}
                  >
                    <ImageDown /> PNG
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-7 px-2 text-xs"
                    disabled={sampleDownloading !== null}
                    onClick={() => void downloadSample(viewingSample, "lines")}
                  >
                    <ImageDown /> Lines
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="h-7 px-2 text-xs"
                    disabled={sampleDownloading !== null}
                    onClick={() => void downloadSample(viewingSample, "pdf")}
                  >
                    <FileDown /> PDF
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs text-white hover:bg-white/15 hover:text-white"
                    onClick={() => setViewingSampleId(null)}
                  >
                    Close
                  </Button>
                </div>
              )}
              <div className="pointer-events-none absolute bottom-2 left-2 rounded bg-black/55 px-2 py-1 text-[11px] text-white">
                {geoRef
                  ? "Imagery: Esri World Imagery"
                  : "No satellite reference saved for this drawing — measured grid shown; dimensions stay exact."}
              </div>
            </>
          ) : (
            <>
              <DrawingErrorBoundary>
                <Suspense fallback={<p className="p-8 text-muted-foreground">Loading 3D view…</p>}>
                  <Scene
                    drawing={drawing}
                    selected={selectedPlaneId}
                    onSelect={setSelectedPlaneId}
                    view="3d"
                    fitKey={fitKey}
                    autoRotate={false}
                    zoomDirection="in"
                    zoomKey={0}
                  />
                </Suspense>
              </DrawingErrorBoundary>
              <Button
                size="sm"
                variant="secondary"
                className="absolute right-3 top-3"
                onClick={() => setFitKey((key) => key + 1)}
              >
                <RotateCcw /> Reset view
              </Button>
              <div className="pointer-events-none absolute bottom-2 left-2 rounded bg-black/55 px-2 py-1 text-[11px] text-white">
                Drag to orbit · Scroll to zoom · Right-drag to pan. The model is built from this
                drawing's facets and elevations — switch back to Sketch to keep editing.
              </div>
            </>
          )}
        </div>

        {/* ---------- right panel ---------- */}
        <aside className="flex max-h-[36%] w-full shrink-0 flex-col gap-4 overflow-y-auto border-t border-border bg-background p-3 lg:max-h-none lg:w-72 lg:border-l lg:border-t-0">
          <section>
            <h3 className="mb-2 text-sm font-semibold text-primary">Drawing Options</h3>
            {(
              [
                // The draw-mode Right-angle snap governs Edit Sketch
                // drawing only; the sample panel (studio or inline)
                // has its own Right-angle snap switch for the chain
                // tool, and two same-named switches would collide.
                // While sampling, this row is simply not offered.
                ...(sampleStudio || mode === "sample"
                  ? []
                  : [
                      [
                        "Right-angle snap",
                        drawRightAngleSnap,
                        setDrawRightAngleSnap,
                        "Point-to-point lines turn at exactly 90° while you draw (on by default; hold Alt for one free angle).",
                      ] as const,
                      [
                        "Angle snap while dragging",
                        dragAngleSnap,
                        setDragAngleSnap,
                        "Dragged corners and line ends snap to the 45° family of angles. Off by default, so a drag lands exactly where you put it.",
                      ] as const,
                    ]),
                [
                  "Line Length",
                  showLengths,
                  setShowLengths,
                  "Show each edge's length on the drawing",
                ],
                [
                  "Line Labels",
                  showLabels,
                  setShowLabels,
                  "Show each edge's type name on the drawing",
                ],
              ] as const
            ).map(([label, value, setValue, hint]) => (
              <div key={label} className="flex items-center justify-between gap-2 py-1.5">
                <div>
                  <p className="text-sm font-medium">{label}</p>
                  <p className="text-[11px] text-muted-foreground">{hint}</p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={value}
                  aria-label={label}
                  onClick={() => setValue(!value)}
                  className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${value ? "bg-primary" : "bg-muted-foreground/40"}`}
                >
                  <span
                    className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${value ? "left-[22px]" : "left-0.5"}`}
                  />
                </button>
              </div>
            ))}
            {mode !== "sample" && (
              <div className="mt-2 border-t border-border pt-3">
                <Button
                  size="sm"
                  variant={grouped ? "default" : "outline"}
                  className="w-full"
                  aria-pressed={grouped}
                  onClick={() => setGrouped((on) => !on)}
                >
                  {grouped ? (
                    <>
                      <Ungroup /> Ungroup
                    </>
                  ) : (
                    <>
                      <Group /> Group all lines
                    </>
                  )}
                </Button>
                <p className="mt-1.5 text-[11px] text-muted-foreground">
                  {grouped
                    ? "Grouped — drag the drawing to slide every line together onto the house. Nothing stretches, and one Undo takes the whole move back."
                    : "Slide the whole drawing as one piece when it sits off the house."}
                </p>
              </div>
            )}
          </section>

          {mode === "edges" && (
            <section>
              <h3 className="mb-2 text-sm font-semibold text-primary">Edge Actions</h3>
              {selectedEdgeData ? (
                <p className="mb-2 text-xs text-muted-foreground">
                  Edge {selectedEdge!.edgeIndex + 1} · {selectedEdgeData.plane.name} ·{" "}
                  {formatEdgeLength(selectedEdgeData.length)}
                </p>
              ) : selectedLine ? (
                <p className="mb-2 text-xs text-muted-foreground">
                  Line · {formatEdgeLength(sketchLineLengthFt(selectedLine))} ·{" "}
                  {SKETCH_EDGE_STYLES[selectedLine.type].label}
                </p>
              ) : (
                <p className="mb-2 text-xs text-muted-foreground">
                  Click an edge or a line in the drawing to select it.
                </p>
              )}
              <div className="flex flex-col gap-1">
                {SKETCH_EDGE_ACTION_ORDER.map((type) => {
                  const style = SKETCH_EDGE_STYLES[type];
                  const active = selectedEdgeData?.type === type || selectedLine?.type === type;
                  const enabled = Boolean(selectedEdgeData || selectedLine);
                  return (
                    <button
                      key={type}
                      type="button"
                      disabled={!enabled}
                      onClick={() => {
                        if (selectedLine) commit(retypeSketchLine(drawing, selectedLine.id, type));
                        else if (selectedEdge)
                          commit(
                            retypeEdge(drawing, selectedEdge.planeId, selectedEdge.edgeIndex, type),
                          );
                      }}
                      className={`flex items-center gap-2 rounded-md border px-2 py-1.5 text-left text-sm disabled:opacity-45 ${
                        active
                          ? "border-primary bg-primary/10 font-semibold"
                          : "border-border hover:bg-muted"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="inline-block h-3 w-3 rounded-sm"
                        style={{ backgroundColor: style.color }}
                      />
                      {style.label}
                    </button>
                  );
                })}
              </div>
              <div className="mt-3 flex flex-col gap-1">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!selectedEdgeData}
                  title="Delete edge (⌫)"
                  onClick={deleteSelectedEdge}
                >
                  <Trash2 /> Delete Edge
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!selectedLine}
                  title="Delete line (⌫)"
                  onClick={deleteSelectedLine}
                >
                  <Trash2 /> Delete Line
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!drawing.planes.length}
                  onClick={() => {
                    if (
                      !window.confirm(
                        "Delete every edge and facet in this sketch? You can undo it.",
                      )
                    )
                      return;
                    commit(deleteAllEdges(drawing));
                    setSelectedEdge(null);
                    setSelectedLineId(null);
                  }}
                >
                  <Trash2 /> Delete All Edges
                </Button>
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground">
                Deleting an edge removes the corner at its end and merges the two neighbouring edges
                into one. A line is a standalone 2-point segment: it is saved with the drawing but
                does not change facet areas or the measured edge totals. Step marks where the roof
                meets a wall at an angle, Wall where it meets a wall horizontally — the two labels
                RoofSnap uses to account for the overhang strip between the wall and the eave.
                Re-typing a facet edge moves its length between the classification totals, like any
                re-type.
              </p>
            </section>
          )}

          {mode === "facets" && (
            <section>
              <h3 className="mb-2 text-sm font-semibold text-primary">Facets</h3>
              <div className="mb-3 flex flex-col gap-1">
                {drawing.planes.map((plane) => {
                  const info = planePitchArea(plane);
                  return (
                    <button
                      key={plane.id}
                      type="button"
                      onClick={() => setSelectedPlaneId(plane.id)}
                      className={`rounded-md border px-2 py-1.5 text-left text-sm ${
                        plane.id === selectedPlaneId
                          ? "border-primary bg-primary/10 font-semibold"
                          : "border-border hover:bg-muted"
                      }`}
                    >
                      {plane.name}
                      <span className="block text-[11px] font-normal text-muted-foreground">
                        {info
                          ? `${info.pitch.toFixed(1)}/12 pitch · ${Math.round(info.area)} sf`
                          : "Not measurable — check the outline"}
                      </span>
                    </button>
                  );
                })}
                {!drawing.planes.length && (
                  <p className="text-xs text-muted-foreground">No facets yet — draw one.</p>
                )}
              </div>
              {selectedPlane && (
                <div className="flex flex-col gap-2">
                  <label className="text-xs font-medium">
                    Facet name
                    <Input
                      className="mt-1"
                      value={selectedPlane.name}
                      onChange={(event) =>
                        transient({
                          ...drawing,
                          planes: drawing.planes.map((plane) =>
                            plane.id === selectedPlane.id
                              ? { ...plane, name: event.target.value }
                              : plane,
                          ),
                        })
                      }
                      onBlur={endTransient}
                    />
                  </label>
                  <div className="flex items-end gap-2">
                    <label className="text-xs font-medium">
                      Set pitch (rise / 12)
                      <Input
                        className="mt-1 w-20"
                        type="number"
                        min="0"
                        max="24"
                        step="0.5"
                        value={facetPitch}
                        onChange={(event) => setFacetPitch(event.target.value)}
                      />
                    </label>
                    <label className="text-xs font-medium">
                      Rising toward
                      <select
                        className="mt-1 block h-9 rounded-md border border-input bg-background px-2 text-sm"
                        value={facetDirection}
                        onChange={(event) =>
                          setFacetDirection(event.target.value as PitchDirection)
                        }
                        aria-label="Pitch rises toward"
                      >
                        <option value="north">North</option>
                        <option value="south">South</option>
                        <option value="east">East</option>
                        <option value="west">West</option>
                      </select>
                    </label>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        const pitch = Number(facetPitch);
                        if (!Number.isFinite(pitch) || pitch < 0 || pitch > 24) {
                          setError("Pitch must be between 0 and 24.");
                          return;
                        }
                        commit({
                          ...drawing,
                          planes: drawing.planes.map((plane) =>
                            plane.id === selectedPlane.id
                              ? applyPitchToPlane(plane, pitch, facetDirection)
                              : plane,
                          ),
                        });
                      }}
                    >
                      Apply
                    </Button>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    title="Delete facet (⌫)"
                    onClick={deleteSelectedFacet}
                  >
                    <Trash2 /> Delete facet
                  </Button>
                </div>
              )}
              <Button
                size="sm"
                className="mt-3"
                onClick={() => {
                  setDraftPoints([]);
                  setMode("draw");
                }}
              >
                <Plus /> Add facet (Draw)
              </Button>
            </section>
          )}

          {mode === "draw" && (
            <section>
              <h3 className="mb-2 text-sm font-semibold text-primary">Draw — point to point</h3>
              <p className="text-xs text-muted-foreground">
                Click one point, then the next: straight lines with exact 90° turns and the length
                live on every segment. Two points make a single line; more corners draw one roof
                facet. {draftPoints.length} corner
                {draftPoints.length === 1 ? "" : "s"} placed
                {draftPoints.length >= 3 ? " — click the first (yellow) corner to close it." : "."}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {drawRightAngleSnap
                  ? "Right-angle snap is ON — new lines turn at exactly 90°. Hold Alt for one free angle, or turn it off in Drawing Options."
                  : "Right-angle snap is OFF — clicks land at free angles. Turn it on in Drawing Options to draw at exact 90° turns."}
              </p>
              {/* Two points is a line, not a facet: the type picker
                appears immediately — draw → pick type → done. Picking
                a type saves the line and selects it in Edges mode.
                Clicking a third corner instead keeps drawing a facet
                and the picker goes away. */}
              {draftPoints.length === 2 && (
                <div className="mt-3 rounded-md border border-primary/40 bg-primary/5 p-2">
                  <p className="text-sm font-semibold">Label this line</p>
                  <p className="text-[11px] text-muted-foreground">
                    Pick its type to save it — or click a third corner to keep drawing a facet.
                  </p>
                  <div className="mt-2 flex flex-col gap-1">
                    {SKETCH_LINE_TYPE_ORDER.map((type) => {
                      const style = SKETCH_EDGE_STYLES[type];
                      const isRidge = type === "ridge";
                      return (
                        <button
                          key={type}
                          type="button"
                          onClick={() => finishLine(type)}
                          className={`flex items-center gap-2 rounded-md border px-2 py-1.5 text-left text-sm ${
                            isRidge
                              ? "border-primary bg-primary/10 font-semibold"
                              : "border-border bg-background hover:bg-muted"
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className="inline-block h-3 w-3 rounded-sm"
                            style={{ backgroundColor: style.color }}
                          />
                          {style.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="mt-2 flex items-end gap-2">
                <label className="text-xs font-medium">
                  Pitch (rise / 12)
                  <Input
                    className="mt-1 w-20"
                    type="number"
                    min="0"
                    max="24"
                    step="0.5"
                    value={draftPitch}
                    onChange={(event) => setDraftPitch(event.target.value)}
                  />
                </label>
                <label className="text-xs font-medium">
                  Rising toward
                  <select
                    className="mt-1 block h-9 rounded-md border border-input bg-background px-2 text-sm"
                    value={draftDirection}
                    onChange={(event) => setDraftDirection(event.target.value as PitchDirection)}
                    aria-label="New facet pitch rises toward"
                  >
                    <option value="north">North</option>
                    <option value="south">South</option>
                    <option value="east">East</option>
                    <option value="west">West</option>
                  </select>
                </label>
              </div>
              <div className="mt-3 flex gap-2">
                <Button size="sm" disabled={draftPoints.length < 3} onClick={finishDraft}>
                  Finish facet
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!draftPoints.length}
                  onClick={() => setDraftPoints([])}
                >
                  Clear draft
                </Button>
              </div>
              <p className="mt-2 text-[11px] text-muted-foreground">
                Two clicks draw one line — label it right away. Three or more corners draw a facet:
                new facets start flat at the roof's lowest elevation with every edge Unlabeled — set
                the pitch here before finishing, then classify edges in Edges mode. In Draw mode you
                can also click a white midpoint handle on the selected facet to insert a corner on
                that edge.
              </p>
            </section>
          )}

          {mode === "pins" && (
            <section>
              <h3 className="mb-2 text-sm font-semibold text-primary">Pins</h3>
              <p className="text-xs text-muted-foreground">
                Pins mark penetrations and are saved with the drawing. Click the roof to drop one;
                drag to move it.
              </p>
              {selectedPin ? (
                <div className="mt-2 flex flex-col gap-2">
                  <label className="text-xs font-medium">
                    Pin type
                    <select
                      className="mt-1 block h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                      value={selectedPin.kind}
                      onChange={(event) =>
                        commit({
                          ...drawing,
                          penetrations: drawing.penetrations.map((pin) =>
                            pin.id === selectedPin.id
                              ? { ...pin, kind: event.target.value as Penetration["kind"] }
                              : pin,
                          ),
                        })
                      }
                      aria-label="Pin type"
                    >
                      {Object.entries(PENETRATION_LABELS).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="flex gap-2">
                    <label className="text-xs font-medium">
                      Width (ft)
                      <Input
                        className="mt-1 w-20"
                        type="number"
                        min="0.1"
                        step="0.5"
                        value={selectedPin.width}
                        onChange={(event) =>
                          transient({
                            ...drawing,
                            penetrations: drawing.penetrations.map((pin) =>
                              pin.id === selectedPin.id
                                ? {
                                    ...pin,
                                    width: Math.max(0.1, Number(event.target.value) || 0.1),
                                  }
                                : pin,
                            ),
                          })
                        }
                        onBlur={endTransient}
                      />
                    </label>
                    <label className="text-xs font-medium">
                      Length (ft)
                      <Input
                        className="mt-1 w-20"
                        type="number"
                        min="0.1"
                        step="0.5"
                        value={selectedPin.length}
                        onChange={(event) =>
                          transient({
                            ...drawing,
                            penetrations: drawing.penetrations.map((pin) =>
                              pin.id === selectedPin.id
                                ? {
                                    ...pin,
                                    length: Math.max(0.1, Number(event.target.value) || 0.1),
                                  }
                                : pin,
                            ),
                          })
                        }
                        onBlur={endTransient}
                      />
                    </label>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    title="Delete pin (⌫)"
                    onClick={deleteSelectedPin}
                  >
                    <Trash2 /> Delete pin
                  </Button>
                </div>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">No pin selected.</p>
              )}
              {!!drawing.penetrations.length && (
                <p className="mt-2 text-[11px] text-muted-foreground">
                  {drawing.penetrations.length} pin{drawing.penetrations.length === 1 ? "" : "s"} on
                  this drawing.
                </p>
              )}
            </section>
          )}

          {mode === "sample" && samples && (
            <section>
              <h3 className="mb-2 text-sm font-semibold text-primary">Draw Sample</h3>
              <p className="text-xs text-muted-foreground">
                Samples are your own sketches saved with this measurement. They never change the
                measured drawing — draw freely.
              </p>
              {sampleStudio && (
                <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs font-medium">
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={sketchReferenceOn}
                    onChange={(event) => setSketchReferenceOn(event.target.checked)}
                  />
                  Show system sketch as reference
                </label>
              )}
              <div className="mt-3 flex flex-wrap gap-1">
                <Button
                  size="sm"
                  variant={sampleTool === "freehand" ? "default" : "outline"}
                  onClick={() => {
                    setSampleTool("freehand");
                    cancelChain();
                  }}
                  aria-pressed={sampleTool === "freehand"}
                >
                  Freehand
                </Button>
                <Button
                  size="sm"
                  variant={sampleTool === "segment" ? "default" : "outline"}
                  onClick={() => {
                    setSampleTool("segment");
                    cancelChain();
                  }}
                  aria-pressed={sampleTool === "segment"}
                >
                  Straight line
                </Button>
                <Button
                  size="sm"
                  variant={sampleTool === "points" ? "default" : "outline"}
                  onClick={() => setSampleTool("points")}
                  aria-pressed={sampleTool === "points"}
                >
                  Point to point
                </Button>
              </div>
              {sampleTool === "points" && (
                <>
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium">Right-angle snap</p>
                      <p className="text-[11px] text-muted-foreground">
                        Click corner to corner — each new line turns at a right angle off the last
                        one. Hold Alt for one free point.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={rightAngleSnap}
                      aria-label="Right-angle snap"
                      onClick={() => setRightAngleSnap((on) => !on)}
                      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${rightAngleSnap ? "bg-primary" : "bg-muted-foreground/40"}`}
                    >
                      <span
                        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${rightAngleSnap ? "left-[22px]" : "left-0.5"}`}
                      />
                    </button>
                  </div>
                  {chainPoints.length > 0 && (
                    <div className="mt-2 rounded-md border border-primary/40 bg-primary/5 p-2">
                      <p className="text-xs text-muted-foreground">
                        {chainPoints.length} point{chainPoints.length === 1 ? "" : "s"} placed —
                        keep clicking to add segments, or finish the line.
                      </p>
                      <div className="mt-2 flex gap-1">
                        <Button
                          size="sm"
                          disabled={chainPoints.length < 2}
                          onClick={() => finishChain()}
                        >
                          <Check /> Finish line
                        </Button>
                        <Button size="sm" variant="outline" onClick={cancelChain}>
                          <X /> Cancel
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              )}
              <p className="mt-3 text-xs font-medium">Line type for the next stroke</p>
              <div className="mt-1 flex flex-col gap-1">
                {SAMPLE_EDGE_PICKER_ORDER.map((type) => {
                  const style = SAMPLE_EDGE_STYLES[type];
                  return (
                    <button
                      key={type}
                      type="button"
                      onClick={() => setSampleType(type)}
                      aria-pressed={sampleType === type}
                      className={`flex items-center gap-2 rounded-md border px-2 py-1.5 text-left text-sm ${
                        sampleType === type
                          ? "border-primary bg-primary/10 font-semibold"
                          : "border-border hover:bg-muted"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className="inline-block h-3 w-3 rounded-sm"
                        style={{ backgroundColor: style.color }}
                      />
                      {style.label}
                    </button>
                  );
                })}
              </div>
              <div className="mt-3 rounded-md border border-border p-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full"
                  disabled={!geoRef || traceBusy}
                  onClick={() => void runAutoTrace()}
                >
                  <ScanLine /> {traceBusy ? "Tracing…" : "Auto trace"}
                </Button>
                <p className="mt-1.5 text-[11px] text-muted-foreground">
                  Auto trace — check and adjust the lines. It finds THIS job's house in the aerial
                  and proposes only that house: its outline corner to corner (as eaves) and the
                  seams inside it. Nothing is drawn on neighbouring houses. Every traced line lands
                  as a normal stroke you can re-type, undo or delete.
                  {!geoRef
                    ? " Auto trace needs a satellite reference — this drawing has none."
                    : ""}
                </p>
              </div>
              <div className="mt-3 flex gap-1">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!sampleStrokes.length}
                  onClick={() => setSampleStrokes((strokes) => strokes.slice(0, -1))}
                >
                  <Undo2 /> Undo stroke
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!sampleStrokes.length}
                  onClick={() => {
                    if (window.confirm("Clear all unsaved sample strokes?")) setSampleStrokes([]);
                  }}
                >
                  <Eraser /> Clear all
                </Button>
              </div>
              <div className="mt-2 flex gap-1">
                <Button
                  size="sm"
                  variant={sampleGrouped ? "default" : "outline"}
                  disabled={!sampleStrokes.length}
                  aria-pressed={sampleGrouped}
                  onClick={() => {
                    cancelChain();
                    setSampleGrouped((on) => !on);
                  }}
                >
                  {sampleGrouped ? (
                    <>
                      <Ungroup /> Ungroup
                    </>
                  ) : (
                    <>
                      <Group /> Group all lines
                    </>
                  )}
                </Button>
              </div>
              {sampleGrouped && (
                <p className="mt-1.5 text-[11px] text-muted-foreground">
                  Grouped — drag on the roof to slide all your lines together. Ungroup to draw
                  again.
                </p>
              )}
              <p className="mt-2 text-xs text-muted-foreground">
                {sampleStrokes.length} stroke{sampleStrokes.length === 1 ? "" : "s"}
                {sampleStrokes.length
                  ? ` · ${Math.round(sampleTotalLengthFt(sampleStrokes))} ft total`
                  : ""}
              </p>
              <label className="mt-2 block text-xs font-medium">
                Sample name
                <Input
                  className="mt-1"
                  value={sampleName}
                  onChange={(event) => setSampleName(event.target.value)}
                  maxLength={120}
                />
              </label>
              <Button
                size="sm"
                className="mt-2 w-full"
                disabled={!sampleStrokes.length || sampleBusy}
                onClick={() => void saveSample()}
              >
                <Save /> {sampleBusy ? "Saving…" : "Save sample"}
              </Button>

              <h4 className="mb-1 mt-4 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Saved samples
              </h4>
              {samples.items.length ? (
                <div className="flex flex-col gap-2">
                  {samples.items.map((sample) => (
                    <div key={sample.id} className="rounded-md border border-border p-2">
                      <p className="text-sm font-medium">{sample.name}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {sample.strokes.length} stroke{sample.strokes.length === 1 ? "" : "s"} ·{" "}
                        {Math.round(sampleTotalLengthFt(sample.strokes))} ft ·{" "}
                        {new Date(sample.createdAt).toLocaleDateString("en-US", {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        })}
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-xs"
                          onClick={() =>
                            setViewingSampleId((current) =>
                              current === sample.id ? null : sample.id,
                            )
                          }
                          aria-pressed={viewingSampleId === sample.id}
                        >
                          {viewingSampleId === sample.id ? <EyeOff /> : <Eye />}
                          {viewingSampleId === sample.id ? "Hide" : "View"}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-xs"
                          disabled={sampleDownloading !== null}
                          onClick={() => void downloadSample(sample, "aerial")}
                        >
                          <ImageDown /> PNG
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-xs"
                          disabled={sampleDownloading !== null}
                          onClick={() => void downloadSample(sample, "lines")}
                        >
                          <ImageDown /> Lines
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-xs"
                          disabled={sampleDownloading !== null}
                          onClick={() => void downloadSample(sample, "pdf")}
                        >
                          <FileDown /> PDF
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-xs"
                          aria-label={`Delete sample ${sample.name}`}
                          onClick={() => void deleteSample(sample)}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">
                  No samples saved for this measurement yet.
                </p>
              )}
            </section>
          )}

          <p className="mt-auto text-[11px] text-muted-foreground">
            Save saves a new drawing revision through the workspace and marks it unreviewed, like
            any other measurement edit. Back asks first when you have unsaved changes.
          </p>
        </aside>
      </div>

      {/* ---------- hint / error bar ---------- */}
      <div className="border-t border-border px-3 py-1.5 text-xs" role="status">
        {error ? (
          <span className="font-medium text-destructive">{error}</span>
        ) : (
          <span className="text-muted-foreground">
            {view === "3d"
              ? "3D view — drag to orbit, scroll to zoom, right-drag to pan."
              : hints[mode]}
            {changed ? " · Unsaved edits in this editor" : ""}
          </span>
        )}
      </div>

      <Dialog open={leaveConfirmOpen} onOpenChange={setLeaveConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Leave without saving?</DialogTitle>
            <DialogDescription>
              You have unsaved changes. Save them before you leave, or discard them.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={() => setLeaveConfirmOpen(false)}>
              Stay
            </Button>
            <Button variant="outline" onClick={leaveWithDiscard}>
              Discard
            </Button>
            <Button onClick={() => void leaveWithSave()}>Save</Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={helpOpen} onOpenChange={setHelpOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit Sketch help</DialogTitle>
            <DialogDescription>
              Correct a measured roof drawing by hand, over the property's satellite photo.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-sm">
            <p>
              <strong>Draw</strong> — click two points for a single line, then pick its type (Ridge,
              Hip, Valley, Eave, Rake, Step, Wall or Pitch Change) to save it; or click corners to
              outline a new facet and click the first corner again to close it. New points snap to
              existing corners and edges — the yellow ring shows where the click will land. Click a
              white midpoint handle on the selected facet to insert a corner on that edge. Step
              marks where the roof meets a wall at an angle, Wall where it meets a wall
              horizontally, so the strip between the wall line and the eave is the overhang.
            </p>
            <p>
              <strong>Edges</strong> — click an edge or a line to select it, then colour-code it
              (eave, rake, ridge, hip, valley, step, wall, pitch change) or delete it. Lengths
              update live as you drag corners, and dragged corners and line ends snap to existing
              points and edges. Drag a line's green ends to move one end, or drag the line itself to
              move the whole line. Hover a handle to see it light up; the handle grows while you
              drag it.
            </p>
            <p>
              <strong>Facets</strong> — select a facet to see its pitch and area, re-slope it, or
              delete it.
            </p>
            <p>
              <strong>Pins</strong> — drop markers for pipes, vents, skylights and chimneys; they
              save with the drawing.
            </p>
            <p>
              <strong>Draw sample</strong> — sketch your own sample over the aerial: pick a line
              type (ridge, hip, valley, eave, rake or step), then draw freehand or straight lines
              with your finger or mouse; each stroke is kept when you lift, and two fingers pinch to
              zoom. Save the sample with a name — samples are stored with the measurement and never
              change the measured drawing. Saved samples can be viewed over the aerial and
              downloaded as a PNG over the aerial, a lines-only PNG, or a one-page PDF. Auto trace
              finds this job's house in the aerial and proposes only that house — its outline corner
              to corner and the seams inside it, never lines on neighbouring houses; check and
              adjust its lines; they land as ordinary strokes you can re-type, undo or delete.
            </p>
            <p>
              <strong>Point to point, rulers and grouping</strong> — the Point to point tool draws
              straight lines click by click: click one corner, then the next, and each segment is
              perfectly straight. With Right-angle snap on, every new segment turns at exactly 90°
              off the previous one (hold Alt for one free point); double-click, press Enter, or use
              Finish line to end the line, and Esc cancels it. Every segment shows its length while
              you draw, and the rulers along the top and left edges of the canvas read true ground
              feet at the current zoom. Group all lines (in Drawing Options, or in the Draw sample
              panel for a sample) frames the whole drawing so one drag slides every line together —
              the fix when a measured drawing sits off the house; Ungroup returns to per-line
              editing, and the slide saves like any other edit, as one Undo step.
            </p>
            <p>
              <strong>3D</strong> — orbit a three-dimensional model built from this drawing's facets
              and elevations.
            </p>
            <p>
              Drag green corners to reshape. Drag a line by its body to move it, or by a green end
              to move just that end. Drag the map to pan and scroll to zoom — including with a Magic
              Mouse. On a phone, drag with your finger: the corner and line handles have large touch
              targets and the canvas will not scroll while you drag. Right-angle snap (on by
              default) turns new point-to-point lines at exactly 90°; a separate Angle snap while
              dragging switch (off by default) snaps dragged segments to the 45° family. Points also
              snap to existing corners and edges, shown by the yellow ring. Save saves a new
              revision and marks the drawing unreviewed.
            </p>
            <p>
              <strong>Keyboard</strong> — Delete (⌫) removes the selected edge, line, facet or pin.
              Undo with ⌘Z (Ctrl+Z) and redo with ⌘⇧Z (Ctrl+Shift+Z or Ctrl+Y) — the same history as
              the toolbar buttons. Enter finishes a point-to-point line; Esc cancels it, leaves
              group mode, or clears the selection. Shortcuts pause while you are typing in a field.
            </p>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
