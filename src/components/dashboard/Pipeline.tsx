import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  PIPELINE_STAGES,
  PIPELINE_LABELS,
  stageOf,
  type PipelineStage,
} from "@/lib/crm-foundation";
import { formatWhen, type Lead } from "./data";
import { SourceBadge } from "./StatusBadge";
import { useMoveStage } from "./foundation-data";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useState } from "react";

/**
 * Leads kanban board. Cards drag between the 13 pipeline stages with a mouse,
 * a long-press on touch (a plain swipe still scrolls the board), or the
 * keyboard. Dropping a card saves the new stage and fires the stage-drop
 * automation (a follow-up task for Fredy — never a message to the customer).
 * The LeadSheet stage dropdown remains the non-drag fallback.
 */
export function Pipeline({ leads, onOpen }: { leads: Lead[]; onOpen: (l: Lead) => void }) {
  const update = useMoveStage();
  const [activeLead, setActiveLead] = useState<Lead | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor),
  );

  function handleDragStart(event: DragStartEvent) {
    setActiveLead(leads.find((l) => l.id === event.active.id) ?? null);
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveLead(null);
    const { active, over } = event;
    if (!over) return;
    const stage = over.id as PipelineStage;
    const lead = leads.find((l) => l.id === active.id);
    if (!lead || stageOf(lead) === stage) return;
    update.mutate({ id: lead.id, stage });
  }

  return (
    <DndContext
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveLead(null)}
    >
      <div className="flex w-full snap-x gap-4 overflow-x-auto pb-5">
        {PIPELINE_STAGES.map((status) => (
          <StageColumn
            key={status}
            status={status}
            items={leads.filter((l) => stageOf(l) === status)}
            onOpen={onOpen}
          />
        ))}
      </div>
      <DragOverlay>{activeLead ? <LeadCardContent lead={activeLead} overlay /> : null}</DragOverlay>
    </DndContext>
  );
}

function StageColumn({
  status,
  items,
  onOpen,
}: {
  status: PipelineStage;
  items: Lead[];
  onOpen: (l: Lead) => void;
}) {
  const { isOver, setNodeRef } = useDroppable({ id: status });
  return (
    <section
      ref={setNodeRef}
      className={cn(
        "flex w-64 shrink-0 snap-start flex-col border-t-2 border-border bg-muted/40 p-3 transition",
        isOver && "border-primary bg-accent",
      )}
    >
      <header className="mb-3 flex items-center justify-between px-1">
        <h3 className="flex items-center gap-2 text-sm font-extrabold text-foreground">
          {PIPELINE_LABELS[status]}
        </h3>
        <span className="rounded-full bg-card px-2 py-0.5 text-xs font-bold text-muted-foreground">
          {items.length}
        </span>
      </header>
      <div className="flex min-h-24 flex-col gap-2">
        {items.map((l) => (
          <LeadCard key={l.id} lead={l} onOpen={onOpen} />
        ))}
        {items.length === 0 && (
          <p className="px-1 py-6 text-center text-xs text-muted-foreground">Drop leads here</p>
        )}
      </div>
    </section>
  );
}

function LeadCard({ lead, onOpen }: { lead: Lead; onOpen: (l: Lead) => void }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: lead.id,
  });
  return (
    <div
      ref={setNodeRef}
      style={
        transform ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` } : undefined
      }
      className={cn(isDragging && "opacity-30")}
    >
      <Button
        variant="outline"
        type="button"
        {...attributes}
        {...listeners}
        onClick={() => onOpen(lead)}
        className="h-auto w-full flex-col items-stretch rounded-lg bg-card p-3 text-left transition hover:border-primary"
      >
        <LeadCardContent lead={lead} />
      </Button>
    </div>
  );
}

function LeadCardContent({ lead, overlay = false }: { lead: Lead; overlay?: boolean }) {
  return (
    <span
      className={cn(
        "flex w-full flex-col items-stretch text-left",
        overlay && "rounded-lg border border-primary bg-card p-3 shadow-lg",
      )}
    >
      <span className="font-bold text-foreground">{lead.name}</span>
      <span className="mt-0.5 truncate text-xs text-muted-foreground">
        {lead.service || lead.message || "—"}
      </span>
      <span className="mt-2 flex items-center justify-between gap-2">
        <SourceBadge source={lead.source} />
        <span className="text-[0.7rem] text-muted-foreground">{formatWhen(lead.created_at)}</span>
      </span>
    </span>
  );
}
