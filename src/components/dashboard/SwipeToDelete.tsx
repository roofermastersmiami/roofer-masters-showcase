import { useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Swipe a row left on a touch screen to reveal its delete action; swipe right
 * or tap the row to hide it again. Only a clearly sideways swipe counts, so
 * vertical page scrolling and scrolling a wide table sideways keep working,
 * and nothing is deleted by the swipe itself — the action still asks first.
 */
export function SwipeToDelete({
  action,
  children,
  className,
}: {
  /** The delete button shown behind the row once it is swiped open. */
  action: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  return (
    <div
      className={cn("relative min-w-0 overflow-hidden bg-destructive/10", className)}
      data-swipe-open={open ? "true" : "false"}
      onTouchStart={(event) => {
        const touch = event.touches[0];
        start.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
      }}
      onTouchEnd={(event) => {
        const from = start.current;
        start.current = null;
        const touch = event.changedTouches[0];
        if (!from || !touch) return;
        const dx = touch.clientX - from.x;
        const dy = touch.clientY - from.y;
        if (Math.abs(dx) < 55 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        setOpen(dx < 0);
      }}
      onTouchCancel={() => {
        start.current = null;
      }}
    >
      <div
        className="absolute inset-y-0 right-0 flex w-24 items-center justify-center"
        aria-hidden={!open}
        {...(open ? {} : { inert: true })}
      >
        {action}
      </div>
      <div
        className="relative h-full transition-transform duration-200 ease-out"
        style={{ transform: open ? "translateX(-6rem)" : "translateX(0)" }}
        onClickCapture={(event) => {
          if (!open) return;
          // A tap on an opened row only closes it; it must not open the record.
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }}
      >
        {children}
      </div>
    </div>
  );
}
