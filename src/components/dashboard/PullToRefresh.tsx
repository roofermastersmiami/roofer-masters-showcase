import { useEffect, useRef, useState, type ReactNode, type TouchEvent } from "react";
import { LoaderCircle, RefreshCw } from "lucide-react";

/** Resisted pull distance (px) at which releasing triggers a refresh. */
export const PULL_TO_REFRESH_THRESHOLD_PX = 70;
/** Raw finger travel is damped so the indicator trails the finger. */
const PULL_RESISTANCE = 0.5;
const MAX_PULL_PX = 120;
const INDICATOR_TRAVEL_PX = 56;

type PullPhase = "idle" | "pulling" | "refreshing";

interface Gesture {
  startX: number;
  startY: number;
  /** Touches that begin inside a dialog belong to the dialog, never to the page. */
  blocked: boolean;
  /** True once the gesture has proven vertical-dominant and downward. */
  engaged: boolean;
}

function targetInsideDialog(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest('[role="dialog"]') !== null;
}

/**
 * Pull-to-refresh for the CRM's window-scrolled views.
 *
 * The dashboard scrolls on the window, so a pull only engages when
 * the page is already at the very top (scrollY === 0), the gesture
 * is vertical-dominant, and it did not start inside a dialog. On
 * release past the threshold it runs the same routine as the header
 * Refresh button: refetch every query, then the one-shot app-update
 * check. While mounted it disables the browser's own overscroll
 * pull-to-refresh so the two never fight.
 */
export function PullToRefresh({
  onRefresh,
  children,
}: {
  onRefresh: () => Promise<void> | void;
  children: ReactNode;
}) {
  const [phase, setPhase] = useState<PullPhase>("idle");
  const [pullPx, setPullPx] = useState(0);
  const gestureRef = useRef<Gesture | null>(null);
  const refreshingRef = useRef(false);

  useEffect(() => {
    const root = document.documentElement;
    const previous = root.style.overscrollBehaviorY;
    root.style.overscrollBehaviorY = "none";
    return () => {
      root.style.overscrollBehaviorY = previous;
    };
  }, []);

  const reset = () => {
    gestureRef.current = null;
    setPullPx(0);
    setPhase("idle");
  };

  const onTouchStart = (event: TouchEvent) => {
    if (refreshingRef.current) return;
    const touch = event.touches[0];
    if (!touch || event.touches.length !== 1) {
      gestureRef.current = null;
      return;
    }
    gestureRef.current = {
      startX: touch.clientX,
      startY: touch.clientY,
      blocked: targetInsideDialog(event.target),
      engaged: false,
    };
  };

  const onTouchMove = (event: TouchEvent) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.blocked || refreshingRef.current) return;
    const touch = event.touches[0];
    if (!touch || event.touches.length !== 1) return;
    const dy = touch.clientY - gesture.startY;
    const dx = touch.clientX - gesture.startX;
    if (!gesture.engaged) {
      // Wait for the gesture to declare itself: downward, mostly
      // vertical, and only while the page sits at the very top.
      if (window.scrollY > 0 || dy <= 0 || Math.abs(dy) <= Math.abs(dx)) return;
      gesture.engaged = true;
    }
    if (window.scrollY > 0 || dy <= 0) {
      setPullPx(0);
      setPhase("pulling");
      return;
    }
    setPullPx(Math.min(dy * PULL_RESISTANCE, MAX_PULL_PX));
    setPhase("pulling");
  };

  const onTouchEnd = () => {
    const gesture = gestureRef.current;
    if (!gesture || refreshingRef.current) {
      if (!refreshingRef.current) reset();
      return;
    }
    if (gesture.engaged && pullPx >= PULL_TO_REFRESH_THRESHOLD_PX) {
      refreshingRef.current = true;
      setPhase("refreshing");
      setPullPx(INDICATOR_TRAVEL_PX);
      void (async () => {
        try {
          await onRefresh();
        } catch {
          // The refresh routine reports its own failures; the
          // gesture always settles back to idle.
        } finally {
          refreshingRef.current = false;
          reset();
        }
      })();
      return;
    }
    reset();
  };

  const label =
    phase === "refreshing"
      ? "Refreshing…"
      : pullPx >= PULL_TO_REFRESH_THRESHOLD_PX
        ? "Release to refresh"
        : "Pull to refresh";

  return (
    <div
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
      onTouchCancel={reset}
    >
      <div
        role="status"
        aria-live="polite"
        className="flex items-end justify-center overflow-hidden text-xs font-medium text-muted-foreground"
        style={{
          height: phase === "idle" ? 0 : pullPx,
          transition: phase === "pulling" ? "none" : "height 200ms ease",
        }}
      >
        {phase !== "idle" && (
          <span className="flex items-center gap-2 pb-2">
            {phase === "refreshing" ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <RefreshCw
                className="size-4"
                style={{
                  transform: `rotate(${Math.round((pullPx / PULL_TO_REFRESH_THRESHOLD_PX) * 180)}deg)`,
                }}
              />
            )}
            {label}
          </span>
        )}
      </div>
      {children}
    </div>
  );
}
