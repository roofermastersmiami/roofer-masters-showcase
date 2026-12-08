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
import { JOB_STATUSES, type JobStatus } from "@/lib/crm-foundation";
import { jobStatusLabel } from "@/lib/ui-language";
import { useUiLanguage } from "./CrmContext";
import { isSamePropertyAddress } from "@/lib/roof-address-display";
import { MapPin } from "lucide-react";
import { useMoveJobStatus } from "./foundation-data";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useDragClickGuard } from "@/lib/drag-click-guard";
import { useState } from "react";
import type { Job } from "./operations-data";
import type { Lead } from "./data";

/**
 * Jobs kanban board. Cards drag between Scheduled / In progress / On hold /
 * Completed with a mouse, a long-press on touch (a plain swipe still scrolls
 * the board), or the keyboard. Dropping a card saves the new status to
 * `roof_jobs` (company-scoped, admin / production_manager only per live RLS)
 * and fires the stage-drop automation (a follow-up task for Fredy — never a
 * message to the customer). The job detail dialog's status dropdown remains
 * the non-drag fallback.
 */
export function JobsBoard({
  jobs,
  leads,
  onOpen,
  addressForJob,
}: {
  jobs: Job[];
  leads: Lead[];
  onOpen: (job: Job) => void;
  /** Short-form property address for a job, when the caller can resolve one. */
  addressForJob?: (job: Job) => string | null;
}) {
  const update = useMoveJobStatus();
  const dragGuard = useDragClickGuard();
  const [activeJob, setActiveJob] = useState<Job | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor),
  );

  function handleDragStart(event: DragStartEvent) {
    setActiveJob(jobs.find((j) => j.id === event.active.id) ?? null);
  }

  function handleDragEnd(event: DragEndEvent) {
    dragGuard.markDragEnd();
    setActiveJob(null);
    const { active, over } = event;
    if (!over) return;
    const status = over.id as JobStatus;
    const job = jobs.find((j) => j.id === active.id);
    if (!job || job.status === status) return;
    update.mutate({ id: job.id, status });
  }

  function handleDragCancel() {
    dragGuard.markDragEnd();
    setActiveJob(null);
  }

  // Same rule as the Pipeline board: the click that belongs to a
  // just-finished drop must not open the job that was just moved.
  function openJob(job: Job) {
    if (dragGuard.shouldOpen()) onOpen(job);
  }

  return (
    <DndContext
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <div className="flex w-full snap-x snap-mandatory gap-4 overflow-x-auto pb-5 min-[1200px]:snap-proximity">
        {JOB_STATUSES.map((status) => (
          <JobStageColumn
            key={status}
            status={status}
            items={jobs.filter((j) => j.status === status)}
            leads={leads}
            onOpen={openJob}
            addressForJob={addressForJob}
          />
        ))}
      </div>
      <DragOverlay>
        {activeJob ? (
          <JobCardContent job={activeJob} leads={leads} addressForJob={addressForJob} overlay />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

function JobStageColumn({
  status,
  items,
  leads,
  onOpen,
  addressForJob,
}: {
  status: JobStatus;
  items: Job[];
  leads: Lead[];
  onOpen: (job: Job) => void;
  addressForJob?: (job: Job) => string | null;
}) {
  const { language } = useUiLanguage();
  const { isOver, setNodeRef } = useDroppable({ id: status });
  return (
    <section
      ref={setNodeRef}
      className={cn(
        "flex w-[85vw] max-w-80 shrink-0 snap-start snap-always flex-col border-t-2 border-border bg-muted/40 p-3 transition md:w-[44vw] md:max-w-96 min-[1200px]:w-64 min-[1200px]:max-w-none min-[1200px]:snap-normal",
        isOver && "border-primary bg-accent",
      )}
    >
      <header className="mb-3 flex items-center justify-between px-1">
        <h3 className="flex items-center gap-2 text-sm font-extrabold text-foreground">
          {jobStatusLabel(status, language)}
        </h3>
        <span className="rounded-full bg-card px-2 py-0.5 text-xs font-bold text-muted-foreground">
          {items.length}
        </span>
      </header>
      <div className="flex min-h-24 flex-col gap-2">
        {items.map((j) => (
          <JobCard key={j.id} job={j} leads={leads} onOpen={onOpen} addressForJob={addressForJob} />
        ))}
        {items.length === 0 && (
          <p className="px-1 py-6 text-center text-xs text-muted-foreground">Drop jobs here</p>
        )}
      </div>
    </section>
  );
}

function JobCard({
  job,
  leads,
  onOpen,
  addressForJob,
}: {
  job: Job;
  leads: Lead[];
  onOpen: (job: Job) => void;
  addressForJob?: (job: Job) => string | null;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: job.id,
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
        onClick={() => onOpen(job)}
        className="h-auto w-full flex-col items-stretch rounded-lg bg-card p-3 text-left transition hover:border-primary"
      >
        <JobCardContent job={job} leads={leads} addressForJob={addressForJob} />
      </Button>
    </div>
  );
}

function JobCardContent({
  job,
  leads,
  overlay = false,
  addressForJob,
}: {
  job: Job;
  leads: Lead[];
  overlay?: boolean;
  addressForJob?: (job: Job) => string | null;
}) {
  const customer = leads.find((l) => l.id === job.lead_id)?.name ?? "Unassigned";
  const address = addressForJob?.(job) ?? null;
  const checklist = Array.isArray(job.checklist) ? job.checklist : [];
  const done = checklist.filter(
    (item): item is { title: string; done: boolean } =>
      typeof item === "object" && item !== null && (item as { done?: unknown }).done === true,
  ).length;
  return (
    <span
      className={cn(
        "flex w-full flex-col items-stretch text-left",
        overlay && "rounded-lg border border-primary bg-card p-3 shadow-lg",
      )}
    >
      <span className="font-bold text-foreground">{job.title}</span>
      <span className="mt-0.5 truncate text-xs text-muted-foreground">{customer}</span>
      {address && !isSamePropertyAddress(customer, address) && (
        <span className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
          <MapPin className="size-3 shrink-0" />
          <span className="truncate">{address}</span>
        </span>
      )}
      <span className="mt-2 flex items-center justify-between gap-2">
        <span className="truncate text-[0.7rem] text-muted-foreground">
          {job.crew || "Crew unassigned"}
        </span>
        <span className="text-[0.7rem] text-muted-foreground">
          {done}/{checklist.length} · {job.start_date || "Not scheduled"}
        </span>
      </span>
    </span>
  );
}
