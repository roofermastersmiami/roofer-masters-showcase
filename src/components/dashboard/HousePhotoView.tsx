import { useCallback, useEffect, useRef, useState } from "react";
import { Expand, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  MAX_PHOTO_SCALE,
  MIN_PHOTO_SCALE,
  clampPhotoOffset,
  pinchPhotoOffset,
  pinchPhotoScale,
  pointDistance,
  stepPhotoScale,
} from "@/lib/photo-zoom";

/**
 * The report workspace's three views, in the order Fredy asked for:
 * the actual house photo first, then the 3D house, then the 2D plan.
 */
export type WorkspaceView = "photo" | "3d" | "plan";

export const WORKSPACE_VIEWS: { id: WorkspaceView; label: string }[] = [
  { id: "photo", label: "House photo" },
  { id: "3d", label: "3D House" },
  { id: "plan", label: "2D Plan" },
];

/**
 * Fallback source label for a cover photo whose exact source isn't
 * recorded (the cached aerial-cover.jpg stores no source metadata).
 * Mirrors REPORT_AERIAL_SOURCE in src/lib/report-aerial.server.ts —
 * that module is server-only and cannot be imported into the
 * browser bundle, so the string is kept in step here. A photo
 * fetched fresh through the server function carries its own exact
 * per-source attribution (county GIS / USDA NAIP) and that is what
 * the view shows instead.
 */
export const NAIP_AERIAL_SOURCE_LABEL = "USDA National Agriculture Imagery Program (NAIP)";

export type HousePhotoState =
  | { status: "loading" }
  | { status: "ready"; url: string; source: string }
  | { status: "unavailable" };

/**
 * Which view a freshly opened workspace shows: the house photo,
 * unless no aerial photo exists for the property — then the 3D
 * house, so the first thing seen is never an empty photo pane.
 */
export function defaultWorkspaceView(photoStatus: HousePhotoState["status"]): WorkspaceView {
  return photoStatus === "unavailable" ? "3d" : "photo";
}

export function WorkspaceViewTabs({
  view,
  onChange,
}: {
  view: WorkspaceView;
  onChange: (view: WorkspaceView) => void;
}) {
  return (
    <>
      {WORKSPACE_VIEWS.map((item) => (
        <Button
          key={item.id}
          size="sm"
          variant={view === item.id ? "secondary" : "ghost"}
          aria-pressed={view === item.id}
          onClick={() => onChange(item.id)}
        >
          {item.label}
        </Button>
      ))}
    </>
  );
}

type PhotoPoint = { x: number; y: number };

type PhotoPinch = {
  startDistance: number;
  startScale: number;
  startOffset: PhotoPoint;
  startMidpoint: PhotoPoint;
};

/**
 * View-only display of the property's actual aerial photo — the
 * same photo the automatic flow prints on the report PDF cover.
 * The workspace toolbar's zoom in/out and fit buttons drive the
 * scale through the same zoomKey/fitKey signals the 3D/2D scene
 * uses; a two-finger pinch zooms the same scale state, anchored at
 * the pinch midpoint; dragging pans while zoomed in. A second set
 * of zoom controls is pinned to the photo pane itself, so zooming
 * back out is always reachable — the toolbar buttons scroll away
 * with the page. No editing affordances.
 */
