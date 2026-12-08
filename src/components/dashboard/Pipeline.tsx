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
import { PIPELINE_STAGES, stageOf, type PipelineStage } from "@/lib/crm-foundation";
import { pipelineLabel } from "@/lib/ui-language";
import { useUiLanguage } from "./CrmContext";
import { AddLeadButton } from "./AddLead";
import { formatWhen, type Lead } from "./data";
import { SourceBadge } from "./StatusBadge";
import { useMoveStage } from "./foundation-data";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useDragClickGuard } from "@/lib/drag-click-guard";
import { useEffect, useMemo, useRef, useState } from "react";

/**
 * Leads kanban board. Cards drag between the 13 pipeline stages with a mouse,
 * a long-press on touch (a plain swipe still scrolls the board), or the
 * keyboard. Dropping a card saves the new stage and fires the stage-drop
 * automation (a follow-up task for Fredy — never a message to the customer).
 * The LeadSheet stage dropdown remains the non-drag fallback.
 *
 * Responsive layout (Fredy, 2026-12-05): below 1200px the columns size to the
 * viewport — ~85vw on phones, ~44vw on tablets — with mandatory scroll-snap
 * so one stage fills the screen with a peek of the next, plus a sticky
 * stage-jump chip bar (label + count per stage) that smooth-scrolls the board
 * and tracks the visible stage. At ≥1200px the board keeps the original
 * fixed-width multi-column layout and the chip bar is hidden. Touch drag
 * stays on the long-press TouchSensor, so a plain swipe scrolls the board
 * (horizontally) or the page (vertically) and never starts a drag by
 * accident; dnd-kit's built-in auto-scroll still scrolls the board when a
 * dragged card is held near its edge.
 */
