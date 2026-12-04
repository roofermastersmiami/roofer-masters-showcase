import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Expand, MapPin, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  MAX_PHOTO_SCALE,
  MIN_PHOTO_SCALE,
  clampPhotoOffset,
  initialPhotoFraming,
  photoFractionForLatLon,
  photoPointScreenPosition,
  pinchPhotoOffset,
  pinchPhotoScale,
  pointDistance,
  stepPhotoScale,
  type PhotoFractionRect,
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

/**
 * Geographic registration of the displayed photo, present when the
 * workspace knows the window the photo was fetched for: the
 * window's centre and half extent, the point the red pin marks
 * (the order's confirmed measurement pin, else the measured
 * footprint's centroid), and the house's own rectangle inside the
 * window. The view uses it to open framed on the house and to draw
 * the pin over it; without it the photo is the plain fitted image
 * it always was (a stored aerial whose window size was never
 * recorded carries no overlay).
 */
export type HousePhotoOverlay = {
  centerLatitude: number;
  centerLongitude: number;
  halfExtentMeters: number;
  pin: { latitude: number; longitude: number } | null;
  house: {
    centerLatitude: number;
    centerLongitude: number;
    widthMeters: number;
    heightMeters: number;
  } | null;
};

export type HousePhotoState =
  | { status: "loading" }
  | { status: "ready"; url: string; source: string; overlay?: HousePhotoOverlay }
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
 *
 * When the photo carries its geographic overlay, the view opens at
 * a home framing centred on the house with the house filling the
 * frame — the way Fredy leaves the locate map zoomed — instead of
 * the fitted whole window, and the red pin marks the confirmed
 * measurement point on the house. Fit returns to that home
 * framing (without an overlay, home is the fitted whole photo, as
 * before). The pin and the framing ride the same scale/offset
 * state as every gesture, so they track pan and zoom exactly.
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
  // Whether Fredy has taken the view over himself (any gesture or
  // zoom button): the home framing never reapplies over his input.
  const interactedRef = useRef(false);
  // The photo key the home framing was last applied for.
  const framedKeyRef = useRef<string | null>(null);

  const overlay = photo.status === "ready" ? photo.overlay : undefined;

  // The pane's measured size: the photo content is a centred
  // square (object-contain), so the framing and the pin placement
  // need the real pane size. Zero until measured (the container
  // only exists in the ready branch).
  const [paneSize, setPaneSize] = useState({ width: 0, height: 0 });
  const sizeRef = useRef(paneSize);
  sizeRef.current = paneSize;
  useEffect(() => {
    const element = containerRef.current;
    if (!element || photo.status !== "ready") return;
    const read = () => {
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0)
        setPaneSize({ width: rect.width, height: rect.height });
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [photo.status]);

  // The house's rectangle inside the photo window, in fractions.
  const houseFraction: PhotoFractionRect | null = useMemo(() => {
    if (!overlay?.house || !(overlay.halfExtentMeters > 0)) return null;
    const center = photoFractionForLatLon(
      { latitude: overlay.centerLatitude, longitude: overlay.centerLongitude },
      overlay.halfExtentMeters,
      { latitude: overlay.house.centerLatitude, longitude: overlay.house.centerLongitude },
    );
    return {
      centerX: center.x,
      centerY: center.y,
      width: overlay.house.widthMeters / (2 * overlay.halfExtentMeters),
      height: overlay.house.heightMeters / (2 * overlay.halfExtentMeters),
    };
  }, [overlay]);

  const homeFraming = useMemo(
    () =>
      initialPhotoFraming({
        containerWidth: paneSize.width,
        containerHeight: paneSize.height,
        house: houseFraction,
      }),
    [paneSize, houseFraction],
  );
  const homeRef = useRef(homeFraming);
  homeRef.current = homeFraming;

  /** One button step, shared by the toolbar signal and the pinned
   * on-photo controls so both drivers land on identical values. */
  const applyStepZoom = useCallback((direction: "in" | "out") => {
    interactedRef.current = true;
    const next = stepPhotoScale(scaleRef.current, direction);
    setScale(next);
    if (next === MIN_PHOTO_SCALE) setOffset({ x: 0, y: 0 });
  }, []);

  /** Fit = back to the home framing: the house filling the frame
   * when the photo carries its framing, the fitted whole photo
   * otherwise. */
  const applyFit = useCallback(() => {
    interactedRef.current = true;
    const home = homeRef.current;
    setScale(home.scale);
    setOffset(home.offset);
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

  // A new photo opens at its home framing, with no gesture in
  // flight. When the pane size isn't known yet the home framing is
  // the fitted fallback; the effect below applies the real home
  // framing once the pane is measured.
  const photoUrlKey = photo.status === "ready" ? photo.url : photo.status;
  useEffect(() => {
    interactedRef.current = false;
    pointersRef.current.clear();
    panRef.current = null;
    pinchRef.current = null;
    const home = homeRef.current;
    setScale(home.scale);
    setOffset(home.offset);
    framedKeyRef.current = sizeRef.current.width > 0 ? photoUrlKey : null;
  }, [photoUrlKey]);

  // The pane is usually measured after the photo lands (the
  // container only exists in the ready branch): apply the home
  // framing then, unless Fredy has already taken the view over.
  useEffect(() => {
    if (photo.status !== "ready" || paneSize.width <= 0) return;
    if (framedKeyRef.current === photoUrlKey || interactedRef.current) return;
    framedKeyRef.current = photoUrlKey;
    setScale(homeFraming.scale);
    setOffset(homeFraming.offset);
  }, [photo.status, photoUrlKey, paneSize, homeFraming]);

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
    interactedRef.current = true;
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
  // The red pin over the photo: the confirmed measurement point,
  // projected through the same transform the photo itself rides,
  // so it stays glued to its spot on the house through pan, pinch
  // and button zooms. Only placed when the pin falls inside (or
  // just at the edge of) the fetched window — a pin outside the
  // photo has no honest place on it.
  const pinFraction =
    photo.overlay?.pin && photo.overlay.halfExtentMeters > 0
      ? photoFractionForLatLon(
          {
            latitude: photo.overlay.centerLatitude,
            longitude: photo.overlay.centerLongitude,
          },
          photo.overlay.halfExtentMeters,
          photo.overlay.pin,
        )
      : null;
  const pinScreen =
    pinFraction &&
    paneSize.width > 0 &&
    pinFraction.x >= -0.1 &&
    pinFraction.x <= 1.1 &&
    pinFraction.y >= -0.1 &&
    pinFraction.y <= 1.1
      ? photoPointScreenPosition({
          containerWidth: paneSize.width,
          containerHeight: paneSize.height,
          scale,
          offset,
          fraction: pinFraction,
        })
      : null;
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
        {pinScreen && (
          <div
            data-testid="house-photo-pin"
            aria-hidden="true"
            className="pointer-events-none absolute z-10"
            style={{
              left: pinScreen.x,
              top: pinScreen.y,
              transform: "translate(-50%, -100%)",
            }}
          >
            <MapPin className="h-9 w-9 fill-red-600 text-white drop-shadow-lg" />
          </div>
        )}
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