export function HousePhotoView({
  photo,
  zoomDirection,
  zoomKey,
  fitKey,
}: {
  photo: HousePhotoState;
  zoomDirection: "in" | "out";
  zoomKey: number;
  fitKey: number;
}) {
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState<PhotoPoint>({ x: 0, y: 0 });
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const offsetRef = useRef(offset);
  offsetRef.current = offset;
  const containerRef = useRef<HTMLDivElement>(null);
  const pointersRef = useRef(new Map<number, PhotoPoint>());
  const panRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    baseX: number;
    baseY: number;
  } | null>(null);
  const pinchRef = useRef<PhotoPinch | null>(null);
  const lastZoomKey = useRef(zoomKey);
  const lastFitKey = useRef(fitKey);

  /** One button step, shared by the toolbar signal and the pinned
   * on-photo controls so both drivers land on identical values. */
  const applyStepZoom = useCallback((direction: "in" | "out") => {
    const next = stepPhotoScale(scaleRef.current, direction);
    setScale(next);
    if (next === MIN_PHOTO_SCALE) setOffset({ x: 0, y: 0 });
  }, []);

  const applyFit = useCallback(() => {
    setScale(MIN_PHOTO_SCALE);
    setOffset({ x: 0, y: 0 });
  }, []);

  useEffect(() => {
    if (lastZoomKey.current === zoomKey) return;
    lastZoomKey.current = zoomKey;
    applyStepZoom(zoomDirection);
  }, [zoomKey, zoomDirection, applyStepZoom]);

  useEffect(() => {
    if (lastFitKey.current === fitKey) return;
    lastFitKey.current = fitKey;
    applyFit();
  }, [fitKey, applyFit]);

  // A new photo starts fitted to the frame, with no gesture in flight.
  const photoUrlKey = photo.status === "ready" ? photo.url : photo.status;
  useEffect(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
    pointersRef.current.clear();
    panRef.current = null;
    pinchRef.current = null;
  }, [photoUrlKey]);

  // iOS Safari reports pinch as a proprietary gesture event as well
  // as pointer events; stopping it keeps the page itself from
  // zooming mid-pinch (the PdfStudio pattern). The container only
  // exists in the ready branch, so the listener follows photo state.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || photo.status !== "ready") return;
    const onGestureStart = (event: Event) => event.preventDefault();
    container.addEventListener("gesturestart", onGestureStart);
    return () => container.removeEventListener("gesturestart", onGestureStart);
  }, [photo.status]);

  /** A client point in the photo container's own pixel frame. */
  function containerPoint(clientX: number, clientY: number): PhotoPoint {
    const rect = containerRef.current?.getBoundingClientRect();
    return { x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) };
  }

  /** The transform origin — the photo's centre — in the same frame. */
  function containerOrigin(): PhotoPoint {
    const rect = containerRef.current?.getBoundingClientRect();
    return { x: (rect?.width ?? 0) / 2, y: (rect?.height ?? 0) / 2 };
  }

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Capture only smooths fast gestures; the handlers still work
      // without it (and some test DOMs do not implement it).
    }
    const pointers = [...pointersRef.current.values()];
    if (pointers.length === 2) {
      // The second finger turns the gesture into a pinch: any
      // one-finger pan in flight gives way, and the pinch anchors
      // on the scale/offset as they stand now.
      panRef.current = null;
      const [a, b] = pointers as [PhotoPoint, PhotoPoint];
      pinchRef.current = {
        startDistance: pointDistance(a, b),
        startScale: scaleRef.current,
        startOffset: offsetRef.current,
        startMidpoint: containerPoint((a.x + b.x) / 2, (a.y + b.y) / 2),
      };
      return;
    }
    if (pointers.length === 1 && scaleRef.current > 1) {
      panRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        baseX: offsetRef.current.x,
        baseY: offsetRef.current.y,
      };
    }
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const pointers = pointersRef.current;
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const pinch = pinchRef.current;
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()] as [PhotoPoint, PhotoPoint];
      const nextScale = pinchPhotoScale(pinch.startScale, pinch.startDistance, pointDistance(a, b));
      setScale(nextScale);
      setOffset(
        pinchPhotoOffset({
          startOffset: pinch.startOffset,
          startScale: pinch.startScale,
          nextScale,
          startMidpoint: pinch.startMidpoint,
          midpoint: containerPoint((a.x + b.x) / 2, (a.y + b.y) / 2),
          origin: containerOrigin(),
        }),
      );
      return;
    }
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    setOffset(
      clampPhotoOffset(
        { x: pan.baseX + event.clientX - pan.startX, y: pan.baseY + event.clientY - pan.startY },
        scaleRef.current,
      ),
    );
  }

  function handlePointerEnd(event: React.PointerEvent<HTMLDivElement>) {
    const pointers = pointersRef.current;
    pointers.delete(event.pointerId);
    if (panRef.current?.pointerId === event.pointerId) panRef.current = null;
    if (pinchRef.current && pointers.size < 2) {
      pinchRef.current = null;
      // One finger remains: hand it the pan, anchored where it
      // rests now, so the photo does not jump when the pinch ends.
      const remaining = [...pointers.entries()][0];
      if (remaining && scaleRef.current > 1) {
        panRef.current = {
          pointerId: remaining[0],
          startX: remaining[1].x,
          startY: remaining[1].y,
          baseX: offsetRef.current.x,
          baseY: offsetRef.current.y,
        };
      }
    }
    if (pointers.size === 0) {
      pinchRef.current = null;
      panRef.current = null;
    }
  }

  if (photo.status === "loading") {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <p className="text-sm text-muted-foreground" role="status">
          Loading the aerial photo of this property…
        </p>
      </div>
    );
  }
  if (photo.status === "unavailable") {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <p className="max-w-md text-center text-sm text-muted-foreground">
          No aerial photo available for this property. The 3D House and 2D Plan views still show the
          measured roof.
        </p>
      </div>
    );
  }
  return (
    <figure className="flex h-full flex-col">
      <div
        ref={containerRef}
        className="relative min-h-0 flex-1 overflow-hidden"
        style={{ touchAction: "none" }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
      >
        <img
          src={photo.url}
          alt="Aerial photo of this property"
          draggable={false}
          className="h-full w-full select-none object-contain"
          style={{
            transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
            cursor: scale > 1 ? "grab" : undefined,
          }}
        />
        {/* Pinned zoom controls: always on the photo, at any scale
            or scroll position — unlike the workspace toolbar, which
            scrolls off-screen while zoomed in. They drive the same
            scale state as the toolbar buttons and the pinch. */}
        <div
          className="absolute bottom-3 right-3 z-20 flex gap-2"
          onPointerDown={(event) => event.stopPropagation()}
        >
          <Button
            type="button"
            size="icon"
            variant="secondary"
            className="h-11 w-11 rounded-full shadow-md"
            aria-label="Zoom out on photo"
            title="Zoom out"
            disabled={scale <= MIN_PHOTO_SCALE}
            onClick={() => applyStepZoom("out")}
          >
            <ZoomOut />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="secondary"
            className="h-11 w-11 rounded-full shadow-md"
            aria-label="Zoom in on photo"
            title="Zoom in"
            disabled={scale >= MAX_PHOTO_SCALE}
            onClick={() => applyStepZoom("in")}
          >
            <ZoomIn />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="secondary"
            className="h-11 w-11 rounded-full shadow-md"
            aria-label="Fit photo"
            title="Fit photo"
            onClick={applyFit}
          >
            <Expand />
          </Button>
        </div>
      </div>
      <figcaption className="shrink-0 px-3 py-2 text-xs text-muted-foreground">
        Actual aerial photo of this property — the same photo printed on the report cover. Source:{" "}
        {photo.source}
      </figcaption>
    </figure>
  );
}