export function Pipeline({ leads, onOpen }: { leads: Lead[]; onOpen: (l: Lead) => void }) {
  const { t, language } = useUiLanguage();
  const update = useMoveStage();
  const dragGuard = useDragClickGuard();
  const [activeLead, setActiveLead] = useState<Lead | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const chipBarRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number | null>(null);
  const chipSyncReadyRef = useRef(false);
  const [visibleStage, setVisibleStage] = useState<PipelineStage>(PIPELINE_STAGES[0]);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor),
  );

  const counts = useMemo(() => {
    const map = new Map<PipelineStage, number>();
    for (const stage of PIPELINE_STAGES) map.set(stage, 0);
    for (const lead of leads) map.set(stageOf(lead), (map.get(stageOf(lead)) ?? 0) + 1);
    return map;
  }, [leads]);

  function scrollToStage(stage: PipelineStage) {
    const board = boardRef.current;
    if (!board) return;
    const column = board.querySelector<HTMLElement>(`[data-stage="${stage}"]`);
    if (!column) return;
    const left =
      column.getBoundingClientRect().left - board.getBoundingClientRect().left + board.scrollLeft;
    try {
      board.scrollTo({ left, behavior: "smooth" });
    } catch {
      board.scrollLeft = left;
    }
    setVisibleStage(stage);
  }

  /** Keep the highlighted chip matched to the column nearest the board's left edge. */
  function syncVisibleStage() {
    const board = boardRef.current;
    if (!board) return;
    const boardLeft = board.getBoundingClientRect().left;
    let best: PipelineStage | null = null;
    let bestDistance = Infinity;
    board.querySelectorAll<HTMLElement>("[data-stage]").forEach((column) => {
      const distance = Math.abs(column.getBoundingClientRect().left - boardLeft);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = column.dataset["stage"] as PipelineStage;
      }
    });
    if (best) {
      const stage: PipelineStage = best;
      setVisibleStage((prev) => (prev === stage ? prev : stage));
    }
  }

  function handleBoardScroll() {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      syncVisibleStage();
    });
  }

  // Keep the active chip scrolled into view inside the chip bar. Skipped on
  // first render so opening the page never jumps the window scroll.
  useEffect(() => {
    if (!chipSyncReadyRef.current) {
      chipSyncReadyRef.current = true;
      return;
    }
    if (typeof window !== "undefined" && window.innerWidth >= 1200) return;
    const chip = chipBarRef.current?.querySelector<HTMLElement>(`[data-chip="${visibleStage}"]`);
    if (chip && typeof chip.scrollIntoView === "function") {
      try {
        chip.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
      } catch {
        /* scrollIntoView is unavailable in some test environments */
      }
    }
  }, [visibleStage]);

  function handleDragStart(event: DragStartEvent) {
    setActiveLead(leads.find((l) => l.id === event.active.id) ?? null);
  }

  function handleDragEnd(event: DragEndEvent) {
    dragGuard.markDragEnd();
    setActiveLead(null);
    const { active, over } = event;
    if (!over) return;
    const stage = over.id as PipelineStage;
    const lead = leads.find((l) => l.id === active.id);
    if (!lead || stageOf(lead) === stage) return;
    update.mutate({ id: lead.id, stage });
  }

  function handleDragCancel() {
    dragGuard.markDragEnd();
    setActiveLead(null);
  }

  // A card click that belongs to a just-finished drop is swallowed by
  // the guard; a genuine tap opens the lead.
  function openLead(lead: Lead) {
    if (dragGuard.shouldOpen()) onOpen(lead);
  }

  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-3">
        <h3 className="text-lg font-bold text-foreground">{t("pipelineTitle")}</h3>
        <AddLeadButton onOpen={onOpen} />
      </div>
      <DndContext
        sensors={sensors}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        <div
          ref={chipBarRef}
          data-testid="pipeline-stage-chips"
          className="sticky top-16 z-20 -mt-1 mb-3 bg-background/95 py-2 backdrop-blur min-[1200px]:hidden"
        >
          <div className="flex gap-2 overflow-x-auto pb-1">
            {PIPELINE_STAGES.map((stage) => (
              <button
                key={stage}
                type="button"
                data-chip={stage}
                aria-current={visibleStage === stage ? "true" : undefined}
                onClick={() => scrollToStage(stage)}
                className={cn(
                  "flex min-h-11 shrink-0 items-center gap-2 rounded-full border px-3 text-sm font-bold transition",
                  visibleStage === stage
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-card text-foreground",
                )}
              >
                {pipelineLabel(stage, language)}
                <span
                  className={cn(
                    "rounded-full px-2 py-0.5 text-xs font-bold",
                    visibleStage === stage
                      ? "bg-primary-foreground/20 text-primary-foreground"
                      : "bg-muted text-muted-foreground",
                  )}
                >
                  {counts.get(stage) ?? 0}
                </span>
              </button>
            ))}
          </div>
        </div>
        <div
          ref={boardRef}
          onScroll={handleBoardScroll}
          data-testid="pipeline-board"
          className="flex w-full snap-x snap-mandatory gap-4 overflow-x-auto pb-5 min-[1200px]:snap-proximity"
        >
          {PIPELINE_STAGES.map((status) => (
            <StageColumn
              key={status}
              status={status}
              items={leads.filter((l) => stageOf(l) === status)}
              onOpen={openLead}
            />
          ))}
        </div>
        <DragOverlay>
          {activeLead ? <LeadCardContent lead={activeLead} overlay /> : null}
        </DragOverlay>
      </DndContext>
    </>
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
  const { t, language } = useUiLanguage();
  const { isOver, setNodeRef } = useDroppable({ id: status });
  return (
    <section
      ref={setNodeRef}
      data-stage={status}
      className={cn(
        "flex w-[85vw] max-w-80 shrink-0 snap-start snap-always flex-col border-t-2 border-border bg-muted/40 p-3 transition md:w-[44vw] md:max-w-96 min-[1200px]:w-64 min-[1200px]:max-w-none min-[1200px]:snap-normal",
        isOver && "border-primary bg-accent",
      )}
    >
      <header className="mb-3 flex items-center justify-between px-1">
        <h3 className="flex items-center gap-2 text-sm font-extrabold text-foreground">
          {pipelineLabel(status, language)}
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
          <p className="px-1 py-6 text-center text-xs text-muted-foreground">
            {t("dropLeadsHere")}
          </p>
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
