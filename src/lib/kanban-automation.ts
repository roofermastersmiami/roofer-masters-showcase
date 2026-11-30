import type { JobStatus, PipelineStage } from "./crm-foundation";

/**
 * Stage-drop automation for the kanban boards.
 *
 * Dropping a lead or job card on a stage creates follow-up tasks for Fredy —
 * never a message to a customer. Nothing here sends email or WhatsApp: an
 * outward message always stays a draft Fredy approves first (the established
 * "when it clears, send" pattern). Tasks land in `crm_tasks`, where the
 * Follow-ups section and the overdue alert already surface them.
 */

export type KanbanAutomationTask = {
  /** Exact task title. Used for de-duplication: an open task with this title is not recreated. */
  title: string;
  /** Days from the drop until the task is due. 0 means due today. */
  dueDays: number;
  /** Lead the task belongs to, so it shows in Follow-ups. Null for unassigned jobs. */
  leadId: string | null;
};

/** ISO due date for a task created `dueDays` after `now`. */
export function automationDueAt(dueDays: number, now = new Date()): string {
  return new Date(now.getTime() + dueDays * 24 * 60 * 60 * 1000).toISOString();
}

function leadName(lead: { name: string }): string {
  return lead.name.trim() || "Lead";
}

/**
 * Tasks created when a lead card lands on `toStage`.
 * Stages not listed create no task — the stage change itself is already
 * recorded in `crm_activity` by the database trigger.
 */
export function leadStageAutomation(
  lead: { id: string; name: string },
  toStage: PipelineStage,
): KanbanAutomationTask[] {
  const name = leadName(lead);
  switch (toStage) {
    case "appointment_scheduled":
      return [{ title: `Confirm appointment with ${name}`, dueDays: 1, leadId: lead.id }];
    case "inspection_completed":
      return [{ title: `Send estimate to ${name}`, dueDays: 1, leadId: lead.id }];
    case "estimate_sent":
      return [{ title: `Follow up estimate with ${name}`, dueDays: 3, leadId: lead.id }];
    case "follow_up":
      return [{ title: `Follow up with ${name}`, dueDays: 2, leadId: lead.id }];
    case "approved":
      return [{ title: `Prepare contract for ${name}`, dueDays: 1, leadId: lead.id }];
    case "contract_signed":
      return [{ title: `Schedule project for ${name}`, dueDays: 2, leadId: lead.id }];
    default:
      return [];
  }
}

/**
 * Tasks created when a job card lands on `toStatus`.
 * Moving a job back to Scheduled creates nothing.
 */
export function jobStatusAutomation(
  job: { id: string; title: string; lead_id: string | null },
  toStatus: JobStatus,
): KanbanAutomationTask[] {
  const title = job.title.trim() || "Job";
  switch (toStatus) {
    case "in_progress":
      return [{ title: `Site check-in: ${title}`, dueDays: 0, leadId: job.lead_id }];
    case "on_hold":
      return [{ title: `Resolve hold on ${title}`, dueDays: 1, leadId: job.lead_id }];
    case "completed":
      return [
        {
          title: `Final walkthrough and collect payment: ${title}`,
          dueDays: 2,
          leadId: job.lead_id,
        },
      ];
    default:
      return [];
  }
}
