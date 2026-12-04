import {
  createContext,
  createElement,
  useContext,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { GripVertical } from "lucide-react";
import { cn } from "@/lib/utils";

const HandleContext = createContext<ReactNode>(null);

/**
 * A set of items that can be reordered by dragging their grip handle with a
 * mouse, a finger (iPhone/iPad) or the keyboard. Only the handle starts a
 * drag, so the rest of each item still scrolls and taps normally.
 */
export function ReorderGroup({
  id,
  onMove,
  children,
}: {
  id: string;
  onMove: (from: string, to: string) => void;
  children: ReactNode;
}) {
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 120, tolerance: 8 } }),
    useSensor(KeyboardSensor),
  );
  return (
    <DndContext
      id={id}
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={({ active, over }) => {
        if (over && active.id !== over.id) onMove(String(active.id), String(over.id));
      }}
    >
      {children}
    </DndContext>
  );
}

export function ReorderItem({
  id,
  label,
  as = "div",
  className,
  style,
  children,
  ...rest
}: {
  id: string;
  label: string;
  as?: "div" | "section" | "article";
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
  role?: string;
  "aria-label"?: string;
  "aria-roledescription"?: string;
}) {
  const drag = useDraggable({ id });
  const drop = useDroppable({ id });
  const handle = (
    <button
      type="button"
      ref={drag.setActivatorNodeRef}
      {...drag.listeners}
      {...drag.attributes}
      aria-label={`Drag to reorder ${label}`}
      title="Drag to reorder"
      className="inline-flex size-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring active:cursor-grabbing"
    >
      <GripVertical className="size-4" aria-hidden="true" />
    </button>
  );
  return createElement(
    as,
    {
      ...rest,
      ref: (node: HTMLElement | null) => {
        drag.setNodeRef(node);
        drop.setNodeRef(node);
      },
      style: {
        ...style,
        ...(drag.transform
          ? {
              transform: `translate3d(${drag.transform.x}px, ${drag.transform.y}px, 0)`,
              position: "relative",
              zIndex: 20,
            }
          : {}),
      },
      className: cn(
        className,
        drag.isDragging && "bg-card opacity-80 shadow-lg",
        drop.isOver && !drag.isDragging && "outline outline-2 outline-offset-4 outline-primary",
      ),
    },
    <HandleContext.Provider value={handle}>{children}</HandleContext.Provider>,
  );
}

/** Renders the grip handle of the nearest ReorderItem. */
export function ReorderHandle() {
  return <>{useContext(HandleContext)}</>;
}
